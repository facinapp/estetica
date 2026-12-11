/**
 * Plano da clínica (PLG): plano por tenant, contador mensal de
 * atendimentos concluídos e soft-paywall com carência.
 *
 * Regras:
 *   - Conta SOMENTE o atendimento que vira "concluido", uma única vez por
 *     agendamento (marca em agendamentos.uso_mes, gravada com UPDATE
 *     condicional, então concluir duas vezes ou em paralelo não conta 2).
 *   - O mês é o da conclusão em America/Sao_Paulo.
 *   - No grátis, bater o teto abre a carência (72h). Na carência tudo
 *     funciona. Depois dela, só NOVOS agendamentos ficam bloqueados até a
 *     virada do mês ou a ativação do plano pago. Caixa, agenda já marcada,
 *     concluir atendimento, anamnese e leitura nunca travam.
 *   - Plano pago: atendimentos ilimitados.
 */
import type { Context, Next } from "hono";
import { get, run } from "../db.ts";
import { tenantId } from "./tenancy.ts";
import {
  PLANO_CONFIG, recursoLiberado, tetoDoPlano,
  type PlanoId, type RecursoPago,
} from "./plano-config.ts";

export type Situacao = "livre" | "perto" | "carencia" | "bloqueado" | "ilimitado";

export interface PlanoRow {
  tenant_id: string;
  plano: PlanoId;
  ativado_em: string;
  origem: string;
  ativado_por: string;
  observacao: string;
  usuarios_extra: number;
  unidades_extra: number;
}

export interface EstadoPlano {
  plano: PlanoId;
  situacao: Situacao;
  mes: string;
  uso: number;
  teto: number | null;
  restante: number | null;
  percentual: number;
  carencia: { inicio: string; fim: string; restante_ms: number; horas: number } | null;
  pode_criar_atendimento: boolean;
  proxima_virada: string;
  recursos: Record<RecursoPago, boolean>;
  usuarios: { usados: number; limite: number };
  addons: { usuarios_extra: number; unidades_extra: number };
  ativacao: { ativado_em: string; origem: string; ativado_por: string } | null;
  marca_facin: boolean;
}

const HORA_MS = 60 * 60 * 1000;

