/**
 * Auth do dono — token por tenant, segredo guardado no D1 (`owner_auth`).
 *
 * Cada tenant tem uma linha em `owner_auth` com o segredo que assina o token
 * dele e, quando o dono usa PIN, o hash do PIN (PBKDF2, core/cripto.ts).
 * Contas de e-mail/senha ou Google têm a linha com `pin_hash` vazio.
 *
 * Não existe modo aberto: sem token válido do próprio tenant, as rotas do
 * dono respondem 401, mesmo que a clínica ainda não tenha PIN. Também não
 * existe mais Cloudflare Access nem PIN/segredo global por variável de
 * ambiente (FACIN_OWNER_PIN/FACIN_JWT_SECRET): um PIN do Worker valeria para
 * todas as clínicas, e o Access aceitava o tenant de qualquer header.
 *
 * O token só vale se foi assinado com o `jwt_secret` deste tenant e traz
 * este tenant no claim.
 */
import { get, run } from "../db.ts";
import { signOwnerToken, verifyOwnerToken, hashPin, verifyPin, hashLegado, isValidPin, isValidPinNovo, generateJwtSecret } from "../core/cripto.ts";
import { tenantId, DEFAULT_TENANT } from "./tenancy.ts";

export interface OwnerClaims {
  tenant: string;
  iss?: string;
}

export { isValidPin };

interface OwnerAuthRow {
  pin_hash: string;
  jwt_secret: string;
}

async function getOwnerAuth(tenant: string): Promise<OwnerAuthRow | null> {
  const row = await get<OwnerAuthRow>(
    "SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?",
    [tenant],
  ).catch(() => null);
  return row ?? null;
}

/** O tenant já tem PIN? Uma linha de owner_auth com pin_hash vazio (conta
 * de e-mail/Google) NÃO conta como PIN. */
export async function ownerHasPin(_c: unknown, tenant: string): Promise<boolean> {
  const row = await getOwnerAuth(tenant);
  return row !== null && row.pin_hash !== "";
}

/** Comparação do segredo do suporte sem vazar o tamanho do acerto pelo tempo. */
function iguaisEmTempoConstante(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/**
 * O pedido traz o segredo do suporte (`x-facin-suporte: <FACIN_SUPORTE_TOKEN>`)?
 * Sem o segredo configurado (ou curto), nunca.
 */
export function pedidoDoSuporte(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): boolean {
  const segredo = String(c.env?.FACIN_SUPORTE_TOKEN ?? "");
  if (segredo.length < 24) return false;
  const enviado = c.req?.header?.("x-facin-suporte") ?? "";
  return !!enviado && iguaisEmTempoConstante(enviado, segredo);
}

/**
 * Primeiro PIN do tenant piloto (`default`): só o suporte, com o segredo
 * `FACIN_SUPORTE_TOKEN` no header `x-facin-suporte`, e só enquanto o
 * `default` não tem linha em `owner_auth`. Antes, numa instalação nova, o
 * primeiro visitante anônimo criava o PIN do piloto. Clínicas de verdade
 * nascem no cadastro já com a linha criada e nunca passam por aqui.
 */
export async function podeCriarPrimeiroPin(tenant: string, doSuporte: boolean): Promise<boolean> {
  if (tenant !== DEFAULT_TENANT || !doSuporte) return false;
  return !(await getOwnerAuth(tenant));
}

/**
 * Cria o PIN do dono do piloto. `status` 404 quando o tenant não pode criar
 * PIN por aqui, 409 quando já existe acesso, 400 quando o PIN é inválido.
 * Nunca sobrescreve uma linha existente de `owner_auth`.
 */
export async function setupOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
  doSuporte = false,
): Promise<{ ok: boolean; status?: 400 | 404 | 409; error?: string }> {
  if (!(await podeCriarPrimeiroPin(tenant, doSuporte))) {
    if (await getOwnerAuth(tenant)) return { ok: false, status: 409, error: "O acesso desta clínica já está criado — entre com o PIN ou com a conta." };
    return { ok: false, status: 404, error: "Clínica não encontrada. Para criar a sua, faça o cadastro com e-mail e senha." };
  }
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  const res = await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)",
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  if (!res.changes) return { ok: false, status: 409, error: "O acesso desta clínica já está criado — entre com o PIN ou com a conta." };
  return { ok: true };
}

/** Valida o PIN e devolve o token de sessão (24h). Hash antigo é refeito em PBKDF2. */
export async function loginOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (!isValidPin(pin)) return { ok: false, error: "PIN inválido." };
  const row = await getOwnerAuth(tenant);
  if (!row || !row.pin_hash) return { ok: false, error: "Nenhum PIN criado para esta clínica." };
  if (!(await verifyPin(pin, row.pin_hash))) {
    return { ok: false, error: "PIN incorreto." };
  }
  if (hashLegado(row.pin_hash)) {
    await run("UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ?", [await hashPin(pin), tenant])
      .catch(() => undefined);
  }
  return { ok: true, token: await signOwnerToken(row.jwt_secret, tenant, 24 * 60 * 60) };
}

