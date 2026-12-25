import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

// Proteções antes da venda no thelinkpays: uma estranha que se cadastra
// nunca alcança os dados de outra clínica, e nenhuma rota aberta devolve
// anamnese ou observação de cliente. Aqui o pedido vai SEM o token
// automático dos outros testes: cada chamada leva só o que o teste passa.

const SUPORTE = "token-do-suporte-com-mais-de-24-caracteres";

function proximoDiaUtil(dias = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  return { req, sqlite };
}

let contas = 0;
async function criarClinica(req: ReturnType<typeof setup>["req"], nome: string) {
  const n = ++contas;
  const email = `dona${n}@clinica.com`;
  const r = await req("POST", "/api/auth/cadastro", {
    email, senha: "senha123", nome_clinica: nome,
  }, { "cf-connecting-ip": `198.51.100.${n}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tenant = r.body.tenant as string;
  return { tenant, email, auth: { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": tenant } };
}

/** Um procedimento da clínica e uma profissional que faz esse procedimento. */
async function primeiros(req: ReturnType<typeof setup>["req"], tenant: string) {
  const s = await req("GET", `/api/public/procedimentos?tenant=${tenant}`);
  const procedimento = s.body.procedimentos[0].id as number;
  const p = await req("GET", `/api/public/profissionais?tenant=${tenant}&procedimento_id=${procedimento}`);
  return { procedimento, profissional: p.body.profissionais[0].id as number };
}

function jwtSemAssinatura(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.`;
}

test("google: token forjado com o e-mail da dona não entra; sem GOOGLE_CLIENT_ID, 503", async (t) => {
  const original = globalThis.fetch;
  // O Google recusa o token forjado (tokeninfo responde 400).
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });

  const desligado = setup();
  const semId = await desligado.req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "x", email: "qualquer@clinica.com", email_verified: true }),
  });
  assert.equal(semId.status, 503);

  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: "cliente.apps.googleusercontent.com" });
  const vitima = await criarClinica(req, "Clínica da Vítima");
  const r = await req("POST", "/api/auth/google", {
    id_token: jwtSemAssinatura({ sub: "atacante", email: vitima.email, email_verified: true }),
  });
  assert.equal(r.status, 401);
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(vitima.email) as { google_sub: string };
  assert.equal(conta.google_sub, "", "o google_sub da vítima foi trocado por um token forjado");
});

test("setup: PIN de outra clínica dá 404; clínica cadastrada sem token não ganha PIN", async () => {
  const { req, sqlite } = setup();
  const naoExiste = await req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-tenant": "clinica-alheia" });
  assert.equal(naoExiste.status, 404);
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) as n FROM owner_auth WHERE tenant_id = 'clinica-alheia'").get() as { n: number }).n,
    0, "o setup reservou o PIN de uma clínica que ainda não existe",
  );
  const vitima = await criarClinica(req, "Clínica Alvo");
  const ataque = await req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(ataque.status, 401);
  const row = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(vitima.tenant) as { pin_hash: string };
  assert.equal(row.pin_hash, "", "o PIN da clínica foi gravado sem login");
  const login = await req("POST", "/api/owner/login", { pin: "1234" }, { "x-facin-tenant": vitima.tenant });
  assert.equal(login.status, 401);
  // Sem o segredo do suporte, o `default` também não cria PIN sem token.
  const piloto = await req("POST", "/api/owner/setup", { pin: "123456" });
  assert.equal(piloto.status, 404);
  // Logada na conta e com a senha dela, a dona cria o PIN (6 a 8 dígitos).
  const daDona = await req("POST", "/api/owner/setup", { pin: "864213", senha: "senha123" }, vitima.auth);
  assert.equal(daDona.status, 200, JSON.stringify(daDona.body));
  // O segredo girou: o token antigo caiu; sem a senha, o token novo não troca o PIN.
  const novo = { authorization: `Bearer ${daDona.body.token}`, "x-facin-tenant": vitima.tenant };
  assert.equal((await req("POST", "/api/owner/setup", { pin: "111111" }, vitima.auth)).status, 409);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "111111" }, novo)).status, 403);
  assert.equal((await req("POST", "/api/owner/login", { pin: "864213" }, { "x-facin-tenant": vitima.tenant })).status, 200);
});

test("guarda: sem token é 401 mesmo sem PIN; token de outra clínica também", async () => {
  const { req } = setup({
    // Resto do ambiente antigo: não abre mais nada.
    CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
    CF_ACCESS_AUD: "PREENCHER_APOS_ACCESS",
    FACIN_OWNER_PIN: "1234",
  });
  assert.equal((await req("GET", "/api/owner/resumo")).status, 401);
  assert.equal((await req("GET", "/api/settings")).status, 401);
  assert.equal((await req("POST", "/api/owner/login", { pin: "1234" })).status, 401, "PIN global do Worker ainda entra");
  const a = await criarClinica(req, "Clínica A");
  const b = await criarClinica(req, "Clínica B");
  assert.equal((await req("GET", "/api/owner/clientes", undefined, { "x-facin-tenant": a.tenant })).status, 401);
  assert.equal((await req("GET", "/api/settings", undefined, { "x-facin-tenant": a.tenant })).status, 401);
  const cruzado = await req("GET", "/api/owner/clientes", undefined, { authorization: b.auth.authorization, "x-facin-tenant": a.tenant });
  assert.equal(cruzado.status, 401);
  assert.equal((await req("GET", "/api/owner/clientes", undefined, a.auth)).status, 200);
});

