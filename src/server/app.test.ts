import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { comoDono, agendamentoNoBanco } from "./test-helpers.ts";
import { makeTestDb, ativarPlanoPagoTeste } from "./test-db.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Próximo dia útil (seg–sáb) a partir de amanhã. */
function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
  return isoOf(d);
}

/** Próximo dia de semana (seg–sex), quando a clínica abre às 07:00. */
function nextWeekday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return isoOf(d);
}

/** Próximo domingo. */
function nextSunday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() !== 0);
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
  return { app, env, req, db };
}

const BOOKING = (over: Record<string, unknown> = {}) => JSON.stringify({
  nome: "Teste Cliente", telefone: "(81) 99999-8888",
  procedimento_id: 1, profissional_id: 1, data: nextWorkday(), hora: "08:00",
  termo_aceito: true, ...over,
});

test("API: seed do piloto carrega procedimentos, profissionais, pacotes e produtos", async () => {
  const { req, db } = setup();
  const { res, body } = await req("/api/public/procedimentos");
  assert.equal(res.status, 200);
  assert.equal(body.procedimentos.length, 9);
  const limpeza = body.procedimentos.find((a: any) => a.name === "Limpeza de pele");
  assert.equal(limpeza.price, 120);
  assert.equal(limpeza.duration, 60);
  const micro = body.procedimentos.find((a: any) => a.name === "Micropigmentação");
  assert.equal(micro.price, 450);
  assert.equal(micro.duration, 120);
  const prof = await req("/api/public/profissionais");
  assert.equal(prof.body.profissionais.length, 3);
  assert.ok(prof.body.profissionais.some((p: any) => p.name === "Juliana Castro"));
  const pacotes = await req("/api/public/pacotes");
  assert.equal(pacotes.body.pacotes.length, 3);
  assert.equal(pacotes.body.pacotes[0].nome, "Pacote mensal de sobrancelha");
  assert.equal(pacotes.body.pacotes[0].sessoes_inclusas, 4);
  const produtos = await req("/api/owner/produtos");
  assert.equal(produtos.body.produtos.length, 5);
  assert.ok(produtos.body.produtos.some((p: any) => p.name === "Sérum vitamina C"));
  const loja = await req("/api/public/loja");
  assert.equal(loja.body.pix.configurado, false);
});

test("API: agendamento público cria AGD-N com termo e código", async () => {
  const { req, db } = setup();
  const { res, body } = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(res.status, 201);
  assert.match(body.identifier, /^AGD-1-[2-9A-HJ-NP-Z]{6}$/);
  assert.equal(body.booking.status, "agendado");
  assert.equal(body.total, 120);
  assert.equal(body.booking.start_time, "08:00");
  assert.equal(body.booking.end_time, "09:00");
  assert.equal(body.sinal_valor, 0);
  assert.equal(body.pix_payload, "");
  assert.equal(body.credito_origem, undefined, "a resposta pública não diz se a cliente tem pacote");
  // Consulta só com o código E o telefone; sem lista por telefone.
  const meu = await req(`/api/public/agendamentos/${body.identifier}?telefone=(81) 99999-8888`);
  assert.equal(meu.res.status, 200);
  assert.equal(meu.body.booking.identifier, body.identifier);
  const lista = await req("/api/public/meus-agendamentos?telefone=(81) 99999-8888");
  assert.equal(lista.res.status, 404);
});

test("API: agendamento rejeita telefone sem DDD, termo não aceito e domingo fechado", async () => {
  const { req, db } = setup();
  const noDdd = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ telefone: "99999-8888" }) });
  assert.equal(noDdd.res.status, 400);
  const noTermo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ termo_aceito: false }) });
  assert.equal(noTermo.res.status, 400);
  const domingo = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: nextSunday() }) });
  assert.equal(domingo.res.status, 400);
  assert.ok(String(domingo.body.error).includes("não abre"));
  const noProc = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ procedimento_id: 99 }) });
  assert.equal(noProc.res.status, 400);
});

