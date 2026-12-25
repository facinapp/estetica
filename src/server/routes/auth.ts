/**
 * Auth de tenants — cadastro de clínicas, login e Google (Fase 3).
 *
 * Fluxos:
 *   - POST /api/auth/cadastro: cria a conta da clínica (e-mail + senha),
 *     o tenant com slug único e o seed próprio. Devolve token + tenant.
 *   - POST /api/auth/login: e-mail + senha -> token + tenant.
 *   - POST /api/auth/google: id_token do Google (GIS), conferido no Google
 *     (core/google.ts: assinatura, aud, iss, exp, e-mail verificado) ->
 *     conta por google_sub ou e-mail, cria o tenant quando é a primeira vez.
 *     Sem GOOGLE_CLIENT_ID, 503.
 *   - POST /api/auth/slug: troca o endereço do tenant uma vez só, antes do
 *     plano pago, movendo TODAS as tabelas do tenant.
 *
 * Limites (core/limite.ts, `tentar`): cada tentativa conta ANTES de conferir
 * a senha, numa instrução só, então uma rajada em paralelo não passa. Login
 * com 5 tentativas por e-mail ou 20 por IP em 15 min bloqueia; cadastro
 * (e-mail ou Google) no máximo 5 tentativas por IP por hora, inclusive as que
 * dão "e-mail já tem conta" (senão o cadastro vira teste de e-mail).
 *
 * Endereço em uso (`slugEmUso`): um slug é de alguém se QUALQUER tabela da
 * clínica tem linha para ele, não só `tenants`. Clínicas do piloto antigo
 * (setup de PIN) têm dados e `owner_auth` sem linha em `tenants`: o
 * cadastro e a troca de endereço nunca pegam nem apagam esses dados.
 *
 * O token é um JWT HMAC com o segredo do tenant (`owner_auth.jwt_secret`),
 * criado junto com a conta. O login por conta nunca depende do PIN. Não há
 * mais entrada pelo Cloudflare Access nem /api/auth/tenants (que criava
 * clínica com e-mail de terceiros e devolvia o tenant de qualquer e-mail).
 */
import { Hono } from "hono";
import { get, run } from "../db.ts";
import { tenantId, slugifyTenant, isValidTenantSlug } from "../lib/tenancy.ts";
import { signOwnerToken, hashPin, verifyPin, hashLegado, generateJwtSecret } from "../core/cripto.ts";
import { verificarIdTokenGoogle } from "../core/google.ts";
import {
  LIMITE_CONTA, LIMITE_IP, LIMITE_CADASTRO, ipDoPedido, tentar, limparTentativas, mensagemBloqueio,
} from "../core/limite.ts";
import { requireOwner } from "../lib/auth.ts";
import { getPlano } from "../lib/plano.ts";
import { seedTenant } from "../seed.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";

export const authRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Tabelas com `tenant_id` que a troca de endereço move. Precisa listar
 * TODAS, inclusive plano, uso do mês, fila de lembretes e o acesso
 * (owner_auth), senão a clínica perde dado ou o plano na troca.
 */
const TABELAS_DO_TENANT = [
  "tenant_contas", "owner_auth", "configuracoes", "profissionais", "folgas_profissional",
  "procedimentos", "profissional_procedimentos", "clientes", "produtos", "pacotes",
  "pacotes_clientes", "agendamentos", "agendamento_produtos", "lembretes_fila",
  "mensagens_agendadas", "mensagem_envios", "tenant_plano", "uso_mensal",
];

/**
 * Linhas que uma visita pública ou a cobrança criam sozinhas para qualquer
 * `?tenant=`, sem dona: uso do mês e plano grátis. São as únicas que a troca
 * de endereço pode apagar, e só quando nenhuma outra tabela tem linha.
 */
const TABELAS_SOLTAS = ["uso_mensal", "tenant_plano"];

/** Endereços que nunca viram clínica (rotas, marca, piloto). */
const SLUGS_RESERVADOS = new Set([
  "default", "admin", "api", "app", "www", "suporte", "facin", "privacidade", "termos",
  "login", "cadastro", "comecar", "agendar", "painel", "thelinkpays", "estetica",
]);