/** AAAA-MM do instante `now` no fuso da contagem. */
export function mesReferencia(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PLANO_CONFIG.fusoHorario, year: "numeric", month: "2-digit",
  }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${y}-${m}`;
}

/** AAAA-MM-DD do instante `now` no fuso da contagem. */
export function diaReferencia(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PLANO_CONFIG.fusoHorario, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

/** Início do mês seguinte em Brasília (UTC-3 fixo, sem horário de verão desde 2019). */
export function proximaVirada(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return new Date(`${ny}-${String(nm).padStart(2, "0")}-01T00:00:00-03:00`).toISOString();
}

export async function getPlano(tenant: string): Promise<PlanoRow> {
  const row = await get<PlanoRow>(
    `SELECT tenant_id, plano, ativado_em, origem, ativado_por, observacao, usuarios_extra, unidades_extra
     FROM tenant_plano WHERE tenant_id = ?`,
    [tenant],
  );
  if (row && (row.plano === "gratis" || row.plano === "pago")) return row;
  return {
    tenant_id: tenant, plano: "gratis", ativado_em: "", origem: "", ativado_por: "",
    observacao: "", usuarios_extra: 0, unidades_extra: 0,
  };
}

export function limiteUsuarios(row: PlanoRow): number {
  if (row.plano !== "pago") return PLANO_CONFIG.gratis.usuariosPainel;
  return PLANO_CONFIG.pago.usuariosPainelInclusos + Math.max(0, row.usuarios_extra);
}

async function usoDoMes(tenant: string, mes: string): Promise<{ total: number; teto_atingido_em: string }> {
  const row = await get<{ total: number; teto_atingido_em: string }>(
    "SELECT total, teto_atingido_em FROM uso_mensal WHERE tenant_id = ? AND mes = ? AND metrica = ?",
    [tenant, mes, PLANO_CONFIG.metrica],
  );
  return { total: Number(row?.total ?? 0), teto_atingido_em: row?.teto_atingido_em ?? "" };
}

/** Grava o início da carência na primeira vez que o mês passa do teto (idempotente). */
async function abrirCarenciaSeTeto(tenant: string, mes: string, teto: number, now: Date): Promise<void> {
  await run(
    `UPDATE uso_mensal SET teto_atingido_em = ?, updated_at = datetime('now')
     WHERE tenant_id = ? AND mes = ? AND metrica = ? AND total >= ? AND teto_atingido_em = ''`,
    [now.toISOString(), tenant, mes, PLANO_CONFIG.metrica, teto],
  );
}

/**
 * Conta o atendimento concluído no uso do mês. Só conta se o agendamento
 * está concluído e ainda não foi contado; devolve `contou=false` nos demais.
 */
export async function registrarConclusao(
  tenant: string, agendamentoId: number, now: Date = new Date(),
): Promise<{ contou: boolean; mes: string }> {
  const mes = mesReferencia(now);
  const marcado = await run(
    `UPDATE agendamentos SET uso_mes = ?
     WHERE id = ? AND tenant_id = ? AND status = 'concluido' AND uso_mes = ''`,
    [mes, agendamentoId, tenant],
  );
  if (!marcado.changes) return { contou: false, mes };
  await run(
    `INSERT INTO uso_mensal (tenant_id, mes, metrica, total) VALUES (?, ?, ?, 1)
     ON CONFLICT(tenant_id, mes, metrica) DO UPDATE SET total = total + 1, updated_at = datetime('now')`,
    [tenant, mes, PLANO_CONFIG.metrica],
  );
  const plano = await getPlano(tenant);
  const teto = tetoDoPlano(plano.plano);
  if (teto !== null) await abrirCarenciaSeTeto(tenant, mes, teto, now);
  return { contou: true, mes };
}

export async function estadoDoPlano(tenant: string, now: Date = new Date()): Promise<EstadoPlano> {
  const row = await getPlano(tenant);
  const mes = mesReferencia(now);
  const teto = tetoDoPlano(row.plano);
  let { total, teto_atingido_em } = await usoDoMes(tenant, mes);

  if (teto !== null && total >= teto && !teto_atingido_em) {
    await abrirCarenciaSeTeto(tenant, mes, teto, now);
    teto_atingido_em = (await usoDoMes(tenant, mes)).teto_atingido_em || now.toISOString();
  }

  let situacao: Situacao = "ilimitado";
  let carencia: EstadoPlano["carencia"] = null;
  if (teto !== null) {
    if (total < teto) {
      situacao = total >= Math.ceil(teto * PLANO_CONFIG.avisoFracao) ? "perto" : "livre";
    } else {
      const inicio = new Date(teto_atingido_em);
      const fim = new Date(inicio.getTime() + PLANO_CONFIG.carenciaHoras * HORA_MS);
      const restante = Math.max(0, fim.getTime() - now.getTime());
      situacao = restante > 0 ? "carencia" : "bloqueado";
      carencia = {
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
        restante_ms: restante,
        horas: PLANO_CONFIG.carenciaHoras,
      };
    }
  }

  const contas = await get<{ n: number }>(
    "SELECT COUNT(*) as n FROM tenant_contas WHERE tenant_id = ?", [tenant],
  );
  const recursos = Object.fromEntries(
    PLANO_CONFIG.recursosPagos.map((r) => [r, recursoLiberado(row.plano, r)]),
  ) as Record<RecursoPago, boolean>;

  return {
    plano: row.plano,
    situacao,
    mes,
    uso: total,
    teto,
    restante: teto === null ? null : Math.max(0, teto - total),
    percentual: teto === null ? 0 : Math.min(100, Math.round((total / teto) * 100)),
    carencia,
    pode_criar_atendimento: situacao !== "bloqueado",
    proxima_virada: proximaVirada(mes),
    recursos,
    usuarios: { usados: Number(contas?.n ?? 0), limite: limiteUsuarios(row) },
    addons: { usuarios_extra: row.usuarios_extra, unidades_extra: row.unidades_extra },
    ativacao: row.ativado_em
      ? { ativado_em: row.ativado_em, origem: row.origem, ativado_por: row.ativado_por }
      : null,
    marca_facin: !recursos.sem_marca,
  };
}

export async function temRecurso(tenant: string, recurso: RecursoPago): Promise<boolean> {
  const row = await getPlano(tenant);
  return recursoLiberado(row.plano, recurso);
}

export interface DefinirPlanoInput {
  plano: PlanoId;
  ativado_por: string;
  observacao?: string;
  usuarios_extra?: number;
  unidades_extra?: number;
}

/** Ativação manual (suporte). Registra data, origem e responsável no D1. */
export async function definirPlano(
  tenant: string, input: DefinirPlanoInput, now: Date = new Date(),
): Promise<PlanoRow> {
  const usuariosExtra = clampAddon(input.usuarios_extra, PLANO_CONFIG.addons.usuarioExtra.maximo);
  const unidadesExtra = clampAddon(input.unidades_extra, PLANO_CONFIG.addons.unidadeExtra.maximo);
  const pago = input.plano === "pago";
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, ativado_em, origem, ativado_por, observacao, usuarios_extra, unidades_extra)
     VALUES (?, ?, ?, 'manual', ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       plano = excluded.plano, ativado_em = excluded.ativado_em, origem = 'manual',
       ativado_por = excluded.ativado_por, observacao = excluded.observacao,
       usuarios_extra = excluded.usuarios_extra, unidades_extra = excluded.unidades_extra,
       updated_at = datetime('now')`,
    [
      tenant, input.plano, now.toISOString(), input.ativado_por.slice(0, 120),
      String(input.observacao ?? "").slice(0, 500),
      pago ? usuariosExtra : 0, pago ? unidadesExtra : 0,
    ],
  );
  if (!pago) {
    // Quem volta ao grátis no meio do mês ganha uma carência nova, nunca bloqueio imediato.
    await run(
      "UPDATE uso_mensal SET teto_atingido_em = '' WHERE tenant_id = ? AND mes = ? AND metrica = ?",
      [tenant, mesReferencia(now), PLANO_CONFIG.metrica],
    );
  }
  return getPlano(tenant);
}

