import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";

// Rodada 3 da revisão independente: o que ainda impedia vender.
// Cada teste falha no código anterior (Google plantado, PIN da equipe,
// piloto aberto, limite contando erro de formulário, código sequencial,
// consentimento por terceiro, corridas de horário e de endereço).

const SUPORTE = "token-do-suporte-com-mais-de-24-caracteres";
const CODIGO_NOVO = /^AGD-\d+-[2-9A-HJ-NP-Z]{6}$/;

function proximoDiaUtil(dias = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** O n-ésimo dia útil a partir de amanhã (0 = o primeiro), todos distintos. */
function diaUtil(n: number): string {
  const d = new Date();
  let achados = -1;
  while (achados < n) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) achados++;
  }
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
async function criarClinica(req: ReturnType<typeof setup>["req"], nome: string, email?: string) {
  const n = ++contas;
  const e = email ?? `dona-r3-${n}@clinica.com`;
  const r = await req("POST", "/api/auth/cadastro", { email: e, senha: "senha123", nome_clinica: nome }, { "cf-connecting-ip": `198.51.100.${n}` });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tenant = r.body.tenant as string;
  return { tenant, email: e, auth: { authorization: `Bearer ${r.body.token}`, "x-facin-tenant": tenant } };
}

async function primeiros(req: ReturnType<typeof setup>["req"], tenant: string) {
  const s = await req("GET", `/api/public/procedimentos?tenant=${tenant}`);
  const procedimento = s.body.procedimentos[0].id as number;
  const p = await req("GET", `/api/public/profissionais?tenant=${tenant}&procedimento_id=${procedimento}`);
  return { procedimento, profissional: p.body.profissionais[0].id as number };
}

function googleFalso(t: { after: (fn: () => void) => void }, CLIENT: string, atual: { sub: string; email: string }) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    aud: CLIENT, iss: "accounts.google.com", email_verified: "true",
    exp: String(Math.floor(Date.now() / 1000) + 600), email: atual.email, sub: atual.sub, name: "Pessoa",
  }), { status: 200 })) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
}

