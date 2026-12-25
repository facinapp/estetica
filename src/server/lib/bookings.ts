/**
 * Agendamentos — máquina de status, caixa do dia e comissões.
 *
 * Status: agendado -> confirmado -> concluido.
 *          agendado/confirmado -> cancelado.
 * Concluir exige forma de pagamento e trava a comissão da profissional.
 * Cancelar devolve o crédito do pacote de sessões.
 *
 * Agenda individual: cada horário é de uma cliente com uma profissional.
 * Conflito = sobreposição de intervalo na mesma profissional no mesmo dia.
 */
import { get, query, run } from "../db.ts";
import { formatBRL, minutesToTime } from "../../shared/format.ts";
import { parseLocalISO, janelaVencida } from "./lembretes.ts";

export interface BookingRow {
  id: number;
  identifier: string;
  cliente_id: number;
  procedimento_id: number;
  profissional_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  observacoes: string;
  produtos_usados: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  comissao_valor: number;
  credito_origem: string;
  sinal_valor: number;
  sinal_status: string;
  cliente_name: string;
  cliente_phone: string;
  procedimento_name: string;
  profissional_name: string;
  anamnese_alergias?: string;
  anamnese_acido_remedio?: string;
  anamnese_gestacao?: string;
  anamnese_procedimento_anterior?: string;
  anamnese_observacoes?: string;
}

export const BOOKING_STATUSES = [
  "agendado", "confirmado", "concluido", "cancelado",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const STATUS_LABELS: Record<BookingStatus, string> = {
  agendado: "Agendado",
  confirmado: "Confirmado",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as BookingStatus] ?? status;
}

/** Transições permitidas de status. */
export const ALLOWED_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  agendado: ["confirmado", "cancelado"],
  confirmado: ["concluido", "cancelado"],
  concluido: [],
  cancelado: [],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as BookingStatus];
  return allowed ? (allowed as string[]).includes(to) : false;
}

const BOOKING_SELECT = `
  SELECT b.*, c.name as cliente_name, c.phone as cliente_phone,
         c.anamnese_alergias, c.anamnese_acido_remedio, c.anamnese_gestacao,
         c.anamnese_procedimento_anterior, c.anamnese_observacoes,
         s.name as procedimento_name, st.name as profissional_name
  FROM agendamentos b
  LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
  LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
  LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
`;

export async function getBooking(tenant: string, id: number): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.id = ? AND b.tenant_id = ?`,
    [id, tenant],
  );
  return row ?? null;
}

export async function getBookingByIdentifier(tenant: string, identifier: string): Promise<BookingRow | null> {
  const row = await get<BookingRow>(
    `${BOOKING_SELECT} WHERE b.identifier = ? AND b.tenant_id = ?`,
    [identifier, tenant],
  );
  return row ?? null;
}

export async function listBookingsForDate(tenant: string, dateISO: string): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.scheduled_date = ? ORDER BY b.start_time, b.id`,
    [tenant, dateISO],
  );
}

export async function listBookingsForCliente(tenant: string, clienteId: number): Promise<BookingRow[]> {
  return query<BookingRow>(
    `${BOOKING_SELECT} WHERE b.tenant_id = ? AND b.cliente_id = ? ORDER BY b.scheduled_date DESC, b.start_time DESC`,
    [tenant, clienteId],
  );
}

/** Converte HH:MM em minutos desde meia-noite. */
export function timeToMinutes(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

/** Dois intervalos [start, end) se sobrepõem. */
export function intervalsOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA < endB && endA > startB;
}

/**
 * A profissional já tem atendimento que invade o intervalo pedido?
 * Ignora cancelados. `ignoreBookingId` serve na remarcação.
 */
export async function profissionalOcupada(
  tenant: string,
  profissionalId: number,
  dateISO: string,
  startTime: string,
  endTime: string,
  ignoreBookingId = 0,
): Promise<boolean> {
  const rows = await query<{ id: number; start_time: string; end_time: string }>(
    `SELECT id, start_time, end_time FROM agendamentos
     WHERE tenant_id = ? AND profissional_id = ? AND scheduled_date = ?
       AND status IN ('agendado', 'confirmado', 'concluido')`,
    [tenant, profissionalId, dateISO],
  );
  for (const row of rows) {
    if (ignoreBookingId > 0 && row.id === ignoreBookingId) continue;
    if (intervalsOverlap(startTime, endTime, row.start_time, row.end_time)) return true;
  }
  return false;
}

