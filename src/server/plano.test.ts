/**
 * PLG: plano por clínica, contador mensal de atendimentos concluídos,
 * soft-paywall com carência de 72h, recursos do plano pago e marca facin.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { comoDono, agendamentoNoBanco } from "./test-helpers.ts";
import { makeTestDb, ativarPlanoPagoTeste } from "./test-db.ts";
import { bindDatabase, type Database } from "./db.ts";
import { estadoDoPlano, mesReferencia, registrarConclusao } from "./lib/plano.ts";
import { PLANO_CONFIG } from "./lib/plano-config.ts";

const TETO = PLANO_CONFIG.gratis.tetoAtendimentosMes;
const SUPORTE = "token-do-suporte-com-mais-de-24-caracteres";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWeekday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return isoOf(d);
}

function setup(envExtra: Record<string, unknown> = {}) {
  const { db, sqlite } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never, ...envExtra };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(path, { ...init, headers: { "content-type": "application/json", ...(await comoDono(sqlite, path, headers ?? {})) } }, env);
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { db, req };
}

const BOOKING = (over: Record<string, unknown> = {}) => JSON.stringify({
  nome: "Cliente Plano", telefone: "(81) 98888-7777",
  procedimento_id: 1, profissional_id: 1, data: nextWeekday(), hora: "08:00",
  termo_aceito: true, ...over,
});

const PAINEL_BOOKING = (over: Record<string, unknown> = {}) => JSON.stringify({
  nome: "Cliente Painel", telefone: "(81) 97777-6666",
  procedimento_id: 1, profissional_id: 1, data: nextWeekday(), hora: "10:00", ...over,
});

/** Grava N atendimentos já concluídos e conta cada um no uso do mês. */
async function concluirVarios(db: Database, tenant: string, n: number, now: Date = new Date()): Promise<number[]> {
  bindDatabase(db);
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const res = await db.run(
      `INSERT INTO agendamentos (tenant_id, identifier, cliente_id, procedimento_id, profissional_id,
         scheduled_date, start_time, end_time, status, total, forma_pagamento)
       VALUES (?, ?, 1, 1, 1, ?, '09:00', '10:00', 'concluido', 120, 'pix')`,
      [tenant, `T-${tenant}-${now.getTime()}-${i}`, isoOf(now)],
    );
    const id = Number(res.lastInsertRowid);
    await registrarConclusao(tenant, id, now);
    ids.push(id);
  }
  return ids;
}

async function encerrarCarencia(db: Database, tenant: string): Promise<void> {
  const velho = new Date(Date.now() - (PLANO_CONFIG.carenciaHoras + 1) * 3600_000).toISOString();
  await db.run("UPDATE uso_mensal SET teto_atingido_em = ? WHERE tenant_id = ?", [velho, tenant]);
}

async function cadastrar(req: ReturnType<typeof setup>["req"], email: string, nome: string) {
  const cad = await req("/api/auth/cadastro", {
    method: "POST", body: JSON.stringify({ email, senha: "senha123", nome_clinica: nome }),
  });
  assert.equal(cad.res.status, 201);
  const { token, tenant } = cad.body as { token: string; tenant: string };
  return { tenant, h: { authorization: `Bearer ${token}`, "x-facin-tenant": tenant } };
}

test("PLG: contador sobe só na conclusão e uma única vez por atendimento", async () => {
  const { req, db } = setup();
  const criado = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(criado.res.status, 201);
  const id = (await agendamentoNoBanco(db, criado.body.identifier)).id as number;
  assert.equal((await req("/api/owner/plano")).body.uso, 0, "criar não conta");

  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal((await req("/api/owner/plano")).body.uso, 0, "confirmar não conta");

  const feito = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(feito.res.status, 200);
  assert.equal((await req("/api/owner/plano")).body.uso, 1);

  const repetido = await req(`/api/owner/agendamentos/${id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }),
  });
  assert.equal(repetido.res.status, 400);
  assert.equal((await registrarConclusao("default", id)).contou, false, "registrar de novo não conta");
  assert.equal((await req("/api/owner/plano")).body.uso, 1);

  const outro = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ hora: "11:00" }) });
  await req(`/api/owner/agendamentos/${(await agendamentoNoBanco(db, outro.body.identifier)).id}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "cancelado" }),
  });
  assert.equal((await req("/api/owner/plano")).body.uso, 1, "cancelar não conta");
});

test("PLG: atendimento não concluído nunca conta, mesmo chamando o contador", async () => {
  const { req, db } = setup();
  const criado = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal((await registrarConclusao("default", (await agendamentoNoBanco(db, criado.body.identifier)).id)).contou, false);
  assert.equal((await req("/api/owner/plano")).body.uso, 0);
});