test("API: disponibilidade lista horários pela duração; domingo vem vazio", async () => {
  const { req, db } = setup();
  const date = nextWeekday();
  const { res, body } = await req(`/api/public/disponibilidade?procedimento_id=1&profissional_id=1&data=${date}`);
  assert.equal(res.status, 200);
  assert.ok(body.horarios.some((h: any) => h.hora === "08:00"));
  assert.ok(body.horarios.some((h: any) => h.hora === "07:00"));
  // Limpeza 60 min não cabe às 20:30 com fechamento às 21:00
  assert.ok(!body.horarios.some((h: any) => h.hora === "20:30"));
  const micro = await req(`/api/public/disponibilidade?procedimento_id=4&profissional_id=2&data=${date}`);
  assert.equal(micro.res.status, 200);
  // Micropigmentação 120 min: 19:00 não cabe antes das 21:00
  assert.ok(!micro.body.horarios.some((h: any) => h.hora === "19:30"));
  assert.ok(micro.body.horarios.some((h: any) => h.hora === "08:00"));
  const sunday = await req(`/api/public/disponibilidade?procedimento_id=1&profissional_id=1&data=${nextSunday()}`);
  assert.deepEqual(sunday.body.horarios, []);
});

test("API: conflito de horário — duração invade o atendimento seguinte", async () => {
  const { req, db } = setup();
  const date = nextWorkday();
  // Juliana (1) faz limpeza 60 min às 08:00
  const first = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({ data: date, hora: "08:00", procedimento_id: 1, profissional_id: 1 }),
  });
  assert.equal(first.res.status, 201);
  // Tentativa às 08:30 invade 08:00–09:00
  const overlap = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({
      nome: "Outra", telefone: "(81) 98888-7777", data: date, hora: "08:30",
      procedimento_id: 1, profissional_id: 1,
    }),
  });
  assert.equal(overlap.res.status, 400);
  assert.ok(String(overlap.body.error).includes("ocupado"));
  // 09:00 está livre
  const ok = await req("/api/public/agendamentos", {
    method: "POST",
    body: BOOKING({
      nome: "Outra", telefone: "(81) 98888-7777", data: date, hora: "09:00",
      procedimento_id: 1, profissional_id: 1,
    }),
  });
  assert.equal(ok.res.status, 201);
  // Disponibilidade às 08:00 some para Juliana
  const disp = await req(`/api/public/disponibilidade?procedimento_id=1&profissional_id=1&data=${date}`);
  assert.ok(!disp.body.horarios.some((h: any) => h.hora === "08:00"));
  assert.ok(!disp.body.horarios.some((h: any) => h.hora === "08:30"));
});

test("API: filtro por tenant_id isola os dados", async () => {
  const { req, db } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  assert.equal(created.res.status, 201);
  const mine = await req("/api/owner/agendamentos");
  assert.equal(mine.body.agendamentos.length, 1);
  const other = await req("/api/owner/agendamentos", undefined, { "x-facin-tenant": "outra-clinica" });
  assert.equal(other.body.agendamentos.length, 0);
  const svc = await req("/api/owner/procedimentos", {
    method: "POST",
    body: JSON.stringify({ name: "Procedimento da outra", duration: 30, price: 10 }),
  }, { "x-facin-tenant": "outra-clinica" });
  assert.equal(svc.res.status, 201);
  const mineProcs = await req("/api/public/procedimentos");
  assert.ok(!mineProcs.body.procedimentos.some((a: any) => a.name === "Procedimento da outra"));
});

test("API: transições de status e conclusão com comissão travada", async () => {
  const { req, db } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const id = (await agendamentoNoBanco(db, created.body.identifier)).id as number;
  const skip = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  assert.equal(skip.res.status, 400);
  const confirm = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal(confirm.res.status, 200);
  const noPay = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido" }) });
  assert.equal(noPay.res.status, 400);
  const done = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  assert.equal(done.res.status, 200);
  assert.equal(done.body.booking.status, "concluido");
  // Juliana tem 30% de comissão sobre R$ 120 = R$ 36
  assert.equal(done.body.booking.comissao_valor, 36);
  assert.equal(done.body.booking.forma_pagamento, "pix");
  const back = await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  assert.equal(back.res.status, 400);
});

test("API: venda de produto baixa o estoque, nunca negativo (plano pago)", async () => {
  const { req, db } = setup();
  await ativarPlanoPagoTeste(db, "default");
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const id = (await agendamentoNoBanco(db, created.body.identifier)).id as number;
  const tooMuch = await req(`/api/owner/agendamentos/${id}/produtos`, {
    method: "POST",
    body: JSON.stringify({ produto_id: 1, quantidade: 13, forma_pagamento: "pix" }),
  });
  assert.equal(tooMuch.res.status, 409);
  const ok = await req(`/api/owner/agendamentos/${id}/produtos`, {
    method: "POST",
    body: JSON.stringify({ produto_id: 1, quantidade: 2, forma_pagamento: "pix" }),
  });
  assert.equal(ok.res.status, 201);
  const produtos = await req("/api/owner/produtos");
  assert.equal(produtos.body.produtos.find((p: any) => p.id === 1).stock, 10);
  const detalhe = await req(`/api/owner/agendamentos/${id}`);
  assert.equal(detalhe.body.produtos.length, 1);
  assert.equal(detalhe.body.produtos[0].quantidade, 2);
});