test("limite: 5 PINs errados bloqueiam o 6º, até o certo; senha e cadastro também", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246813" }, { "x-facin-suporte": SUPORTE })).status, 200);
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/owner/login", { pin: "111111" }, { "cf-connecting-ip": "203.0.113.9" });
    assert.equal(r.status, 401);
  }
  const bloqueado = await req("POST", "/api/owner/login", { pin: "246813" }, { "cf-connecting-ip": "203.0.113.10" });
  assert.equal(bloqueado.status, 429);
  assert.match(String(bloqueado.body.error), /tentativas|minuto/i);

  const loja = await criarClinica(req, "Clínica Senha");
  for (let i = 0; i < 5; i++) {
    assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "errada99" })).status, 401);
  }
  assert.equal((await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" })).status, 429);

  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/api/auth/cadastro", { email: `spam${i}@x.com`, senha: "senha123", nome_clinica: `Spam ${i}` }, { "cf-connecting-ip": "203.0.113.50" });
    assert.equal(r.status, 201);
  }
  const sexto = await req("POST", "/api/auth/cadastro", { email: "spam9@x.com", senha: "senha123", nome_clinica: "Spam 9" }, { "cf-connecting-ip": "203.0.113.50" });
  assert.equal(sexto.status, 429);
});

test("pbkdf2: PIN e senha no hash antigo entram e são refeitos em PBKDF2", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Hash");
  const sal = "abcd";
  const legado = async (v: string) => {
    const dig = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${sal}:${v}`));
    return `${sal}$${Buffer.from(dig).toString("hex")}`;
  };
  sqlite.prepare("UPDATE tenant_contas SET senha_hash = ? WHERE email = ?").run(await legado("senha123"), loja.email);
  const r = await req("POST", "/api/auth/login", { email: loja.email, senha: "senha123" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const novo = sqlite.prepare("SELECT senha_hash FROM tenant_contas WHERE email = ?").get(loja.email) as { senha_hash: string };
  assert.match(novo.senha_hash, /^pbkdf2\$/);

  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await legado("4321"), loja.tenant);
  const pin = await req("POST", "/api/owner/login", { pin: "4321" }, { "x-facin-tenant": loja.tenant });
  assert.equal(pin.status, 200, JSON.stringify(pin.body));
  const pinNovo = sqlite.prepare("SELECT pin_hash FROM owner_auth WHERE tenant_id = ?").get(loja.tenant) as { pin_hash: string };
  assert.match(pinNovo.pin_hash, /^pbkdf2\$/);
});

test("isolamento: remarcar com profissional de outra clínica é recusado e nomes alheios não vazam", async () => {
  const { req, sqlite } = setup();
  const a = await criarClinica(req, "Clínica Isola A");
  const b = await criarClinica(req, "Clínica Isola B");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  sqlite.prepare("UPDATE profissionais SET name = 'Profissional Secreta' WHERE id = ?").run(doB.profissional);
  const data = proximoDiaUtil();
  const marcado = await req("POST", `/api/public/agendamentos?tenant=${a.tenant}`, {
    nome: "Cliente A", telefone: "(81) 99999-1000", procedimento_id: doA.procedimento, profissional_id: doA.profissional,
    data, hora: "08:00", termo_aceito: true,
  });
  assert.equal(marcado.status, 201, JSON.stringify(marcado.body));
  const remarcar = await req("POST", `/api/public/agendamentos/${marcado.body.identifier}/remarcar?tenant=${a.tenant}`, {
    telefone: "(81) 99999-1000", data, hora: "10:00", profissional_id: doB.profissional,
  });
  assert.equal(remarcar.status, 400);
  const salvo = sqlite.prepare("SELECT profissional_id FROM agendamentos WHERE identifier = ? AND tenant_id = ?")
    .get(marcado.body.identifier, a.tenant) as { profissional_id: number };
  assert.equal(salvo.profissional_id, doA.profissional);

  // Procedimento de outra clínica não entra no vínculo da profissional.
  const vinculo = await req("PUT", `/api/owner/profissionais/${doA.profissional}/procedimentos`, {
    procedimento_ids: [doA.procedimento, doB.procedimento],
  }, a.auth);
  assert.equal(vinculo.status, 200);
  const alheio = sqlite.prepare(
    "SELECT COUNT(*) as n FROM profissional_procedimentos WHERE tenant_id = ? AND procedimento_id = ?",
  ).get(a.tenant, doB.procedimento) as { n: number };
  assert.equal(alheio.n, 0, "procedimento de outra clínica entrou no vínculo");

  // Uma linha antiga que aponte para a profissional de B não mostra o nome dela no painel de A.
  sqlite.prepare("UPDATE agendamentos SET profissional_id = ? WHERE identifier = ? AND tenant_id = ?")
    .run(doB.profissional, marcado.body.identifier, a.tenant);
  const lista = await req("GET", "/api/owner/agendamentos", undefined, a.auth);
  assert.equal(lista.status, 200);
  assert.ok(!JSON.stringify(lista.body).includes("Profissional Secreta"), "nome da profissional de outra clínica vazou");
  const caixa = await req("GET", `/api/owner/agendamentos?data=${data}`, undefined, a.auth);
  assert.ok(!JSON.stringify(caixa.body).includes("Profissional Secreta"), "nome vazou na agenda do dia");
});

test("público: anamnese, observações e nome da cliente nunca saem pelas rotas abertas", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Privada");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const telefone = "(81) 98888-7777";
  const primeira = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Maria Sigilo", telefone, procedimento_id: procedimento, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "09:00", termo_aceito: true, observacoes: "nota-privada-da-cliente",
  });
  assert.equal(primeira.status, 201, JSON.stringify(primeira.body));
  // A dona registra a anamnese da cliente no painel.
  const cliente = sqlite.prepare("SELECT id FROM clientes WHERE tenant_id = ? AND phone = '81988887777'").get(loja.tenant) as { id: number };
  const anamnese = await req("PUT", `/api/owner/clientes/${cliente.id}/anamnese`, {
    anamnese_alergias: "alergia-a-latex", anamnese_acido_remedio: "isotretinoina-oral",
    anamnese_gestacao: "gestante-12-semanas", anamnese_procedimento_anterior: "peeling-anterior",
    anamnese_observacoes: "pele-sensivel-segredo", consentimento_cliente: true,
  }, loja.auth);
  assert.equal(anamnese.status, 200, JSON.stringify(anamnese.body));

  const proibidos = [
    "alergia-a-latex", "isotretinoina", "gestante", "peeling-anterior", "pele-sensivel-segredo",
    "nota-privada-da-cliente", "anamnese", "observacoes", "Maria Sigilo", "81988887777", "cliente_id",
  ];
  const semVazamento = (onde: string, corpo: unknown) => {
    const texto = JSON.stringify(corpo);
    for (const p of proibidos) assert.ok(!texto.includes(p), `${onde} vazou ${p}`);
  };

  // O telefone sozinho não lista nada (A2): a lista por telefone não existe mais.
  const meus = await req("GET", `/api/public/meus-agendamentos?telefone=81988887777&tenant=${loja.tenant}`);
  assert.equal(meus.status, 404);
  semVazamento("meus-agendamentos", meus.body);
  // Com o código E o telefone, só data, hora, procedimento, profissional e status.
  const meu = await req("GET", `/api/public/agendamentos/${primeira.body.identifier}?telefone=81988887777&tenant=${loja.tenant}`);
  assert.equal(meu.status, 200);
  semVazamento("consulta por código", meu.body);
  assert.deepEqual(Object.keys(meu.body.booking).sort(), ["end_time", "identifier", "procedimento_name", "profissional_name", "scheduled_date", "start_time", "status"]);
  const outroTel = await req("GET", `/api/public/agendamentos/${primeira.body.identifier}?telefone=81911112222&tenant=${loja.tenant}`);
  assert.equal(outroTel.status, 404);

  const intrusa = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Intrusa", telefone, procedimento_id: procedimento, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "14:00", termo_aceito: true,
  });
  assert.equal(intrusa.status, 201, JSON.stringify(intrusa.body));
  semVazamento("agendamento público", intrusa.body);
  const nome = sqlite.prepare("SELECT name FROM clientes WHERE id = ?").get(cliente.id) as { name: string };
  assert.equal(nome.name, "Maria Sigilo", "a agenda pública trocou o nome da cliente");

  const remarcado = await req("POST", `/api/public/agendamentos/${primeira.body.identifier}/remarcar?tenant=${loja.tenant}`, {
    telefone, data: proximoDiaUtil(), hora: "11:00",
  });
  assert.equal(remarcado.status, 200, JSON.stringify(remarcado.body));
  semVazamento("remarcar", remarcado.body);

  // Sem o código certo, o telefone sozinho não remarca nem cancela.
  const semCodigo = await req("POST", `/api/public/agendamentos/AGD-999-ABCDEF/cancelar?tenant=${loja.tenant}`, { telefone });
  assert.equal(semCodigo.status, 404);
  const outroTelefone = await req("POST", `/api/public/agendamentos/${primeira.body.identifier}/cancelar?tenant=${loja.tenant}`, {
    telefone: "(81) 91111-2222",
  });
  assert.equal(outroTelefone.status, 404);
});

test("pix: clínica cadastrada nunca usa o Pix do Worker; usa o dela", async () => {
  const { req } = setup({ FACIN_PIX_CHAVE: "123e4567-e89b-12d3-a456-426614174000", FACIN_PIX_NOME: "FACIN", FACIN_PIX_CIDADE: "RECIFE", FACIN_SHOP_NAME: "Estética Piloto" });
  const loja = await criarClinica(req, "Clínica Pix");
  assert.equal((await req("PUT", "/api/settings", { sinal_tipo: "fixo", sinal_valor: 10 }, loja.auth)).status, 200);
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const agendar = (hora: string, telefone: string) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente Pix", telefone, procedimento_id: procedimento, profissional_id: profissional,
    data: proximoDiaUtil(), hora, termo_aceito: true,
  });
  const semPix = await agendar("08:00", "(81) 97777-0001");
  assert.equal(semPix.status, 201, JSON.stringify(semPix.body));
  assert.equal(semPix.body.pix_payload, "", "não pode cair no Pix do Worker");
  const vitrine = await req("GET", `/api/public/loja?tenant=${loja.tenant}`);
  assert.equal(vitrine.body.pix.configurado, false);
  assert.equal(vitrine.body.nome, "Clínica Pix", "o nome do Worker apareceu na vitrine de outra clínica");

  assert.equal((await req("PUT", "/api/settings", { pix_chave: "chave errada" }, loja.auth)).status, 400);
  const salvo = await req("PUT", "/api/settings", { pix_chave: "dona@clinicapix.com", pix_nome: "Clinica Pix", pix_cidade: "RECIFE" }, loja.auth);
  assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
  const comPix = await agendar("10:00", "(81) 97777-0002");
  assert.equal(comPix.status, 201);
  assert.ok(String(comPix.body.pix_payload).includes("dona@clinicapix.com"));
  assert.ok(!String(comPix.body.pix_payload).includes("123e4567"));
});

test("identificador: agendamentos ao mesmo tempo não repetem o AGD-N nem dão erro", async () => {
  const { req } = setup();
  const a = await criarClinica(req, "Clínica Um");
  const b = await criarClinica(req, "Clínica Dois");
  const doA = await primeiros(req, a.tenant);
  const doB = await primeiros(req, b.tenant);
  const data = proximoDiaUtil();
  const horas = ["08:00", "10:00", "12:00", "14:00", "16:00", "18:00"];
  const pedidos = horas.flatMap((hora, i) => [a, b].map((loja, j) => {
    const ids = loja === a ? doA : doB;
    return req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: `Cliente ${i}${j}`, telefone: `(81) 96666-00${i}${j}`, procedimento_id: ids.procedimento,
      profissional_id: ids.profissional, data, hora, termo_aceito: true,
    });
  }));
  const respostas = await Promise.all(pedidos);
  for (const r of respostas) assert.equal(r.status, 201, JSON.stringify(r.body));
  const ids = respostas.map((r) => r.body.identifier as string);
  assert.equal(new Set(ids).size, ids.length, `identificadores repetidos: ${ids.join(", ")}`);
});

test("plano: a dona não marca o pago; só o suporte com o segredo", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarClinica(req, "Clínica Plano");
  for (const metodo of ["POST", "PUT", "PATCH"]) {
    const dona = await req(metodo, "/api/owner/plano", { plano: "pago" }, loja.auth);
    assert.equal(dona.status, 403);
  }
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "gratis");
  const pelaDona = await req("PUT", `/api/suporte/plano/${loja.tenant}`, { plano: "pago", ativado_por: "dona" }, loja.auth);
  assert.equal(pelaDona.status, 401);
  const suporte = await req("PUT", `/api/suporte/plano/${loja.tenant}`, { plano: "pago", ativado_por: "suporte" }, { authorization: `Bearer ${SUPORTE}` });
  assert.equal(suporte.status, 200);
  assert.equal((await req("GET", "/api/owner/plano", undefined, loja.auth)).body.plano, "pago");
});

test("endereço: troca uma vez só, leva tudo junto, e não troca no plano pago", async () => {
  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarClinica(req, "Clínica Endereço");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente", telefone: "(81) 95555-0000", procedimento_id: procedimento, profissional_id: profissional,
    data: proximoDiaUtil(), hora: "08:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  sqlite.prepare("INSERT INTO uso_mensal (tenant_id, mes, metrica, total) VALUES (?, '2026-12', 'atendimentos', 3)").run(loja.tenant);
  // Linha solta do endereço novo (uso do mês sem dona) não quebra a troca:
  // é a única que pode ser apagada.
  sqlite.prepare("INSERT INTO uso_mensal (tenant_id, mes, metrica, total) VALUES ('endereco-novo', '2026-12', 'atendimentos', 99)").run();
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES ('endereco-novo', 'gratis')").run();

  const semToken = await req("POST", "/api/auth/slug", { slug: "endereco-novo" }, { "x-facin-tenant": loja.tenant });
  assert.equal(semToken.status, 401);
  const troca = await req("POST", "/api/auth/slug", { slug: "endereco-novo" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  for (const tabela of ["tenant_plano", "uso_mensal", "agendamentos", "clientes", "profissionais", "procedimentos", "owner_auth", "tenant_contas", "configuracoes", "lembretes_fila"]) {
    const velho = sqlite.prepare(`SELECT COUNT(*) as n FROM ${tabela} WHERE tenant_id = ?`).get(loja.tenant) as { n: number };
    assert.equal(velho.n, 0, `${tabela} ficou no endereço antigo`);
  }
  const uso = sqlite.prepare("SELECT total FROM uso_mensal WHERE tenant_id = 'endereco-novo'").get() as { total: number };
  assert.equal(uso.total, 3);
  const cfg = sqlite.prepare("SELECT nome FROM configuracoes WHERE tenant_id = 'endereco-novo'").get() as { nome: string };
  assert.equal(cfg.nome, "Clínica Endereço");
  const novoAuth = { authorization: `Bearer ${troca.body.token}`, "x-facin-tenant": "endereco-novo" };
  assert.equal((await req("GET", "/api/owner/clientes", undefined, novoAuth)).status, 200);
  const segunda = await req("POST", "/api/auth/slug", { slug: "outro-endereco" }, novoAuth);
  assert.equal(segunda.status, 403);

  const paga = await criarClinica(req, "Clínica Paga");
  await req("PUT", `/api/suporte/plano/${paga.tenant}`, { plano: "pago", ativado_por: "suporte" }, { authorization: `Bearer ${SUPORTE}` });
  const noPago = await req("POST", "/api/auth/slug", { slug: "pago-novo" }, paga.auth);
  assert.equal(noPago.status, 403);

  // Tenant sem linha em `tenants` (o piloto) não troca o endereço.
  sqlite.prepare("INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES ('default', '', 'segredo-piloto-de-teste')").run();
  const { signOwnerToken } = await import("./core/cripto.ts");
  const piloto = await req("POST", "/api/auth/slug", { slug: "piloto-novo" }, {
    authorization: `Bearer ${await signOwnerToken("segredo-piloto-de-teste", "default")}`,
  });
  assert.equal(piloto.status, 403);
});

/** Clínica do piloto antigo: PIN e dados, sem linha em `tenants`. */
async function clinicaOrfa(sqlite: ReturnType<typeof setup>["sqlite"], slug: string) {
  const { hashPin } = await import("./core/cripto.ts");
  sqlite.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)").run(slug, await hashPin("7531"), `segredo-orfa-${slug}`);
  sqlite.prepare("INSERT INTO clientes (tenant_id, name, phone, anamnese_alergias) VALUES (?, 'Cliente Antiga', '81977776666', 'dipirona')").run(slug);
  sqlite.prepare("INSERT INTO agendamentos (tenant_id, identifier, cliente_id, scheduled_date, start_time, observacoes) VALUES (?, 'AGD-1', 1, '2026-01-10', '09:00', 'gestante')").run(slug);
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome) VALUES (?, 'Clínica Antiga')").run(slug);
}

function contagem(sqlite: ReturnType<typeof setup>["sqlite"], slug: string) {
  const n = (t: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?`).get(slug) as { n: number }).n;
  return { owner_auth: n("owner_auth"), clientes: n("clientes"), agendamentos: n("agendamentos"), configuracoes: n("configuracoes") };
}