test("PLG: virada do mês em Brasília zera a contagem", async () => {
  const { db, req } = setup();
  await req("/api/health");
  // 31/jan 23:30 em Brasília = 01/fev 02:30 UTC: ainda conta em janeiro.
  const fimDeJaneiro = new Date("2027-02-01T02:30:00Z");
  assert.equal(mesReferencia(fimDeJaneiro), "2027-01");
  await concluirVarios(db, "default", 3, fimDeJaneiro);
  const janeiro = await estadoDoPlano("default", fimDeJaneiro);
  assert.equal(janeiro.mes, "2027-01");
  assert.equal(janeiro.uso, 3);
  assert.equal(janeiro.proxima_virada, "2027-02-01T03:00:00.000Z");

  const fevereiro = await estadoDoPlano("default", new Date("2027-02-01T03:00:00Z"));
  assert.equal(fevereiro.mes, "2027-02");
  assert.equal(fevereiro.uso, 0);
  assert.equal(fevereiro.situacao, "livre");
  assert.equal(fevereiro.pode_criar_atendimento, true);
});

test("PLG: bater o teto abre a carência de 72h sem bloquear nada", async () => {
  const { db, req } = setup();
  await req("/api/health");
  await concluirVarios(db, "default", TETO - 1);
  const perto = await req("/api/owner/plano");
  assert.equal(perto.body.situacao, "perto");
  assert.equal(perto.body.carencia, null);

  await concluirVarios(db, "default", 1);
  const estado = await req("/api/owner/plano");
  assert.equal(estado.body.uso, TETO);
  assert.equal(estado.body.teto, TETO);
  assert.equal(estado.body.situacao, "carencia");
  assert.equal(estado.body.pode_criar_atendimento, true);
  const { inicio, fim } = estado.body.carencia;
  assert.equal(Date.parse(fim) - Date.parse(inicio), 72 * 3600_000);

  const publico = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(publico.res.status, 201, "agenda pública segue aberta na carência");
  const painel = await req("/api/owner/agendamentos", { method: "POST", body: PAINEL_BOOKING() });
  assert.equal(painel.res.status, 201, "painel segue criando na carência");
});

