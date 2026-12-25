/**
 * Ativação manual do plano pelo suporte do facin.
 *
 * Nesta fase não existe cobrança no app: sem gateway, sem Pix automático,
 * sem webhook. O suporte ativa ou volta o plano por aqui e o D1 registra
 * data, origem ("manual") e responsável.
 *
 * Também cria ou troca o PIN de uma clínica (PUT /api/suporte/acesso/:tenant).
 *
 * Guarda própria: `Authorization: Bearer <FACIN_SUPORTE_TOKEN>` (segredo
 * do Worker, `wrangler secret put FACIN_SUPORTE_TOKEN`). Sem o segredo
 * configurado, a rota não existe (404). O login da clínica nunca abre esta
 * rota, então nenhuma clínica ativa o próprio plano nem lê o de outra.
 */
import { Hono, type Context, type Next } from "hono";
import { get } from "../db.ts";
import { DEFAULT_TENANT } from "../lib/tenancy.ts";
import { definirPlano, estadoDoPlano, getPlano } from "../lib/plano.ts";
import { definirAcessoPeloSuporte } from "../lib/auth.ts";

export const suporteRoutes = new Hono();

const TENANT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOKEN_MIN = 24;

function iguaisEmTempoConstante(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

export async function guardaSuporte(c: Context, next: Next) {
  const segredo = String((c.env as Record<string, unknown> | undefined)?.FACIN_SUPORTE_TOKEN ?? "");
  if (segredo.length < TOKEN_MIN) return c.json({ error: "Não encontrado." }, 404);
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !iguaisEmTempoConstante(token, segredo)) return c.json({ error: "Acesso negado." }, 401);
  await next();
}

async function tenantExiste(tenant: string): Promise<boolean> {
  if (tenant === DEFAULT_TENANT) return true;
  const row = await get<{ n: number }>(
    `SELECT 1 as n FROM tenants WHERE tenant_id = ?
     UNION SELECT 1 as n FROM configuracoes WHERE tenant_id = ? LIMIT 1`,
    [tenant, tenant],
  );
  return !!row;
}

suporteRoutes.use("/api/suporte/*", guardaSuporte);

suporteRoutes.get("/api/suporte/plano/:tenant", async (c) => {
  const tenant = c.req.param("tenant");
  if (!TENANT_RE.test(tenant) || !(await tenantExiste(tenant))) {
    return c.json({ error: "Clínica não encontrada." }, 404);
  }
  return c.json({ registro: await getPlano(tenant), estado: await estadoDoPlano(tenant) });
});

suporteRoutes.put("/api/suporte/plano/:tenant", async (c) => {
  const tenant = c.req.param("tenant");
  if (!TENANT_RE.test(tenant) || !(await tenantExiste(tenant))) {
    return c.json({ error: "Clínica não encontrada." }, 404);
  }
  const body = await c.req.json().catch(() => null) as {
    plano?: string; ativado_por?: string; observacao?: string;
    usuarios_extra?: number; unidades_extra?: number;
  } | null;
  const plano = String(body?.plano ?? "");
  if (plano !== "gratis" && plano !== "pago") return c.json({ error: "Plano deve ser gratis ou pago." }, 400);
  const ativadoPor = String(body?.ativado_por ?? "").trim();
  if (ativadoPor.length < 2) return c.json({ error: "Informe quem está ativando (ativado_por)." }, 400);
  const registro = await definirPlano(tenant, {
    plano,
    ativado_por: ativadoPor,
    observacao: body?.observacao,
    usuarios_extra: body?.usuarios_extra,
    unidades_extra: body?.unidades_extra,
  });
  return c.json({ ok: true, registro, estado: await estadoDoPlano(tenant) });
});

/**
 * O suporte cria ou troca o PIN de uma clínica (o piloto `default`, uma
 * clínica antiga sem conta, ou quem ficou sem entrar): PIN de 6 a 8 dígitos.
 * Troca também o segredo: todo token anterior da clínica deixa de valer.
 */
suporteRoutes.put("/api/suporte/acesso/:tenant", async (c) => {
  const tenant = c.req.param("tenant");
  if (!TENANT_RE.test(tenant) || !(await tenantExiste(tenant))) {
    return c.json({ error: "Clínica não encontrada." }, 404);
  }
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  const result = await definirAcessoPeloSuporte(tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  return c.json({ ok: true });
});