test("endereço (B1): trocar para o endereço de uma clínica antiga sem linha em tenants dá 409 e não apaga nada", async () => {
  const { req, sqlite } = setup();
  await clinicaOrfa(sqlite, "bela-pele");
  const antes = contagem(sqlite, "bela-pele");
  const atacante = await criarClinica(req, "Clínica Atacante");
  const troca = await req("POST", "/api/auth/slug", { slug: "bela-pele" }, atacante.auth);
  assert.equal(troca.status, 409, JSON.stringify(troca.body));
  assert.deepEqual(contagem(sqlite, "bela-pele"), antes);
  const secret = sqlite.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = 'bela-pele'").get() as { jwt_secret: string };
  assert.equal(secret.jwt_secret, "segredo-orfa-bela-pele");
  // A dona antiga continua entrando com o PIN dela.
  const login = await req("POST", "/api/owner/login?tenant=bela-pele", { pin: "7531" });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  // Endereço com linha só em configurações (ou com plano pago) também é de alguém.
  sqlite.prepare("INSERT INTO configuracoes (tenant_id, nome) VALUES ('so-config', 'X')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-config" }, atacante.auth)).status, 409);
  sqlite.prepare("INSERT INTO tenant_plano (tenant_id, plano) VALUES ('so-pago', 'pago')").run();
  assert.equal((await req("POST", "/api/auth/slug", { slug: "so-pago" }, atacante.auth)).status, 409);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_plano WHERE tenant_id = 'so-pago'").get() as { n: number }).n, 1);
});