test("PLG: fim da carência bloqueia só novo agendamento; o resto segue", async () => {
  const { db, req } = setup();
  const antes = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const idAntes = (await agendamentoNoBanco(db, antes.body.identifier)).id as number;
  const clienteId = (await agendamentoNoBanco(db, antes.body.identifier)).cliente_id as number;
  await concluirVarios(db, "default", TETO);
  await encerrarCarencia(db, "default");

  const estado = await req("/api/owner/plano");
  assert.equal(estado.body.situacao, "bloqueado");
  assert.equal(estado.body.pode_criar_atendimento, false);

  const publico = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ hora: "13:00" }) });
  assert.equal(publico.res.status, 402);
  assert.equal(publico.body.codigo, "limite_plano");
  assert.match(publico.body.error, /WhatsApp/);
  assert.doesNotMatch(publico.body.error, /plano/i, "a cliente final não vê assunto de plano");
  const painel = await req("/api/owner/agendamentos", { method: "POST", body: PAINEL_BOOKING() });
  assert.equal(painel.res.status, 402);
  assert.match(painel.body.error, /carência/);

  const remarcado = await req(`/api/public/agendamentos/${antes.body.identifier}/remarcar`, {
    method: "POST", body: JSON.stringify({ telefone: "(81) 98888-7777", data: nextWeekday(), hora: "15:00" }),
  });
  assert.equal(remarcado.res.status, 200, "agenda já marcada pode ser remarcada");
  await req(`/api/owner/agendamentos/${idAntes}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  const concluido = await req(`/api/owner/agendamentos/${idAntes}/status`, {
    method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "dinheiro" }),
  });
  assert.equal(concluido.res.status, 200, "atendimento em andamento conclui");
  assert.equal((await req("/api/owner/plano")).body.uso, TETO + 1);

  assert.equal((await req("/api/owner/caixa")).res.status, 200, "caixa nunca trava");
  assert.equal((await req("/api/owner/agendamentos")).res.status, 200, "leitura nunca trava");
  assert.equal((await req("/api/owner/resumo")).res.status, 200);
  const anamnese = await req(`/api/owner/clientes/${clienteId}/anamnese`, {
    method: "PUT", body: JSON.stringify({ anamnese_alergias: "Dipirona", consentimento_cliente: true }),
  });
  assert.equal(anamnese.res.status, 200, "anamnese sempre liberada");
  assert.equal((await req(`/api/owner/clientes/${clienteId}/ficha`)).body.cliente.anamnese_alergias, "Dipirona");
});

test("PLG: plano pago nunca bloqueia, nem com uso muito acima do teto", async () => {
  const { db, req } = setup();
  await req("/api/health");
  await ativarPlanoPagoTeste(db, "default");
  await concluirVarios(db, "default", TETO * 2);
  await encerrarCarencia(db, "default");
  const estado = await req("/api/owner/plano");
  assert.equal(estado.body.plano, "pago");
  assert.equal(estado.body.situacao, "ilimitado");
  assert.equal(estado.body.teto, null);
  assert.equal(estado.body.uso, TETO * 2);
  assert.equal(estado.body.pode_criar_atendimento, true);
  assert.equal((await req("/api/public/agendamentos", { method: "POST", body: BOOKING() })).res.status, 201);
  assert.equal((await req("/api/owner/agendamentos", { method: "POST", body: PAINEL_BOOKING() })).res.status, 201);
});

test("PLG: a clínica A não enxerga nem mexe no uso da clínica B", async () => {
  const { db, req } = setup();
  const b = await cadastrar(req, "b@clinica.com", "Clínica B");
  await concluirVarios(db, "default", TETO);
  await encerrarCarencia(db, "default");

  const idsB = await concluirVarios(db, b.tenant, 2);
  assert.equal((await registrarConclusao("default", idsB[0])).contou, false, "A não conta atendimento de B");

  const planoA = await req("/api/owner/plano");
  const planoB = await req("/api/owner/plano", undefined, b.h);
  assert.equal(planoA.body.uso, TETO);
  assert.equal(planoA.body.situacao, "bloqueado");
  assert.equal(planoB.body.uso, 2);
  assert.equal(planoB.body.situacao, "livre");

  const procs = await req(`/api/public/procedimentos?tenant=${b.tenant}`);
  const procId = procs.body.procedimentos[0].id as number;
  const criadoB = await req(`/api/public/agendamentos?tenant=${b.tenant}`, {
    method: "POST", body: BOOKING({ procedimento_id: procId, profissional_id: 0, hora: "09:00" }),
  });
  assert.equal(criadoB.res.status, 201, "bloqueio de A não alcança B");
  assert.equal((await req("/api/public/agendamentos", { method: "POST", body: BOOKING() })).res.status, 402);

  await ativarPlanoPagoTeste(db, b.tenant);
  assert.equal((await req("/api/owner/plano")).body.plano, "gratis", "pago de B não vira pago em A");
});

test("PLG: marca facin aparece no grátis e some no pago", async () => {
  const { db, req } = setup();
  const gratis = await req("/api/public/loja");
  assert.equal(gratis.body.marca_facin, true);
  assert.equal((await req("/api/owner/plano")).body.marca_facin, true);
  await ativarPlanoPagoTeste(db, "default");
  const pago = await req("/api/public/loja");
  assert.equal(pago.body.marca_facin, false);
  assert.equal((await req("/api/owner/plano")).body.marca_facin, false);
});

test("PLG: relatórios, caixa por período e venda de produtos são do plano pago", async () => {
  const { db, req } = setup();
  assert.equal((await req("/api/owner/produtos")).res.status, 200, "lista de produtos segue visível");
  const novo = await req("/api/owner/produtos", { method: "POST", body: JSON.stringify({ name: "Protetor" }) });
  assert.equal(novo.res.status, 402);
  assert.equal(novo.body.codigo, "recurso_plano_pago");
  assert.equal((await req("/api/owner/produtos/1", { method: "PUT", body: JSON.stringify({ stock: 1 }) })).res.status, 402);
  const rel = await req("/api/owner/relatorios");
  assert.equal(rel.res.status, 402);
  assert.equal(rel.body.recurso, "relatorios");
  assert.equal((await req("/api/owner/caixa/periodo")).res.status, 402);
  assert.equal((await req("/api/owner/caixa")).res.status, 200, "caixa do dia é grátis");

  await ativarPlanoPagoTeste(db, "default");
  await concluirVarios(db, "default", 3);
  const hoje = isoOf(new Date());
  const relPago = await req(`/api/owner/relatorios?de=${hoje}&ate=${hoje}`);
  assert.equal(relPago.res.status, 200);
  assert.equal(relPago.body.totais.atendimentos, 3);
  assert.equal(relPago.body.totais.receita_atendimentos, 360);
  assert.equal(relPago.body.totais.ticket_medio, 120);
  assert.equal(relPago.body.por_procedimento[0].receita_por_hora, 120);
  const caixa = await req(`/api/owner/caixa/periodo?de=${hoje}&ate=${hoje}`);
  assert.equal(caixa.res.status, 200);
  assert.equal(caixa.body.total, 360);
  assert.equal(caixa.body.comissao_por_profissional[0].itens.length, 3);
  assert.equal((await req("/api/owner/relatorios?de=2026-05-10&ate=2026-05-01")).res.status, 400);
});

test("PLG: grátis tem 1 acesso ao painel; pago abre acessos extras contratados", async () => {
  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const a = await cadastrar(req, "dona@clinica.com", "Clínica Acessos");
  const equipe = await req("/api/owner/equipe", undefined, a.h);
  assert.equal(equipe.body.usados, 1);
  assert.equal(equipe.body.limite, 1);
  // Só a dona cria acesso: com a senha dela (um token sozinho não basta).
  const nova = JSON.stringify({ nome: "Esteticista", email: "esteticista@clinica.com", senha: "senha123", senha_dona: "senha123" });
  const bloqueado = await req("/api/owner/equipe", { method: "POST", body: nova }, a.h);
  assert.equal(bloqueado.res.status, 402);
  assert.equal(bloqueado.body.recurso, "equipe");

  await req(`/api/suporte/plano/${a.tenant}`, {
    method: "PUT", body: JSON.stringify({ plano: "pago", ativado_por: "suporte", usuarios_extra: 1 }),
  }, { authorization: `Bearer ${SUPORTE}` });
  const ok = await req("/api/owner/equipe", { method: "POST", body: nova }, a.h);
  assert.equal(ok.res.status, 201);
  const login = await req("/api/auth/login", {
    method: "POST", body: JSON.stringify({ email: "esteticista@clinica.com", senha: "senha123" }),
  });
  assert.equal(login.body.tenant, a.tenant, "acesso da equipe entra na mesma clínica");
  const cheio = await req("/api/owner/equipe", {
    method: "POST", body: JSON.stringify({ nome: "Terceira", email: "t@clinica.com", senha: "senha123" }),
  }, a.h);
  assert.equal(cheio.res.status, 402);
  assert.equal(cheio.body.codigo, "limite_acessos");
});

test("PLG: ativação manual pelo suporte fica registrada e só o suporte ativa", async () => {
  const semSegredo = setup();
  assert.equal((await semSegredo.req("/api/suporte/plano/default")).res.status, 404);

  const { req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  const a = await cadastrar(req, "dona2@clinica.com", "Clínica Suporte");
  const pelaDona = await req(`/api/suporte/plano/${a.tenant}`, {
    method: "PUT", body: JSON.stringify({ plano: "pago", ativado_por: "dona" }),
  }, a.h);
  assert.equal(pelaDona.res.status, 401, "o login da clínica não ativa plano");
  const sup = { authorization: `Bearer ${SUPORTE}` };
  assert.equal((await req("/api/suporte/plano/nao-existe", undefined, sup)).res.status, 404);
  const invalido = await req(`/api/suporte/plano/${a.tenant}`, { method: "PUT", body: JSON.stringify({ plano: "ouro", ativado_por: "x" }) }, sup);
  assert.equal(invalido.res.status, 400);

  const ativado = await req(`/api/suporte/plano/${a.tenant}`, {
    method: "PUT", body: JSON.stringify({ plano: "pago", ativado_por: "Tales", observacao: "piloto" }),
  }, sup);
  assert.equal(ativado.res.status, 200);
  assert.equal(ativado.body.registro.plano, "pago");
  assert.equal(ativado.body.registro.origem, "manual");
  assert.equal(ativado.body.registro.ativado_por, "Tales");
  assert.ok(ativado.body.registro.ativado_em);
  const visto = await req("/api/owner/plano", undefined, a.h);
  assert.equal(visto.body.plano, "pago");
  assert.equal(visto.body.ativacao.origem, "manual");
  assert.equal((await req("/api/owner/plano")).body.plano, "gratis", "outra clínica segue no grátis");
});

test("PLG: voltar ao grátis com uso acima do teto abre carência nova, não bloqueio imediato", async () => {
  const { db, req } = setup({ FACIN_SUPORTE_TOKEN: SUPORTE });
  await req("/api/health");
  await concluirVarios(db, "default", TETO + 5);
  await encerrarCarencia(db, "default");
  assert.equal((await req("/api/owner/plano")).body.situacao, "bloqueado");
  const sup = { authorization: `Bearer ${SUPORTE}` };
  await req("/api/suporte/plano/default", { method: "PUT", body: JSON.stringify({ plano: "pago", ativado_por: "suporte" }) }, sup);
  assert.equal((await req("/api/owner/plano")).body.situacao, "ilimitado");
  await req("/api/suporte/plano/default", { method: "PUT", body: JSON.stringify({ plano: "gratis", ativado_por: "suporte" }) }, sup);
  const estado = await req("/api/owner/plano");
  assert.equal(estado.body.situacao, "carencia");
  assert.equal(estado.body.pode_criar_atendimento, true);
});