function clampAddon(value: unknown, max: number): number {
  const n = Math.trunc(Number(value ?? 0));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

const MENSAGEM_RECURSO: Record<RecursoPago, string> = {
  relatorios: "Relatórios de receita por período e por procedimento fazem parte do plano pago.",
  caixa_periodo: "O fechamento de caixa por período faz parte do plano pago. O caixa do dia segue liberado.",
  equipe: "Mais acessos ao painel fazem parte do plano pago.",
  sem_marca: "Tirar a marca facin das páginas públicas faz parte do plano pago.",
  produtos: "Vender produtos no balcão com controle de estoque faz parte do plano pago. A lista de produtos segue visível.",
};

export function respostaRecursoBloqueado(recurso: RecursoPago) {
  return { error: MENSAGEM_RECURSO[recurso], codigo: "recurso_plano_pago", recurso };
}

/** Middleware Hono: libera a rota só para clínicas com o recurso no plano. */
export function exigirRecurso(...recursos: RecursoPago[]) {
  return async (c: Context, next: Next) => {
    const row = await getPlano(tenantId(c));
    const faltando = recursos.find((r) => !recursoLiberado(row.plano, r));
    if (faltando) return c.json(respostaRecursoBloqueado(faltando), 402);
    await next();
  };
}

function dataCurtaBR(iso: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: PLANO_CONFIG.fusoHorario, day: "numeric", month: "long",
  }).format(d);
}

/** Mensagem do bloqueio de novos agendamentos, conforme quem tenta marcar. */
export function mensagemLimite(estado: EstadoPlano, origem: "painel" | "publico"): string {
  if (origem === "publico") {
    return "A agenda online desta clínica está pausada no momento. Fale com a clínica pelo WhatsApp para marcar.";
  }
  return `O plano grátis chegou a ${estado.teto} atendimentos concluídos neste mês e a carência terminou. `
    + `Novos agendamentos voltam em ${dataCurtaBR(estado.proxima_virada)} ou com o plano pago. `
    + "A agenda já marcada, o caixa e as fichas seguem normais.";
}