test("google (§1): id plantado na conta da vítima não entra com o Google de outro e-mail", async (t) => {
  const CLIENT = "cliente.apps.googleusercontent.com";
  const atual = { sub: "sub-da-atacante", email: "atacante@gmail.com" };
  googleFalso(t, CLIENT, atual);
  const { req, sqlite } = setup({ GOOGLE_CLIENT_ID: CLIENT });
  const vitima = await criarClinica(req, "Clínica Plantada", "vitima-plantada@clinica.com");
  // O código antigo gravava o google_sub de um token sem assinatura.
  sqlite.prepare("UPDATE tenant_contas SET google_sub = 'sub-da-atacante' WHERE email = ?").run(vitima.email);
  const r = await req("POST", "/api/auth/google", { id_token: "token-valido-da-atacante" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  // A dona de verdade, com o mesmo e-mail (maiúsculas não importam), entra.
  atual.sub = "sub-da-atacante"; atual.email = "Vitima-Plantada@Clinica.com";
  const dona = await req("POST", "/api/auth/google", { id_token: "token-valido-da-dona" });
  assert.equal(dona.status, 200, JSON.stringify(dona.body));
  assert.equal(dona.body.tenant, vitima.tenant);
});

test("PIN (N1): PIN novo de 6 a 8 dígitos, só com a senha da dona; equipe não cria nem troca; quem sai perde o PIN", async () => {
  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const loja = await criarClinica(req, "Clínica PIN");
  // Só o token não basta, e 4 dígitos não servem mais para PIN novo.
  assert.equal((await req("POST", "/api/owner/setup", { pin: "864213" }, loja.auth)).status, 403);
  assert.equal((await req("POST", "/api/owner/pin", { pin_novo: "8642", senha: "senha123" }, loja.auth)).status, 400);
  assert.equal((await req("POST", "/api/owner/pin", { pin_novo: "864213", senha: "errada" }, loja.auth)).status, 403);
  const criou = await req("POST", "/api/owner/pin", { pin_novo: "864213", senha: "senha123" }, loja.auth);
  assert.equal(criou.status, 200, JSON.stringify(criou.body));
  const dona = { authorization: `Bearer ${criou.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("POST", "/api/owner/login", { pin: "864213" }, { "x-facin-tenant": loja.tenant })).status, 200);

  // Equipe: entra, mas não troca o PIN (não sabe a senha da dona) nem remove a dona.
  await req("PUT", `/api/suporte/plano/${loja.tenant}`, { plano: "pago", ativado_por: "suporte", usuarios_extra: 1 }, { authorization: `Bearer ${SUPORTE}` });
  const semSenha = await req("POST", "/api/owner/equipe", { nome: "Recepção", email: "recep-r3@x.com", senha: "senha456" }, dona);
  assert.equal(semSenha.status, 403, "token sem a senha da dona criou acesso de equipe");
  const add = await req("POST", "/api/owner/equipe", { nome: "Recepção", email: "recep-r3@x.com", senha: "senha456", senha_dona: "senha123" }, dona);
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const login = await req("POST", "/api/auth/login", { email: "recep-r3@x.com", senha: "senha456" });
  const recep = { authorization: `Bearer ${login.body.token}`, "x-facin-tenant": loja.tenant };
  assert.equal((await req("POST", "/api/owner/pin", { pin_novo: "111222", senha: "senha456" }, recep)).status, 403);
  assert.equal((await req("POST", "/api/owner/pin", { pin_novo: "111222", pin_atual: "864213" }, recep)).status, 403);
  const contaDona = sqlite.prepare("SELECT id FROM tenant_contas WHERE email = ?").get(loja.email) as { id: number };
  assert.equal((await req("DELETE", `/api/owner/equipe/${contaDona.id}`, undefined, recep)).status, 403);

  // Removida a recepção, o PIN que ela conhecia para de valer.
  const del = await req("DELETE", `/api/owner/equipe/${add.body.id}`, undefined, dona);
  assert.equal(del.status, 200);
  assert.equal((await req("POST", "/api/owner/login", { pin: "864213" }, { "x-facin-tenant": loja.tenant })).status, 401);
  const novoToken = { authorization: `Bearer ${del.body.token}`, "x-facin-tenant": loja.tenant };
  // A dona troca o PIN com a senha; o token anterior cai.
  const troca = await req("POST", "/api/owner/pin", { pin_novo: "97531864", senha: "senha123" }, novoToken);
  assert.equal(troca.status, 200);
  assert.equal((await req("GET", "/api/owner/clientes", undefined, novoToken)).status, 401);
  assert.equal((await req("POST", "/api/owner/login", { pin: "97531864" }, { "x-facin-tenant": loja.tenant })).status, 200);
});

test("PIN antigo de 4 dígitos continua entrando; o piloto `default` só pega PIN com o segredo do suporte", async () => {
  const semSegredo = setup();
  // Instalação nova, sem nenhum owner_auth: sem o segredo, 404.
  assert.equal((await semSegredo.req("POST", "/api/owner/setup", { pin: "123456" })).status, 404);
  assert.equal((semSegredo.sqlite.prepare("SELECT COUNT(*) AS n FROM owner_auth").get() as { n: number }).n, 0);

  const { req, sqlite } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" })).status, 404);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-suporte": "errado" })).status, 404);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "1234" }, { "x-facin-suporte": SUPORTE })).status, 400);
  assert.equal((await req("POST", "/api/owner/setup", { pin: "123456" }, { "x-facin-suporte": SUPORTE })).status, 200);
  assert.equal((await req("POST", "/api/owner/login", { pin: "123456" })).status, 200);
  // Um PIN antigo de 4 dígitos (criado antes) continua valendo no login.
  const loja = await criarClinica(req, "Clínica PIN Antigo");
  const { hashPin } = await import("./core/cripto.ts");
  sqlite.prepare("UPDATE owner_auth SET pin_hash = ? WHERE tenant_id = ?").run(await hashPin("4321"), loja.tenant);
  assert.equal((await req("POST", "/api/owner/login", { pin: "4321" }, { "x-facin-tenant": loja.tenant })).status, 200);
  // O suporte define o PIN de uma clínica (6 a 8 dígitos) e derruba tokens antigos.
  assert.equal((await req("PUT", `/api/suporte/acesso/${loja.tenant}`, { pin: "1234" }, { authorization: `Bearer ${SUPORTE}` })).status, 400);
  const sup = await req("PUT", `/api/suporte/acesso/${loja.tenant}`, { pin: "246813" }, { authorization: `Bearer ${SUPORTE}` });
  assert.equal(sup.status, 200, JSON.stringify(sup.body));
  assert.equal((await req("GET", "/api/owner/clientes", undefined, loja.auth)).status, 401);
  assert.equal((await req("POST", "/api/owner/login", { pin: "246813" }, { "x-facin-tenant": loja.tenant })).status, 200);
  assert.equal((await req("PUT", "/api/suporte/acesso/nao-existe", { pin: "246813" }, { authorization: `Bearer ${SUPORTE}` })).status, 404);
});

test("limite público (§4): erro de formulário não conta; 30 por hora por IP e clínica; consulta por clínica", async () => {
  const { req } = setup();
  const loja = await criarClinica(req, "Clínica Limite R3");
  const outra = await criarClinica(req, "Outra Clínica R3");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const ip = { "cf-connecting-ip": "203.0.113.50" };
  // 40 pedidos com erro (telefone faltando): nenhum conta.
  for (let i = 0; i < 40; i++) {
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: "Erro", telefone: "123", procedimento_id: procedimento, profissional_id: profissional,
      data: proximoDiaUtil(2), hora: "08:00", termo_aceito: true,
    }, ip);
    assert.equal(r.status, 400);
  }
  const status: number[] = [];
  for (let i = 0; i < 31; i++) {
    const dia = diaUtil(1 + Math.floor(i / 9));
    const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
      nome: `Cliente ${i}`, telefone: `(81) 9${String(71000000 + i)}`, procedimento_id: procedimento, profissional_id: profissional,
      data: dia, hora: `${String(8 + (i % 9)).padStart(2, "0")}:00`, termo_aceito: true,
    }, ip);
    status.push(r.status);
  }
  assert.deepEqual(status.slice(0, 30), Array(30).fill(201), JSON.stringify(status));
  assert.equal(status[30], 429);

  // Consulta: 20 em 15 min por IP e clínica; outra clínica segue respondendo.
  const consultas: number[] = [];
  for (let i = 0; i < 21; i++) {
    consultas.push((await req("GET", `/api/public/agendamentos/AGD-${900 + i}-ABCDEF?telefone=81911112222&tenant=${loja.tenant}`, undefined, ip)).status);
  }
  assert.deepEqual(consultas.slice(0, 20), Array(20).fill(404));
  assert.equal(consultas[20], 429);
  const naOutra = await req("GET", `/api/public/agendamentos/AGD-1-ABCDEF?telefone=81911112222&tenant=${outra.tenant}`, undefined, ip);
  assert.equal(naOutra.status, 404);
});

test("código (§5): novo código com sufixo aleatório; o vizinho não é achado por tentativa; código antigo pede falar com a clínica", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Código");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const dia = proximoDiaUtil(2);
  const vitima = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Vítima", telefone: "(81) 98888-0001", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "08:00", termo_aceito: true,
  }, { "cf-connecting-ip": "203.0.113.60" });
  const meu = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Atacante", telefone: "(81) 98888-0002", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "10:00", termo_aceito: true,
  }, { "cf-connecting-ip": "203.0.113.61" });
  assert.match(vitima.body.identifier, CODIGO_NOVO);
  assert.match(meu.body.identifier, CODIGO_NOVO);
  const [, n] = String(meu.body.identifier).split("-");
  // A atacante sabe o telefone da vítima e o próprio código: tenta os vizinhos.
  let achou = 0;
  for (let k = Number(n) - 3; k <= Number(n) + 3; k++) {
    for (const sufixo of [String(meu.body.identifier).split("-")[2], "AAAAAA", "222222"]) {
      const r = await req("POST", `/api/public/agendamentos/AGD-${k}-${sufixo}/cancelar?tenant=${loja.tenant}`, { telefone: "(81) 98888-0001" }, { "cf-connecting-ip": `203.0.113.${100 + k}` });
      if (r.status === 200) achou++;
    }
    const velho = await req("POST", `/api/public/agendamentos/AGD-${k}/cancelar?tenant=${loja.tenant}`, { telefone: "(81) 98888-0001" }, { "cf-connecting-ip": `203.0.113.${150 + k}` });
    if (velho.status === 200) achou++;
  }
  assert.equal(achou, 0);
  const st = sqlite.prepare("SELECT status FROM agendamentos WHERE identifier = ?").get(vitima.body.identifier) as { status: string };
  assert.equal(st.status, "agendado");
  // A própria cliente, com o código dela, consulta.
  const dela = await req("GET", `/api/public/agendamentos/${vitima.body.identifier}?telefone=81988880001&tenant=${loja.tenant}`);
  assert.equal(dela.status, 200);
  // Código antigo (AGD-N) gravado antes: a rota aberta recusa e manda falar com a clínica.
  sqlite.prepare("UPDATE agendamentos SET identifier = 'AGD-7' WHERE identifier = ?").run(vitima.body.identifier);
  const antigo = await req("GET", `/api/public/agendamentos/AGD-7?telefone=81988880001&tenant=${loja.tenant}`);
  assert.equal(antigo.status, 400);
  assert.match(String(antigo.body.error), /fale com a clínica/i);
  const cancelarAntigo = await req("POST", `/api/public/agendamentos/AGD-7/cancelar?tenant=${loja.tenant}`, { telefone: "81988880001" });
  assert.equal(cancelarAntigo.status, 400);
  // A dona continua vendo e gerindo pelo painel.
  const painel = await req("GET", `/api/owner/agendamentos?data=${dia}`, undefined, loja.auth);
  assert.ok(painel.body.agendamentos.some((a: any) => a.identifier === "AGD-7"));
});

test("consentimento (N3): a agenda pública nunca grava o consentimento de saúde na ficha; a dona confirma na clínica", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Consentimento");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const r = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Terceira", telefone: "(81) 97777-0001", procedimento_id: procedimento, profissional_id: profissional, data: proximoDiaUtil(2), hora: "08:00", termo_aceito: true,
  });
  assert.equal(r.status, 201);
  const cli = sqlite.prepare("SELECT id, consentimento_em FROM clientes WHERE phone = '81977770001'").get() as { id: number; consentimento_em: string };
  assert.equal(cli.consentimento_em, "");
  const ag = sqlite.prepare("SELECT termo_aceito FROM agendamentos WHERE identifier = ?").get(r.body.identifier) as { termo_aceito: number };
  assert.equal(ag.termo_aceito, 1, "o termo do agendamento continua registrado");
  const anamnese = await req("PUT", `/api/owner/clientes/${cli.id}/anamnese`, { anamnese_alergias: "látex" }, loja.auth);
  assert.equal(anamnese.status, 409);
  assert.equal(anamnese.body.codigo, "sem_consentimento");
});

test("corrida: três agendamentos no mesmo horário em paralelo, só um entra; remarcar em paralelo para o mesmo horário também", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Corrida");
  const { procedimento, profissional } = await primeiros(req, loja.tenant);
  const dia = proximoDiaUtil(2);
  const rs = await Promise.all([0, 1, 2].map((i) => req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: `Cliente ${i}`, telefone: `(81) 9666${i}-0000`, procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "09:00", termo_aceito: true,
  }, { "cf-connecting-ip": `203.0.113.${70 + i}` })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1, JSON.stringify(rs.map((r) => r.status)));
  const n = sqlite.prepare("SELECT COUNT(*) AS n FROM agendamentos WHERE tenant_id = ? AND scheduled_date = ? AND start_time = '09:00' AND status <> 'cancelado'").get(loja.tenant, dia) as { n: number };
  assert.equal(n.n, 1);

  // Duas clientes remarcam ao mesmo tempo para o mesmo horário livre.
  const a = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Ana", telefone: "(81) 96661-1111", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "13:00", termo_aceito: true,
  });
  const b = await req("POST", `/api/public/agendamentos?tenant=${loja.tenant}`, {
    nome: "Bia", telefone: "(81) 96662-2222", procedimento_id: procedimento, profissional_id: profissional, data: dia, hora: "15:00", termo_aceito: true,
  });
  const rm = await Promise.all([
    req("POST", `/api/public/agendamentos/${a.body.identifier}/remarcar?tenant=${loja.tenant}`, { telefone: "81966611111", data: dia, hora: "11:00" }),
    req("POST", `/api/public/agendamentos/${b.body.identifier}/remarcar?tenant=${loja.tenant}`, { telefone: "81966622222", data: dia, hora: "11:00" }),
  ]);
  assert.equal(rm.filter((r) => r.status === 200).length, 1, JSON.stringify(rm.map((r) => [r.status, r.body])));
  const onze = sqlite.prepare("SELECT COUNT(*) AS n FROM agendamentos WHERE tenant_id = ? AND scheduled_date = ? AND start_time = '11:00'").get(loja.tenant, dia) as { n: number };
  assert.equal(onze.n, 1);
});

test("corrida: duas trocas de endereço da mesma clínica em paralelo, só uma vale; o `default` não troca", async () => {
  const { req, sqlite } = setup();
  const loja = await criarClinica(req, "Clínica Dupla");
  const rs = await Promise.all([
    req("POST", "/api/auth/slug", { slug: "dupla-um" }, loja.auth),
    req("POST", "/api/auth/slug", { slug: "dupla-dois" }, loja.auth),
  ]);
  assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => [r.status, r.body])));
  const tenants = sqlite.prepare("SELECT tenant_id FROM tenants WHERE tenant_id IN ('dupla-um', 'dupla-dois', ?)").all(loja.tenant) as Array<{ tenant_id: string }>;
  assert.equal(tenants.length, 1);
  const destino = tenants[0].tenant_id;
  for (const t of ["tenant_contas", "owner_auth", "configuracoes", "procedimentos"]) {
    const fora = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id IN ('dupla-um', 'dupla-dois', ?) AND tenant_id <> ?`).get(loja.tenant, destino) as { n: number };
    assert.equal(fora.n, 0, `${t} ficou dividida`);
  }

  // `default` com linha em tenants (depois da migração) também não troca.
  sqlite.prepare("INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES ('default', '', '')").run();
  const { signOwnerToken, generateJwtSecret } = await import("./core/cripto.ts");
  const segredo = generateJwtSecret();
  sqlite.prepare("INSERT OR REPLACE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES ('default', '', ?)").run(segredo);
  const token = await signOwnerToken(segredo, "default", 600);
  const r = await req("POST", "/api/auth/slug", { slug: "piloto-novo" }, { authorization: `Bearer ${token}`, "x-facin-tenant": "default" });
  assert.equal(r.status, 403);
});