/**
 * Valida o token do dono de um pedido. Devolve os claims ou null.
 * Só o Bearer assinado com o segredo do tenant do pedido passa.
 */
export async function verifyOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  const tenant = tenantId(c);
  const auth = c.req?.header?.("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const row = await getOwnerAuth(tenant);
  if (!row?.jwt_secret) return null;
  if (!(await verifyOwnerToken(token, row.jwt_secret, tenant))) return null;
  return { tenant, iss: "facin" };
}

/** Guarda de rota do dono: sem login válido, null (a rota responde 401). */
export async function requireOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/** Guarda das rotas `/api/owner/*`. Mesma regra de `requireOwner`. */
export async function requireOwnerStrict(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/**
 * A conta da dona: a primeira conta da clínica (a do cadastro). Os acessos
 * da equipe vêm depois e assinam com o mesmo segredo, então o token sozinho
 * não diz quem é quem; o que separa a dona é a senha dela.
 */
export async function contaDaDona(tenant: string): Promise<{ id: number; email: string; senha_hash: string } | null> {
  const row = await get<{ id: number; email: string; senha_hash: string }>(
    "SELECT id, email, senha_hash FROM tenant_contas WHERE tenant_id = ? ORDER BY id LIMIT 1", [tenant],
  ).catch(() => null);
  return row ?? null;
}

/**
 * Confirma que quem pede é a dona: a senha da conta da dona ou, numa clínica
 * sem conta (piloto só com PIN), o PIN atual. Token de equipe não passa: a
 * equipe sabe a própria senha, não a da dona.
 */
export async function confirmarDona(
  tenant: string,
  prova: { senha?: string; pinAtual?: string },
): Promise<{ ok: boolean; status?: 403 | 409; error?: string }> {
  const dona = await contaDaDona(tenant);
  if (dona) {
    if (!dona.senha_hash) {
      return { ok: false, status: 409, error: "A conta da dona entra pelo Google e não tem senha. Fale com o suporte para trocar o PIN." };
    }
    if (prova.senha && (await verifyPin(prova.senha, dona.senha_hash))) return { ok: true };
    return { ok: false, status: 403, error: "Senha da dona incorreta." };
  }
  const row = await getOwnerAuth(tenant);
  if (row?.pin_hash && prova.pinAtual && (await verifyPin(prova.pinAtual, row.pin_hash))) return { ok: true };
  return { ok: false, status: 403, error: "PIN atual incorreto." };
}

/**
 * Cria ou troca o PIN da clínica, logada e com a prova de que é a dona
 * (`confirmarDona`). PIN novo de 6 a 8 dígitos (os antigos de 4 continuam
 * entrando até a troca). Troca também o `jwt_secret`: todo token anterior,
 * inclusive o de quem conhecia o PIN velho, para de valer. Devolve o token
 * novo de quem trocou.
 */
export async function definirPinDaDona(
  tenant: string,
  pinNovo: string,
  prova: { senha?: string; pinAtual?: string },
): Promise<{ ok: boolean; status?: 400 | 403 | 409; error?: string; token?: string }> {
  if (!isValidPinNovo(pinNovo)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  const dona = await confirmarDona(tenant, prova);
  if (!dona.ok) return { ok: false, status: dona.status, error: dona.error };
  const segredo = generateJwtSecret();
  const res = await run(
    "UPDATE owner_auth SET pin_hash = ?, jwt_secret = ?, updated_at = datetime('now') WHERE tenant_id = ?",
    [await hashPin(pinNovo), segredo, tenant],
  );
  if (!res.changes) return { ok: false, status: 409, error: "Acesso da clínica não encontrado. Fale com o suporte." };
  return { ok: true, token: await signOwnerToken(segredo, tenant, 24 * 60 * 60) };
}

/**
 * O suporte cria ou troca o PIN de uma clínica (o piloto, ou quem ficou sem
 * entrar). Troca também o `jwt_secret`: todo token anterior deixa de valer.
 */
export async function definirAcessoPeloSuporte(
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; status?: 400; error?: string }> {
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  await run(
    `INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET pin_hash = excluded.pin_hash, jwt_secret = excluded.jwt_secret, updated_at = datetime('now')`,
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  return { ok: true };
}

/** Decodifica o token (sem verificar) só para ler o tenant do claim. O
 * middleware usa isso para achar o tenant do pedido; quem decide se o token
 * vale é `verifyOwner`, que confere a assinatura com o segredo desse tenant. */
export function parseOwnerToken(token: string): { tenant?: string } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (ch) => ch.charCodeAt(0)),
      ),
    ) as { tenant?: string };
    return payload;
  } catch {
    return null;
  }
}