/**
 * O endereço já é de alguém? Olha `tenants`, os endereços antigos já usados
 * (`tenant_slugs_antigos`) e TODAS as tabelas da clínica. Linha de plano pago
 * conta como em uso (nunca é "solta"). Erro de leitura conta como em uso.
 */
export async function slugEmUso(slug: string): Promise<boolean> {
  if (SLUGS_RESERVADOS.has(slug)) return true;
  try {
    if (await get("SELECT 1 AS n FROM tenants WHERE tenant_id = ?", [slug])) return true;
    if (await get("SELECT 1 AS n FROM tenant_slugs_antigos WHERE slug = ?", [slug])) return true;
    for (const table of TABELAS_DO_TENANT) {
      if (TABELAS_SOLTAS.includes(table)) continue;
      if (await get(`SELECT 1 AS n FROM ${table} WHERE tenant_id = ? LIMIT 1`, [slug])) return true;
    }
    if (await get("SELECT 1 AS n FROM tenant_plano WHERE tenant_id = ? AND plano <> 'gratis'", [slug])) return true;
    return false;
  } catch {
    return true;
  }
}

async function tenantSecret(tenant: string): Promise<string> {
  const row = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (row?.jwt_secret) return row.jwt_secret;
  await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)",
    [tenant, generateJwtSecret()],
  );
  // Relê: se outro pedido criou a linha no meio, vale o segredo gravado.
  const again = await get<{ jwt_secret: string }>(
    "SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?", [tenant],
  );
  if (!again?.jwt_secret) throw new Error("Não foi possível criar a autenticação da clínica.");
  return again.jwt_secret;
}

/** Token da conta: assina só com o jwt_secret da linha owner_auth do tenant. */
async function issueToken(tenant: string): Promise<string> {
  return signOwnerToken(await tenantSecret(tenant), tenant, 24 * 60 * 60);
}

async function findOrCreateTenantForEmail(
  email: string, nomeClinica: string, googleSub?: string,
): Promise<{ tenant: string; created: boolean }> {
  const existing = await get<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (existing?.tenant_id) return { tenant: existing.tenant_id, created: false };
  let slug = slugifyTenant(nomeClinica) || slugifyTenant(email.split("@")[0]);
  if (!isValidTenantSlug(slug)) slug = `clinica-${Date.now().toString(36)}`;
  let candidate = slug;
  let n = 2;
  // Nunca cai num endereço em uso: nem de clínica com linha em `tenants`,
  // nem de clínica antiga só com `owner_auth`/dados (receberia o token
  // assinado com o segredo dela), nem de endereço antigo de outra clínica.
  while (await slugEmUso(candidate)) {
    candidate = `${slug}-${n++}`;
    if (n > 50) candidate = `clinica-${Date.now().toString(36)}-${n}`;
  }
  // Limpa linhas soltas (uso/plano grátis sem dona) antes de criar.
  for (const table of TABELAS_SOLTAS) await run(`DELETE FROM ${table} WHERE tenant_id = ?`, [candidate]);
  await run("INSERT INTO tenants (tenant_id, nome, whatsapp) VALUES (?, ?, '')", [candidate, nomeClinica]);
  await run(
    "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, '', ?)",
    [candidate, email, nomeClinica, googleSub ?? ""],
  );
  await run(
    "INSERT OR IGNORE INTO configuracoes (tenant_id, nome, whatsapp) VALUES (?, ?, '')",
    [candidate, nomeClinica],
  );
  // A conta nasce já com a linha de acesso: ninguém "reserva" o PIN dela.
  await tenantSecret(candidate);
  await seedTenant(candidate);
  return { tenant: candidate, created: true };
}

