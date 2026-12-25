/**
 * Testes de fluxo — cadastro → painel, público por tenant, criação,
 * cancelamento e isolamento. Complementa a suíte existente.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb, ativarPlanoPagoTeste } from "./test-db.ts";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextWorkday(): string {
  const d = new Date();
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0);
  return isoOf(d);
}

function setup() {
  const { db } = makeTestDb();
  const app = createApp();
  const env = { DB: db as never };
  const req = async (path: string, init?: RequestInit, headers?: Record<string, string>) => {
    const res = await app.request(
      path,
      { ...init, headers: { "content-type": "application/json", ...(headers ?? {}) } },
      env,
    );
    const body = await res.json().catch(() => ({}));
    return { res, body: body as Record<string, any> };
  };
  return { req, db };
}

const auth = (token: string, tenant: string) => ({
  authorization: `Bearer ${token}`,
  "x-facin-tenant": tenant,
});

test("fluxo: cadastro → settings 200 → cria procedimento → lista com editar/desativar", async () => {
  const { req } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "fluxo@clinica.com", senha: "senha123", nome_clinica: "Clínica Fluxo" }),
  });
  assert.equal(cad.res.status, 201);
  const { token, tenant } = cad.body;
  const settings = await req("/api/settings", undefined, auth(token, tenant));
  assert.equal(settings.res.status, 200);
  assert.equal(settings.body.nome, "Clínica Fluxo");

  const criado = await req("/api/owner/procedimentos", {
    method: "POST",
    body: JSON.stringify({ name: "Peeling químico", duration: 45, price: 180, description: "Peeling suave" }),
  }, auth(token, tenant));
  assert.equal(criado.res.status, 201);
  const id = criado.body.id as number;

  const lista = await req("/api/owner/procedimentos", undefined, auth(token, tenant));
  assert.ok(lista.body.procedimentos.some((p: any) => p.id === id && p.name === "Peeling químico"));

  const edit = await req(`/api/owner/procedimentos/${id}`, {
    method: "PUT",
    body: JSON.stringify({ name: "Peeling médio", price: 200 }),
  }, auth(token, tenant));
  assert.equal(edit.res.status, 200);

  const off = await req(`/api/owner/procedimentos/${id}`, {
    method: "PUT",
    body: JSON.stringify({ ativo: 0 }),
  }, auth(token, tenant));
  assert.equal(off.res.status, 200);

  const publico = await req(`/api/public/procedimentos?tenant=${tenant}`);
  assert.ok(!publico.body.procedimentos.some((p: any) => p.id === id));
});

test("fluxo: público do tenant lista só itens dele; confirmação valida tenant", async () => {
  const { req } = setup();
  const a = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "a@fluxo.com", senha: "senha123", nome_clinica: "Clínica A Fluxo" }),
  });
  const b = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "b@fluxo.com", senha: "senha123", nome_clinica: "Clínica B Fluxo" }),
  });
  const tenantA = a.body.tenant as string;
  const tenantB = b.body.tenant as string;

  const lojaA = await req(`/api/public/loja?tenant=${tenantA}`);
  assert.equal(lojaA.body.nome, "Clínica A Fluxo");
  const lojaB = await req(`/api/public/loja?tenant=${tenantB}`);
  assert.equal(lojaB.body.nome, "Clínica B Fluxo");

  const procsA = await req(`/api/public/procedimentos?tenant=${tenantA}`);
  const procA = procsA.body.procedimentos.find((p: any) => p.name === "Limpeza de pele");
  assert.ok(procA);

  const procsB = await req(`/api/public/procedimentos?tenant=${tenantB}`);
  const idsB = new Set(procsB.body.procedimentos.map((p: any) => p.id));
  assert.ok(!idsB.has(procA.id), "id de procedimento do tenant A não aparece no B");

  // Agendar no tenant B com procedimento_id do tenant A deve falhar.
  const bad = await req(`/api/public/agendamentos?tenant=${tenantB}`, {
    method: "POST",
    body: JSON.stringify({
      nome: "Cliente", telefone: "(81) 99999-0001",
      procedimento_id: procA.id, profissional_id: 1,
      data: nextWorkday(), hora: "08:00", termo_aceito: true,
    }),
  });
  assert.equal(bad.res.status, 400);

  const profsA = await req(`/api/public/profissionais?tenant=${tenantA}&procedimento_id=${procA.id}`);
  const profA = profsA.body.profissionais[0];
  assert.ok(profA);

  const ok = await req(`/api/public/agendamentos?tenant=${tenantA}`, {
    method: "POST",
    body: JSON.stringify({
      nome: "Cliente Boa", telefone: "(81) 99999-0002",
      procedimento_id: procA.id, profissional_id: profA.id,
      data: nextWorkday(), hora: "08:00", termo_aceito: true,
    }),
  });
  assert.equal(ok.res.status, 201, JSON.stringify(ok.body));
  assert.match(ok.body.identifier, /^AGD-1-[2-9A-HJ-NP-Z]{6}$/);

  // Cancelamento público
  const cancel = await req(`/api/public/agendamentos/${ok.body.identifier}/cancelar?tenant=${tenantA}`, {
    method: "POST",
    body: JSON.stringify({ telefone: "(81) 99999-0002" }),
  });
  assert.equal(cancel.res.status, 200);

  // Painel do dono A vê o cancelado; dono B não vê.
  const listaA = await req("/api/owner/agendamentos", undefined, auth(a.body.token, tenantA));
  assert.ok(listaA.body.agendamentos.some((x: any) => x.identifier === ok.body.identifier && x.status === "cancelado"));
  const listaB = await req("/api/owner/agendamentos", undefined, auth(b.body.token, tenantB));
  assert.equal(listaB.body.agendamentos.length, 0);
});

test("fluxo: painel cria e edita profissionais, pacotes e produtos (plano pago)", async () => {
  const { req, db } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "crud@clinica.com", senha: "senha123", nome_clinica: "CRUD Clínica" }),
  });
  const { token, tenant } = cad.body;
  const h = auth(token, tenant);

  const prof = await req("/api/owner/profissionais", {
    method: "POST",
    body: JSON.stringify({ name: "Nova Prof", title: "Esteticista", comissao_percent: 25 }),
  }, h);
  assert.equal(prof.res.status, 201, JSON.stringify(prof.body));
  const profId = prof.body.id as number;
  const profEdit = await req(`/api/owner/profissionais/${profId}`, {
    method: "PUT",
    body: JSON.stringify({ name: "Nova Prof Editada", title: "Sobrancelha", comissao_percent: 28 }),
  }, h);
  assert.equal(profEdit.res.status, 200);
  const profs = await req("/api/owner/profissionais", undefined, h);
  assert.ok(profs.body.profissionais.some((p: any) => p.id === profId && p.name === "Nova Prof Editada"));

  const pacote = await req("/api/owner/pacotes", {
    method: "POST",
    body: JSON.stringify({ nome: "Pacote teste", sessoes_inclusas: 3, preco: 300, validade_dias: 45, ativo: 1 }),
  }, h);
  assert.equal(pacote.res.status, 201, JSON.stringify(pacote.body));
  const pacoteId = pacote.body.id as number;
  await req(`/api/owner/pacotes/${pacoteId}`, {
    method: "PUT",
    body: JSON.stringify({ nome: "Pacote editado", preco: 320 }),
  }, h);
  await req(`/api/owner/pacotes/${pacoteId}`, {
    method: "PUT",
    body: JSON.stringify({ ativo: 0 }),
  }, h);
  const pacotes = await req("/api/owner/pacotes", undefined, h);
  const pRow = pacotes.body.pacotes.find((p: any) => p.id === pacoteId);
  assert.equal(pRow.nome, "Pacote editado");
  assert.equal(pRow.ativo, 0);
  const publico = await req(`/api/public/pacotes?tenant=${tenant}`);
  assert.ok(!publico.body.pacotes.some((p: any) => p.id === pacoteId));

  await ativarPlanoPagoTeste(db, tenant);
  const produto = await req("/api/owner/produtos", {
    method: "POST",
    body: JSON.stringify({ name: "Creme teste", brand: "Casa", category: "rosto", price: 50, cost: 20, stock: 8 }),
  }, h);
  assert.equal(produto.res.status, 201, JSON.stringify(produto.body));
  const produtoId = produto.body.id as number;
  await req(`/api/owner/produtos/${produtoId}`, {
    method: "PUT",
    body: JSON.stringify({ name: "Creme editado", stock: 5 }),
  }, h);
  const produtos = await req("/api/owner/produtos", undefined, h);
  assert.ok(produtos.body.produtos.some((p: any) => p.id === produtoId && p.name === "Creme editado" && p.stock === 5));
});

test("fluxo: painel cria agendamento e lista com ações de status", async () => {
  const { req } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({ email: "painel@clinica.com", senha: "senha123", nome_clinica: "Painel Clínica" }),
  });
  const { token, tenant } = cad.body;
  const procs = await req(`/api/public/procedimentos?tenant=${tenant}`);
  const proc = procs.body.procedimentos[0];
  const profs = await req(`/api/public/profissionais?tenant=${tenant}&procedimento_id=${proc.id}`);
  const prof = profs.body.profissionais[0];

  const created = await req("/api/owner/agendamentos", {
    method: "POST",
    body: JSON.stringify({
      nome: "Maria Painel", telefone: "(81) 98888-1111",
      procedimento_id: proc.id, profissional_id: prof.id,
      data: nextWorkday(), hora: "10:00",
    }),
  }, auth(token, tenant));
  assert.equal(created.res.status, 201, JSON.stringify(created.body));

  const lista = await req(`/api/owner/agendamentos?data=${nextWorkday()}`, undefined, auth(token, tenant));
  assert.equal(lista.res.status, 200);
  const booking = lista.body.agendamentos.find((x: any) => x.identifier === created.body.identifier);
  assert.ok(booking);
  assert.equal(booking.status, "agendado");

  const confirm = await req(`/api/owner/agendamentos/${booking.id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status: "confirmado" }),
  }, auth(token, tenant));
  assert.equal(confirm.res.status, 200);
  assert.equal(confirm.body.booking.status, "confirmado");
});