test("API: anamnese salva e aparece na ficha e no atendimento", async () => {
  const { req, db } = setup();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING() });
  const clienteId = (await agendamentoNoBanco(db, created.body.identifier)).cliente_id as number;
  const bookingId = (await agendamentoNoBanco(db, created.body.identifier)).id as number;
  const save = await req(`/api/owner/clientes/${clienteId}/anamnese`, {
    method: "PUT",
    body: JSON.stringify({
      anamnese_alergias: "Látex",
      anamnese_acido_remedio: "Ácido glicólico 2x/semana",
      anamnese_gestacao: "Não",
      anamnese_procedimento_anterior: "Limpeza há 2 meses",
      anamnese_observacoes: "Pele sensível",
      // O termo da agenda não vale como consentimento na ficha: a dona confirma.
      consentimento_cliente: true,
    }),
  });
  assert.equal(save.res.status, 200);
  assert.equal(save.body.cliente.anamnese_alergias, "Látex");
  const ficha = await req(`/api/owner/clientes/${clienteId}/ficha`);
  assert.equal(ficha.body.cliente.anamnese_acido_remedio, "Ácido glicólico 2x/semana");
  assert.equal(ficha.body.historico.length, 1);
  const detalhe = await req(`/api/owner/agendamentos/${bookingId}`);
  assert.equal(detalhe.body.anamnese_alergias, "Látex");
  assert.equal(detalhe.body.anamnese_observacoes, "Pele sensível");
});

test("API: caixa do dia soma atendimentos concluídos por forma de pagamento", async () => {
  const { req, db } = setup();
  const date = nextWorkday();
  const created = await req("/api/public/agendamentos", { method: "POST", body: BOOKING({ data: date }) });
  const id = (await agendamentoNoBanco(db, created.body.identifier)).id as number;
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "confirmado" }) });
  const before = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(before.body.total, 0);
  await req(`/api/owner/agendamentos/${id}/status`, { method: "PATCH", body: JSON.stringify({ status: "concluido", forma_pagamento: "pix" }) });
  const after = await req(`/api/owner/caixa?data=${date}`);
  assert.equal(after.body.total, 120);
  assert.equal(after.body.por_forma.pix, 120);
  assert.equal(after.body.comissao_por_profissional[0].comissao, 36);
  assert.equal(after.body.comissao_por_profissional[0].profissional_name, "Juliana Castro");
  const resumo = await req(`/api/owner/resumo?data=${date}`);
  assert.equal(resumo.body.total, 1);
  assert.equal(resumo.body.receita, 120);
});

test("API: privacidade e health respondem", async () => {
  const { req, db } = setup();
  const { res, body } = await req("/api/health");
  assert.equal(res.status, 200);
  assert.equal(body.app, "facin-estetica");
  const priv = await req("/privacidade");
  assert.equal(priv.res.status, 200);
});

test("guarda: sem token, /api/owner/* é 401 mesmo sem PIN criado; rotas públicas seguem 200", async () => {
  const { req } = setup();
  const semToken = { authorization: "" };
  const resumo = await req("/api/owner/resumo", undefined, semToken);
  assert.equal(resumo.res.status, 401);
  const caixa = await req("/api/owner/caixa", undefined, semToken);
  assert.equal(caixa.res.status, 401);
  const ajustes = await req("/api/settings", undefined, semToken);
  assert.equal(ajustes.res.status, 401);
  const pub = await req("/api/public/procedimentos");
  assert.equal(pub.res.status, 200);
  assert.equal(pub.body.procedimentos.length, 9);
  const health = await req("/api/health");
  assert.equal(health.res.status, 200);
});

test("guarda: com o token da dona, as rotas da dona respondem 200", async () => {
  const { req, db } = setup();
  const resumo = await req("/api/owner/resumo");
  assert.equal(resumo.res.status, 200);
  const produtos = await req("/api/owner/produtos");
  assert.equal(produtos.res.status, 200);
});
