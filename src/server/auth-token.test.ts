/**
 * Correção 1 — token da conta valida na guarda do dono.
 * Cadastro/login criam owner_auth, o token acessa rotas do dono, e
 * o token do tenant A não abre dados do tenant B.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.ts";
import { makeTestDb } from "./test-db.ts";
import { get } from "./db.ts";
import { bindDatabase } from "./db.ts";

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
    return { res, body: body as Record<string, unknown> };
  };
  return { req, db };
}

const auth = (token: string, tenant?: string) => ({
  authorization: `Bearer ${token}`,
  ...(tenant ? { "x-facin-tenant": tenant } : {}),
});

test("auth: cadastro cria owner_auth e o token acessa rota do dono com 200", async () => {
  const { req, db } = setup();
  bindDatabase(db);
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "dona@bellapele.com",
      senha: "senha123",
      nome_clinica: "Clínica Bella Pele",
    }),
  });
  assert.equal(cad.res.status, 201, JSON.stringify(cad.body));
  const token = cad.body.token as string;
  const tenant = cad.body.tenant as string;
  assert.ok(token);
  assert.equal(tenant, "clinica-bella-pele");

  bindDatabase(db);
  const row = await get<{ pin_hash: string; jwt_secret: string }>(
    "SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?",
    [tenant],
  );
  assert.ok(row);
  assert.equal(row!.pin_hash, "");
  assert.ok(row!.jwt_secret.length >= 16);

  const settings = await req("/api/settings", undefined, auth(token, tenant));
  assert.equal(settings.res.status, 200, JSON.stringify(settings.body));
  assert.ok("nome" in settings.body);

  const resumo = await req("/api/owner/resumo", undefined, auth(token, tenant));
  assert.equal(resumo.res.status, 200, JSON.stringify(resumo.body));

  // Sem header de tenant: o middleware lê o tenant do JWT.
  const settingsSemHeader = await req("/api/settings", undefined, auth(token));
  assert.equal(settingsSemHeader.res.status, 200, JSON.stringify(settingsSemHeader.body));
});

test("auth: login garante owner_auth e o token acessa rota do dono com 200", async () => {
  const { req } = setup();
  const cad = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "dona@atelier.com",
      senha: "senha456",
      nome_clinica: "Atelier da Pele",
    }),
  });
  assert.equal(cad.res.status, 201);

  const login = await req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dona@atelier.com", senha: "senha456" }),
  });
  assert.equal(login.res.status, 200);
  const token = login.body.token as string;
  const tenant = login.body.tenant as string;
  assert.ok(token);
  assert.equal(tenant, "atelier-da-pele");

  const procs = await req("/api/owner/procedimentos", undefined, auth(token, tenant));
  assert.equal(procs.res.status, 200, JSON.stringify(procs.body));
  assert.ok(Array.isArray((procs.body as { procedimentos?: unknown[] }).procedimentos));
});

test("auth: token do tenant A não acessa dados do tenant B", async () => {
  const { req } = setup();
  const a = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "a@clinica.com",
      senha: "senha123",
      nome_clinica: "Clínica Alfa",
    }),
  });
  const b = await req("/api/auth/cadastro", {
    method: "POST",
    body: JSON.stringify({
      email: "b@clinica.com",
      senha: "senha123",
      nome_clinica: "Clínica Beta",
    }),
  });
  assert.equal(a.res.status, 201);
  assert.equal(b.res.status, 201);
  const tokenA = a.body.token as string;
  const tenantA = a.body.tenant as string;
  const tenantB = b.body.tenant as string;
  assert.notEqual(tenantA, tenantB);

  // Token A pedindo explicitamente o tenant B: 401.
  const cruzado = await req("/api/owner/procedimentos", undefined, auth(tokenA, tenantB));
  assert.equal(cruzado.res.status, 401);

  // Token A no próprio tenant: vê só os dados dele.
  const mine = await req("/api/owner/procedimentos", undefined, auth(tokenA, tenantA));
  assert.equal(mine.res.status, 200);
  const nomes = ((mine.body as { procedimentos: Array<{ name: string }> }).procedimentos ?? []).map((p) => p.name);

  await req("/api/owner/procedimentos", {
    method: "POST",
    body: JSON.stringify({ name: "Só da Alfa", duration: 30, price: 80 }),
  }, auth(tokenA, tenantA));

  const after = await req("/api/owner/procedimentos", undefined, auth(tokenA, tenantA));
  const afterNomes = ((after.body as { procedimentos: Array<{ name: string }> }).procedimentos ?? []).map((p) => p.name);
  assert.ok(afterNomes.includes("Só da Alfa"));

  const other = await req("/api/owner/procedimentos", undefined, auth(b.body.token as string, tenantB));
  assert.equal(other.res.status, 200);
  const otherNomes = ((other.body as { procedimentos: Array<{ name: string }> }).procedimentos ?? []).map((p) => p.name);
  assert.ok(!otherNomes.includes("Só da Alfa"));
  assert.ok(nomes.length > 0 || afterNomes.length > 0);
});