test("endereço (B1): cadastro com o nome de uma clínica antiga nunca recebe o endereço nem o segredo dela", async () => {
  const { req, sqlite } = setup();
  await clinicaOrfa(sqlite, "bela-pele");
  const antes = contagem(sqlite, "bela-pele");
  const r = await req("POST", "/api/auth/cadastro", { email: "nova@x.com", senha: "senha123", nome_clinica: "Bela Pele" }, { "cf-connecting-ip": "198.51.100.200" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.notEqual(r.body.tenant, "bela-pele");
  assert.deepEqual(contagem(sqlite, "bela-pele"), antes);
  // O token novo não abre a clínica antiga.
  const cruzado = await req("GET", "/api/owner/clientes", undefined, { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": "bela-pele" });
  assert.equal(cruzado.status, 401);
});

test("endereço (M3): o endereço antigo não volta a ficar livre depois da troca", async () => {
  const { req } = setup();
  const loja = await criarClinica(req, "Bela Face");
  assert.equal(loja.tenant, "bela-face");
  const troca = await req("POST", "/api/auth/slug", { slug: "bela-face-nova" }, loja.auth);
  assert.equal(troca.status, 200, JSON.stringify(troca.body));
  const nova = await criarClinica(req, "Bela Face");
  assert.notEqual(nova.tenant, "bela-face");
  const outra = await criarClinica(req, "Outra Face");
  assert.equal((await req("POST", "/api/auth/slug", { slug: "bela-face" }, outra.auth)).status, 409);
});

test("limite: 30 PINs errados em paralelo, no máximo 5 passam do limite; cadastros com e-mail repetido também param (M5)", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await req("POST", "/api/owner/setup", { pin: "246813" }, { "x-facin-suporte": SUPORTE })).status, 200);
  const respostas = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    req("POST", "/api/owner/login", { pin: "1111" }, { "cf-connecting-ip": `203.0.113.${100 + i}` })));
  const naoBarrados = respostas.filter((r) => r.status !== 429).length;
  assert.ok(naoBarrados <= 5, `${naoBarrados} tentativas passaram do limite`);
  // M5: "e-mail já tem conta" também conta como tentativa de cadastro.
  const loja = await criarClinica(req, "Clínica Repetida");
  const repetidos = [];
  for (let i = 0; i < 8; i++) {
    repetidos.push((await req("POST", "/api/auth/cadastro", { email: loja.email, senha: "senha123", nome_clinica: "Clínica X" }, { "cf-connecting-ip": "203.0.113.77" })).status);
  }
  assert.deepEqual(repetidos.slice(0, 5), [409, 409, 409, 409, 409]);
  assert.equal(repetidos[7], 429);
});