authRoutes.post("/api/auth/cadastro", async (c) => {
  // Conta toda tentativa, inclusive "e-mail já tem conta" (M5).
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const body = await c.req.json().catch(() => null) as {
    email?: string; senha?: string; nome?: string; nome_estudio?: string; nome_clinica?: string;
  } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? body?.nome ?? "").trim();
  if (!EMAIL_RE.test(email)) return c.json({ error: "E-mail inválido." }, 400);
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  if (nomeClinica.length < 2) return c.json({ error: "Informe o nome da clínica." }, 400);
  const dupe = await get<{ email: string }>(
    "SELECT email FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (dupe) return c.json({ error: "Este e-mail já tem conta." }, 409);
  const { tenant } = await findOrCreateTenantForEmail(email, nomeClinica);
  const senhaHash = await hashPin(senha);
  await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [senhaHash, email]);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant }, 201);
});

authRoutes.post("/api/auth/login", async (c) => {
  const body = await c.req.json().catch(() => null) as { email?: string; senha?: string } | null;
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  if (!EMAIL_RE.test(email) || !senha) return c.json({ error: "E-mail ou senha inválidos." }, 400);
  const chaveConta = `senha:${email}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const conta = await get<{ tenant_id: string; senha_hash: string }>(
    "SELECT tenant_id, senha_hash FROM tenant_contas WHERE email = ?", [email],
  ).catch(() => null);
  if (!conta || !conta.senha_hash || !(await verifyPin(senha, conta.senha_hash))) {
    return c.json({ error: "E-mail ou senha incorretos." }, 401);
  }
  await limparTentativas(chaveConta);
  if (hashLegado(conta.senha_hash)) {
    await run("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?", [await hashPin(senha), email]);
  }
  const token = await issueToken(conta.tenant_id);
  return c.json({ ok: true, token, tenant: conta.tenant_id });
});

authRoutes.post("/api/auth/google", async (c) => {
  const clientId = (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID;
  if (typeof clientId !== "string" || !clientId) {
    return c.json({ error: "O login com Google ainda não foi configurado — entre com e-mail e senha." }, 503);
  }
  const body = await c.req.json().catch(() => null) as {
    id_token?: string; nome_estudio?: string; nome_clinica?: string;
  } | null;
  const claims = await verificarIdTokenGoogle(clientId, String(body?.id_token ?? ""));
  if (!claims) return c.json({ error: "Não consegui confirmar sua conta Google — tente de novo." }, 401);
  // Entra pela conta já ligada a este Google (google_sub), nunca só pelo e-mail.
  const ligada = await get<{ tenant_id: string; email: string }>(
    "SELECT tenant_id, email FROM tenant_contas WHERE google_sub = ? AND google_sub <> ''", [claims.sub],
  ).catch(() => null);
  if (ligada) {
    // O código antigo gravava o google_sub de um token sem assinatura: quem
    // plantou o próprio id na conta de outra pessoa entraria como ela com o
    // Google verdadeiro dele. O e-mail do Google tem de ser o da conta.
    if (String(ligada.email ?? "").trim().toLowerCase() !== String(claims.email ?? "").trim().toLowerCase()) {
      return c.json({
        error: "Esta conta Google não é a da conta da clínica. Entre com e-mail e senha.",
        codigo: "google_outro_email",
      }, 409);
    }
    const token = await issueToken(ligada.tenant_id);
    return c.json({ ok: true, token, tenant: ligada.tenant_id });
  }
  const porEmail = await get<{ tenant_id: string; senha_hash: string; google_sub: string }>(
    "SELECT tenant_id, senha_hash, COALESCE(google_sub, '') AS google_sub FROM tenant_contas WHERE email = ?", [String(claims.email).toLowerCase()],
  ).catch(() => null);
  if (porEmail) {
    // O cadastro não confirma o e-mail: quem cadastrou o e-mail de outra
    // pessoa com senha não pode receber a entrada dela pelo Google.
    if (porEmail.senha_hash || porEmail.google_sub) {
      return c.json({
        error: "Este e-mail já tem conta com senha. Entre com e-mail e senha; o Google não é ligado automaticamente.",
        codigo: "conta_com_senha",
      }, 409);
    }
    // Conta sem senha e sem Google (criada pelo antigo Cloudflare Access, que
    // conferia o e-mail): liga este Google e entra.
    const res = await run(
      "UPDATE tenant_contas SET google_sub = ? WHERE email = ? AND senha_hash = '' AND COALESCE(google_sub, '') = ''",
      [claims.sub, claims.email],
    );
    if (!res.changes) return c.json({ error: "Não consegui ligar a conta Google — tente de novo." }, 409);
    const token = await issueToken(porEmail.tenant_id);
    return c.json({ ok: true, token, tenant: porEmail.tenant_id });
  }
  // Primeira entrada pelo Google cria a clínica: conta como cadastro.
  const espera = await tentar([[`comecar:${ipDoPedido(c)}`, LIMITE_CADASTRO]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const nomeClinica = String(body?.nome_clinica ?? body?.nome_estudio ?? claims.nome ?? "").trim() || "Minha clínica";
  const { tenant, created } = await findOrCreateTenantForEmail(claims.email, nomeClinica, claims.sub);
  const token = await issueToken(tenant);
  return c.json({ ok: true, token, tenant, created }, created ? 201 : 200);
});

/**
 * Troca o endereço (slug) da clínica. Uma vez só, e antes do plano pago:
 * depois disso o endereço já está em cartão, anúncio e na conta do
 * thelinkpays (que é o tenant_id), e quem troca é o suporte. Move TODAS as
 * tabelas do tenant, inclusive plano, uso do mês e configurações.
 */
authRoutes.post("/api/auth/slug", async (c) => {
  const tenant = tenantId(c);
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { slug?: string } | null;
  const slug = String(body?.slug ?? "").trim().toLowerCase();
  if (!isValidTenantSlug(slug)) return c.json({ error: "Slug inválido. Use letras minúsculas, números e hífen." }, 400);
  if (slug === tenant) return c.json({ error: "Este já é o endereço da clínica." }, 400);
  // O piloto `default` (raiz do app) não troca: a raiz voltaria a mostrar um
  // `default` novo, semeado e com o Pix do Worker.
  if (tenant === "default") return c.json({ error: "O endereço do piloto é trocado pelo suporte." }, 403);
  const atual = await get<{ slug_trocado_em: string }>(
    "SELECT slug_trocado_em FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  if (!atual || atual.slug_trocado_em) {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 403);
  }
  if ((await getPlano(tenant)).plano === "pago") {
    return c.json({ error: "Com o plano pago ativo, a troca de endereço é feita pelo suporte." }, 403);
  }
  // Em uso por QUALQUER tabela (inclusive clínica antiga sem linha em
  // `tenants`): 409, sem apagar nada do endereço pedido.
  if (await slugEmUso(slug)) return c.json({ error: "Este endereço já está em uso." }, 409);
  // Só linhas soltas sem dona (uso do mês, plano grátis criados por uma
  // visita com ?tenant=) podem sair, senão batem na chave primária na troca.
  for (const table of TABELAS_SOLTAS) {
    await run(`DELETE FROM ${table} WHERE tenant_id = ?`, [slug]);
  }
  // Uma troca só: o UPDATE confere que ainda não trocou, numa instrução.
  // Duas trocas em paralelo para endereços diferentes não dividem a clínica.
  const troca = await run(
    "UPDATE tenants SET tenant_id = ?, slug_trocado_em = datetime('now') WHERE tenant_id = ? AND slug_trocado_em = ''",
    [slug, tenant],
  ).catch(() => ({ changes: 0 }));
  if (!troca.changes) {
    return c.json({ error: "O endereço já foi trocado uma vez. Para trocar de novo, fale com o suporte." }, 409);
  }
  for (const table of TABELAS_DO_TENANT) {
    await run(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`, [slug, tenant]);
  }
  // O endereço antigo fica guardado: ninguém se cadastra nele e recebe as
  // clientes (e o Pix do sinal) de quem ainda usa o link antigo (M3).
  await run(
    "INSERT OR IGNORE INTO tenant_slugs_antigos (slug, tenant_id) VALUES (?, ?)", [tenant, slug],
  );
  const token = await issueToken(slug);
  return c.json({ ok: true, tenant: slug, token });
});

authRoutes.get("/api/auth/me", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({ tenant, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});