/** Calcula o fim do atendimento a partir do início e da duração. */
export function endTimeFromDuration(startTime: string, durationMin: number): string {
  return minutesToTime(timeToMinutes(startTime) + durationMin);
}

export interface CaixaRow {
  date: string;
  total: number;
  por_forma: Record<string, number>;
  comissao_por_profissional: Array<{
    profissional_id: number;
    profissional_name: string;
    comissao: number;
    atendimentos: number;
  }>;
  atendimentos: number;
  produtos: number;
  sinais: number;
}

/** Caixa do dia: agendamentos concluídos + produtos vendidos no dia. */
export async function caixaDoDia(tenant: string, dateISO: string): Promise<CaixaRow> {
  const concluidos = await query<{
    total: number;
    forma_pagamento: string;
    profissional_id: number;
    profissional_name: string;
    comissao_valor: number;
  }>(
    `SELECT b.total, b.forma_pagamento, b.profissional_id,
            COALESCE(st.name, '') as profissional_name, b.comissao_valor
     FROM agendamentos b LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.scheduled_date = ? AND b.status = 'concluido'`,
    [tenant, dateISO],
  );
  const produtos = await query<{ total: number; forma_pagamento: string }>(
    `SELECT (quantidade * preco_unitario) as total, forma_pagamento
     FROM agendamento_produtos WHERE tenant_id = ? AND substr(created_at, 1, 10) = ?`,
    [tenant, dateISO],
  );
  const sinais = await query<{ valor: number }>(
    `SELECT sinal_valor as valor FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date = ? AND sinal_status = 'confirmado'`,
    [tenant, dateISO],
  );
  const porForma: Record<string, number> = {};
  const comissaoMap = new Map<number, { profissional_name: string; comissao: number; atendimentos: number }>();
  let total = 0;
  let atendimentos = 0;
  for (const row of concluidos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    atendimentos += 1;
    const entry = comissaoMap.get(row.profissional_id) ?? {
      profissional_name: row.profissional_name,
      comissao: 0,
      atendimentos: 0,
    };
    entry.comissao += row.comissao_valor;
    entry.atendimentos += 1;
    comissaoMap.set(row.profissional_id, entry);
  }
  let produtosTotal = 0;
  for (const row of produtos) {
    const forma = row.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + row.total;
    total += row.total;
    produtosTotal += 1;
  }
  let sinaisTotal = 0;
  for (const row of sinais) sinaisTotal += row.valor;
  return {
    date: dateISO,
    total: Math.round(total * 100) / 100,
    por_forma: Object.fromEntries(
      Object.entries(porForma).map(([k, v]) => [k, Math.round(v * 100) / 100]),
    ),
    comissao_por_profissional: [...comissaoMap.entries()].map(([id, v]) => ({
      profissional_id: id,
      profissional_name: v.profissional_name,
      comissao: Math.round(v.comissao * 100) / 100,
      atendimentos: v.atendimentos,
    })),
    atendimentos,
    produtos: produtosTotal,
    sinais: Math.round(sinaisTotal * 100) / 100,
  };
}

/** Comissão da profissional sobre o valor do procedimento, travada na conclusão. */
export function calcularComissao(total: number, comissaoPercent: number): number {
  return Math.round(total * (comissaoPercent / 100) * 100) / 100;
}

/** Resumo do dia para o painel: contagem por status + receita do dia. */
export async function resumoDoDia(tenant: string, dateISO: string): Promise<{
  date: string;
  total: number;
  por_status: Record<string, number>;
  receita: number;
  proximos: BookingRow[];
}> {
  const rows = await listBookingsForDate(tenant, dateISO);
  const porStatus: Record<string, number> = {};
  for (const row of rows) {
    porStatus[row.status] = (porStatus[row.status] ?? 0) + 1;
  }
  const caixa = await caixaDoDia(tenant, dateISO);
  return {
    date: dateISO,
    total: rows.length,
    por_status: porStatus,
    receita: Math.round(caixa.total * 100) / 100,
    proximos: rows.filter((r) => r.status === "agendado" || r.status === "confirmado"),
  };
}

/** Formata o caixa do dia em texto (para o painel). */
export function caixaResumoTexto(caixa: CaixaRow): string {
  const formas = Object.entries(caixa.por_forma)
    .map(([forma, valor]) => `${forma}: ${formatBRL(valor)}`)
    .join(", ");
  return `Caixa de ${caixa.date}: ${formatBRL(caixa.total)} (${caixa.atendimentos} atendimentos, ${caixa.produtos} produtos). ${formas}`;
}

export { parseLocalISO, janelaVencida, run };