test("google: e-mail cadastrado com senha por outra pessoa não entra nem é ligado pelo Google", async (t) => {
  const original = globalThis.fetch;
  const CLIENT = "cliente.apps.googleusercontent.com";
  let sub = "google-sub-da-vitima";
  let email = "vitima@gmail.com";
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: CLIENT, iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email, sub, name: "Vítima",
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: CLIENT });
  // A atacante cadastra antes o e-mail da vítima, com a senha dela (atacante).
  const pre = await req("POST", "/api/auth/cadastro", { email, senha: "senha-atacante", nome_clinica: "Armadilha" }, { "cf-connecting-ip": "198.51.100.90" });
  assert.equal(pre.status, 201);
  const r = await req("POST", "/api/auth/google", { id_token: "token-valido" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  const conta = sqlite.prepare("SELECT google_sub FROM tenant_contas WHERE email = ?").get(email) as { google_sub: string };
  assert.equal(conta.google_sub, "");
  // Conta nova pelo Google, depois entra de novo pelo mesmo google_sub.
  email = "nova@gmail.com"; sub = "google-sub-nova";
  const nova = await req("POST", "/api/auth/google", { id_token: "token-valido", nome_clinica: "Clínica Google" });
  assert.equal(nova.status, 201, JSON.stringify(nova.body));
  const denovo = await req("POST", "/api/auth/google", { id_token: "token-valido" });
  assert.equal(denovo.status, 200);
  assert.equal(denovo.body.tenant, nova.body.tenant);
});

test("pacote (A3/A4): a agenda pública não gasta o pacote; no painel, 1 crédito paga 1 agendamento mesmo em paralelo e volta ao pacote certo", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Pacote");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const telefone = "(81) 97777-1234";
  const dia = proximoDiaUtil(2);
  const r = await req("POST", "/api/owner/agendamentos", {
    nome: "Dona do Pacote", telefone, procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "08:00",
  }, loja.auth);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const cliente = sqlite.prepare("SELECT id FROM clientes WHERE tenant_id = ? AND phone = '81977771234'").get(loja.tenant) as { id: number };
  const pacote = sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number };
  assert.equal((await req("POST", `/api/owner/clientes/${cliente.id}/pacote`, { pacote_id: pacote.id, forma_pagamento: "pix" }, loja.auth)).status, 201);
  sqlite.prepare("UPDATE pacotes_clientes SET creditos_restantes = 1 WHERE cliente_id = ?").run(cliente.id);

  // Estranha com o telefone da cliente: paga avulso, não usa nem revela o pacote.
  const estranha = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Estranha", telefone, procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "13:00", termo_aceito: true,
  });
  assert.equal(estranha.status, 201, JSON.stringify(estranha.body));
  assert.equal(estranha.body.credito_origem, undefined);
  assert.ok(estranha.body.total > 0);
  const saldo = () => (sqlite.prepare("SELECT creditos_restantes AS n FROM pacotes_clientes WHERE cliente_id = ?").get(cliente.id) as { n: number }).n;
  assert.equal(saldo(), 1);

  // No painel, 6 agendamentos ao mesmo tempo com 1 crédito: só 1 sai como pacote.
  const horas = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"];
  const todos = await Promise.all(horas.map((hora) => req("POST", "/api/owner/agendamentos", {
    nome: "Dona do Pacote", telefone, procedimento_id: procedimento, profissional_id: profissional, data: dia, hora,
  }, loja.auth)));
  for (const t of todos) assert.equal(t.status, 201, JSON.stringify(t.body));
  const comPacote = sqlite.prepare("SELECT id FROM agendamentos WHERE tenant_id = ? AND credito_origem = 'pacote'").all(loja.tenant) as Array<{ id: number }>;
  assert.equal(comPacote.length, 1);
  assert.equal(saldo(), 0);

  // Cancelar devolve no pacote de onde saiu, não no mais recente.
  const outro = sqlite.prepare("INSERT INTO pacotes_clientes (tenant_id, cliente_id, pacote_id, creditos_restantes, comprado_em, valido_ate) VALUES (?, ?, ?, 0, '2099-01-01', '2099-12-31')").run(loja.tenant, cliente.id, pacote.id);
  assert.equal((await req("PATCH", `/api/owner/agendamentos/${comPacote[0].id}/status`, { status: "cancelado" }, loja.auth)).status, 200);
  assert.equal(saldo(), 1);
  const novo = sqlite.prepare("SELECT creditos_restantes AS n FROM pacotes_clientes WHERE id = ?").get(Number(outro.lastInsertRowid)) as { n: number };
  assert.equal(novo.n, 0);
});

test("limite público (M1/B3): 30 agendamentos por hora por IP e clínica; consulta 20 em 15 min; clínica inventada 404 sem criar linhas", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Lotada");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const dia = proximoDiaUtil(3);
  // 9 horários por dia útil (08h a 16h); dias distintos.
  const dias: string[] = [];
  for (let k = 3; dias.length < 4; k++) { const d = proximoDiaUtil(k); if (!dias.includes(d)) dias.push(d); }
  const status: number[] = [];
  for (let i = 0; i < 31; i++) {
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: `Cliente ${i}`, telefone: `(81) 9${String(70000000 + i)}`, procedimento_id: procedimento, profissional_id: profissional,
      data: dias[Math.floor(i / 9)], hora: `${String(8 + (i % 9)).padStart(2, "0")}:00`, termo_aceito: true,
    }, { "cf-connecting-ip": "203.0.113.200" });
    status.push(r.status);
  }
  assert.equal(status.filter((s) => s === 429).length, 1, JSON.stringify(status));
  assert.equal(status[30], 429);
  // Outro IP segue agendando: de fora, ninguém trava a agenda da clínica.
  const outroIp = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Outra", telefone: "(81) 96666-0000", procedimento_id: procedimento, profissional_id: profissional,
    data: dias[3], hora: "15:00", termo_aceito: true,
  }, { "cf-connecting-ip": "203.0.113.201" });
  assert.equal(outroIp.status, 201, JSON.stringify(outroIp.body));

  const consultas: number[] = [];
  for (let i = 0; i < 21; i++) {
    consultas.push((await req("GET", `/api/public/agendamentos/AGD-${900 + i}-ABCDEF?telefone=81911112222&tenant=${loja.tenant}`, undefined, { "cf-connecting-ip": "203.0.113.202" })).status);
  }
  assert.deepEqual(consultas.slice(0, 20), Array(20).fill(404));
  assert.equal(consultas[20], 429);
  const cancelar = await req("POST", `/api/public/agendamentos/AGD-1-ABCDEF/cancelar?tenant=${loja.tenant}`, { telefone: "81911112222" }, { "cf-connecting-ip": "203.0.113.202" });
  assert.equal(cancelar.status, 429);

  const linhas = () => ["tenant_plano", "uso_mensal", "clientes", "agendamentos", "configuracoes"].map((t) =>
    (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = 'nao-existe'`).get() as { n: number }).n);
  for (const path of ["/api/public/loja", "/api/public/procedimentos", "/api/public/disponibilidade?procedimento_id=1&data=2099-01-05&"]) {
    const r = await req("GET", `${path}${path.includes("?") ? "" : "?"}tenant=nao-existe`);
    assert.equal(r.status, 404, path);
  }
  const fantasma = await req("POST", "/api/public/agendamentos?tenant=nao-existe", {
    nome: "Fantasma", telefone: "(81) 95555-1111", procedimento_id: 1, profissional_id: 1, data: dia, hora: "08:00", termo_aceito: true,
  });
  assert.equal(fantasma.status, 404);
  assert.deepEqual(linhas(), [0, 0, 0, 0, 0]);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM tentativas_login WHERE chave LIKE '%nao-existe%'").get() as { n: number }).n, 0);
});

test("LGPD (A5/N3): termo com data/hora no agendamento; nem o painel nem a agenda consentem na ficha pela cliente", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Termo");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const dia = proximoDiaUtil(2);
  // Termo desmarcado na agenda: recusado.
  const sem = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Sem Termo", telefone: "(81) 94444-0000", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "08:00",
  });
  assert.equal(sem.status, 400);
  const pub = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Cliente Nova", telefone: "(81) 94444-0001", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "08:00", termo_aceito: true,
  });
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  const ag = sqlite.prepare("SELECT termo_aceito, termo_aceito_em, termo_versao FROM agendamentos WHERE identifier = ?").get(pub.body.identifier) as Record<string, unknown>;
  assert.equal(ag.termo_aceito, 1);
  assert.match(String(ag.termo_aceito_em), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  assert.ok(ag.termo_versao);
  // N3: o termo da agenda fica no agendamento; a ficha da cliente não ganha
  // consentimento de saúde (quem agendou pode não ser a titular).
  const nova = sqlite.prepare("SELECT consentimento_em, consentimento_origem FROM clientes WHERE phone = '81944440001'").get() as Record<string, string>;
  assert.equal(nova.consentimento_em, "");
  assert.equal(nova.consentimento_origem, "");

  // Cliente cadastrada pela dona: nem o painel nem uma estranha na agenda pública consentem por ela.
  const painel = await req("POST", "/api/owner/agendamentos", {
    nome: "Cliente Balcão", telefone: "(81) 94444-0002", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "10:00",
  }, loja.auth);
  assert.equal(painel.status, 201);
  const agPainel = sqlite.prepare("SELECT termo_aceito, termo_aceito_em FROM agendamentos WHERE identifier = ?").get(painel.body.identifier) as Record<string, unknown>;
  assert.equal(agPainel.termo_aceito, 0);
  assert.equal(agPainel.termo_aceito_em, "");
  const estranha = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Estranha", telefone: "(81) 94444-0002", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "13:00", termo_aceito: true,
  });
  assert.equal(estranha.status, 201);
  const balcao = sqlite.prepare("SELECT id, name, consentimento_em FROM clientes WHERE phone = '81944440002'").get() as { id: number; name: string; consentimento_em: string };
  assert.equal(balcao.name, "Cliente Balcão");
  assert.equal(balcao.consentimento_em, "");

  // Anamnese (dado de saúde) só com o consentimento registrado.
  const semConsent = await req("PUT", `/api/owner/clientes/${balcao.id}/anamnese`, { anamnese_alergias: "látex" }, loja.auth);
  assert.equal(semConsent.status, 409, JSON.stringify(semConsent.body));
  const viaCrud = await req("PUT", `/api/owner/clientes/${balcao.id}`, { anamnese_gestacao: "gestante" }, loja.auth);
  const gest = sqlite.prepare("SELECT anamnese_gestacao FROM clientes WHERE id = ?").get(balcao.id) as { anamnese_gestacao: string };
  assert.equal(gest.anamnese_gestacao, "", `o cadastro gravou anamnese sem consentimento (${viaCrud.status})`);
  const comConsent = await req("PUT", `/api/owner/clientes/${balcao.id}/anamnese`, { anamnese_alergias: "látex", consentimento_cliente: true }, loja.auth);
  assert.equal(comConsent.status, 200, JSON.stringify(comConsent.body));
  const depois = sqlite.prepare("SELECT anamnese_alergias, consentimento_em, consentimento_origem FROM clientes WHERE id = ?").get(balcao.id) as Record<string, string>;
  assert.equal(depois.anamnese_alergias, "látex");
  assert.ok(depois.consentimento_em);
  assert.equal(depois.consentimento_origem, "painel");
});

test("LGPD (A5): a dona exporta todos os dados da cliente em JSON e exclui tudo, inclusive observações e fila; outra clínica não", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Exclui");
  const outra = await criarClinica(req, "Clínica Vizinha");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const pub = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Titular", telefone: "(81) 93333-0001", procedimento_id: procedimento, profissional_id: profissional,
    data: proximoDiaUtil(2), hora: "08:00", termo_aceito: true,
  });
  assert.equal(pub.status, 201);
  const cliente = sqlite.prepare("SELECT id FROM clientes WHERE phone = '81933330001'").get() as { id: number };
  const ag = sqlite.prepare("SELECT id FROM agendamentos WHERE identifier = ?").get(pub.body.identifier) as { id: number };
  await req("PATCH", `/api/owner/agendamentos/${ag.id}/atendimento`, { observacoes: "gestante, usa roacutan", produtos_usados: "ácido" }, loja.auth);
  await req("PUT", `/api/owner/clientes/${cliente.id}/anamnese`, { anamnese_alergias: "dipirona", consentimento_cliente: true }, loja.auth);
  const pacote = sqlite.prepare("SELECT id FROM pacotes WHERE tenant_id = ? LIMIT 1").get(loja.tenant) as { id: number };
  await req("POST", `/api/owner/clientes/${cliente.id}/pacote`, { pacote_id: pacote.id, forma_pagamento: "pix" }, loja.auth);
  const msg = sqlite.prepare("INSERT INTO mensagens_agendadas (tenant_id, titulo, mensagem) VALUES (?, 'Promo', 'Oi')").run(loja.tenant);
  sqlite.prepare("INSERT INTO mensagem_envios (tenant_id, mensagem_id, cliente_id) VALUES (?, ?, ?)").run(loja.tenant, Number(msg.lastInsertRowid), cliente.id);
  const fila = (sqlite.prepare("SELECT COUNT(*) AS n FROM lembretes_fila WHERE agendamento_id = ?").get(ag.id) as { n: number }).n;
  assert.ok(fila > 0, "o agendamento devia ter lembretes na fila");

  const exp = await req("GET", `/api/owner/clientes/${cliente.id}/exportar`, undefined, loja.auth);
  assert.equal(exp.status, 200);
  const texto = JSON.stringify(exp.body);
  for (const p of ["Titular", "81933330001", "gestante, usa roacutan", "dipirona", "consentimento_em", "termo_aceito_em"]) assert.ok(texto.includes(p), `exportação sem ${p}`);
  assert.equal(exp.body.agendamentos.length, 1);
  assert.equal(exp.body.pacotes.length, 1);
  assert.equal(exp.body.mensagens.length, 1);
  assert.equal((await req("GET", `/api/owner/clientes/${cliente.id}/exportar`, undefined, outra.auth)).status, 404);
  assert.equal((await req("DELETE", `/api/owner/clientes/${cliente.id}`, undefined, outra.auth)).status, 404);

  assert.equal((await req("DELETE", `/api/owner/clientes/${cliente.id}`, undefined, loja.auth)).status, 200);
  const sobrou = (sql: string, ...p: unknown[]) => (sqlite.prepare(sql).get(...p) as { n: number }).n;
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM clientes WHERE id = ?", cliente.id), 0);
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM agendamentos WHERE cliente_id = ? AND tenant_id = ?", cliente.id, loja.tenant), 0);
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM agendamentos WHERE observacoes LIKE '%roacutan%'"), 0);
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM lembretes_fila WHERE agendamento_id = ?", ag.id), 0);
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM mensagem_envios WHERE cliente_id = ?", cliente.id), 0);
  assert.equal(sobrou("SELECT COUNT(*) AS n FROM pacotes_clientes WHERE cliente_id = ?", cliente.id), 0);
});

test("privacidade: diz quem é controladora e operadora, a base legal e o contato do titular, sem prometer o que não existe", async () => {
  const { createApp: mk } = await import("./index.ts");
  const { db } = makeTestDb();
  const res = await mk().request("/privacidade", {}, { DB: db as never });
  const html = await res.text();
  assert.match(html, /controladora/i);
  assert.match(html, /operadora/i);
  assert.match(html, /art\. 11/);
  assert.match(html, /usefacin@gmail\.com/);
  assert.match(html, /thelinkpays/i);
  assert.ok(!/em até 30 dias/.test(html), "promete prazo de exclusão que o sistema não controla");
});

test("equipe: quem é removido perde a sessão na hora; quem removeu recebe token novo", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarClinica(req, "Clínica Equipe");
  await req("PUT", `/api/suporte/plano/${loja.tenant}`, { plano: "pago", ativado_por: "suporte", usuarios_extra: 1 }, { authorization: `Bearer ${SUPORTE}` });
  const add = await req("POST", "/api/owner/equipe", { nome: "Recepção", email: "recepcao@x.com", senha: "senha123", senha_dona: "senha123" }, loja.auth);
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const login = await req("POST", "/api/auth/login", { email: "recepcao@x.com", senha: "senha123" });
  assert.equal(login.status, 200);
  const recepcao = { authorization: `Bearer ${login.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("GET", "/api/owner/clientes", undefined, recepcao)).status, 200);
  const del = await req("DELETE", `/api/owner/equipe/${add.body.id}`, undefined, loja.auth);
  assert.equal(del.status, 200);
  assert.equal((await req("GET", "/api/owner/clientes", undefined, recepcao)).status, 401);
  assert.equal((await req("GET", "/api/owner/clientes", undefined, { authorization: `Bearer ${del.body.token}`, "x-facin-tenant": loja.tenant })).status, 200);
});

test("deploy sem a migração (M4): configurações falham alto em vez de voltar ao padrão", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Sem Migração");
  sqlite.exec("ALTER TABLE configuracoes DROP COLUMN pix_cidade");
  const original = console.error;
  console.error = () => {};
  try {
    const r = await req("GET", `/api/public/loja?tenant=${loja.tenant}`);
    assert.equal(r.status, 500);
  } finally {
    console.error = original;
  }
});
