/**
 * Criação de agendamento — a regra de negócio central da estética.
 *
 * Valida: nome, telefone com DDD, procedimento, profissional, data e hora
 * e, na agenda pública, o termo marcado por quem agenda (gravado com data/
 * hora e versão em `termo_aceito_em`/`termo_versao`). O painel nunca grava
 * o termo como aceito em nome da cliente. Resolve a cliente pelo telefone
 * (cria quando não existe). O termo da agenda vale só para o agendamento:
 * nunca grava o consentimento de saúde na ficha da cliente, porque quem
 * agenda pode ter digitado o telefone de outra pessoa. A dona confirma o
 * consentimento na ficha, na clínica, antes de gravar a anamnese.
 * O horário é conferido livre na mesma instrução que grava o agendamento:
 * dois pedidos em paralelo para o mesmo horário não entram os dois.
 * Agenda individual: a disponibilidade respeita a duração do procedimento
 * e não oferece horário que invada o atendimento seguinte da mesma
 * profissional. Resolve o pagamento nesta ordem: crédito de pacote válido
 * (SÓ no painel, debitado numa instrução que confere o saldo, então dois
 * agendamentos ao mesmo tempo não usam o mesmo crédito) -> avulso (preço do
 * procedimento). A agenda pública nunca usa crédito de pacote: sem login,
 * qualquer um que soubesse o telefone gastaria o pacote da cliente. Sinal via Pix conforme as
 * configurações, na chave Pix da própria clínica (sem chave, o
 * agendamento segue com sinal_status=isento). FACIN_PIX_* do Worker só vale
 * para o tenant piloto.
 */
import { get, query, run } from "../db.ts";
import { digitsOnly, isValidDateBR, isValidTimeBR, isValidPhoneBR } from "../../shared/format.ts";
import { nextBookingIdentifier } from "./identifiers.ts";
import { getSettings, horarioDoDia, isFolga, pixDaLoja, nomeDaLoja, type Settings } from "./settings.ts";
import { profissionalOcupada, endTimeFromDuration } from "./bookings.ts";
import { calcularSinal } from "./retencao.ts";
import { buildPixPayload } from "../core/pix.ts";
import { estadoDoPlano, mensagemLimite } from "./plano.ts";
import { mensagemBloqueio } from "../core/limite.ts";

/** Versão do termo mostrado na agenda pública (src/client/public/agendar.tsx). */
export const TERMO_VERSAO = "2026-12";

export interface CreateBookingInput {
  tenant: string;
  nome: string;
  telefone: string;
  email?: string;
  procedimentoId: number;
  profissionalId: number;
  data: string;
  hora: string;
  observacoes?: string;
  /** A cliente marcou o termo na agenda pública. Só vale na origem pública. */
  termoAceito: boolean;
  origem?: string;
  /**
   * Limite de tentativas, contado só com o pedido já validado (erro de
   * formulário e horário ocupado não contam). Devolve 0 ou os segundos de
   * espera; com espera, o resultado sai com `codigo: "limite"`.
   */
  limite?: () => Promise<number>;
}

export interface CreateBookingResult {
  ok: boolean;
  error?: string;
  /** "limite_plano" quando a carência do grátis acabou (soft-paywall). */
  codigo?: string;
  bookingId?: number;
  identifier?: string;
  clienteId?: number;
  creditoOrigem?: string;
  total?: number;
  sinalValor?: number;
  sinalPix?: string;
  pixPayload?: string;
}

interface ProcedimentoRow {
  id: number;
  name: string;
  duration: number;
  price: number;
}

interface ProfissionalRow {
  id: number;
  name: string;
  comissao_percent: number;
}

export function isPastDateTime(dateISO: string, timeHHMM: string, now: Date): boolean {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = timeHHMM.split(":").map(Number);
  const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
  return slot.getTime() < now.getTime();
}

/** Pacote válido da cliente com créditos (o mais antigo primeiro). */
async function pacoteComCredito(
  tenant: string, clienteId: number, hojeISO: string,
): Promise<{ id: number; creditos_restantes: number } | null> {
  const rows = await query<{ id: number; creditos_restantes: number }>(
    `SELECT id, creditos_restantes FROM pacotes_clientes
     WHERE tenant_id = ? AND cliente_id = ? AND creditos_restantes > 0 AND valido_ate >= ?
     ORDER BY comprado_em ASC, id ASC LIMIT 1`,
    [tenant, clienteId, hojeISO],
  );
  return rows[0] ?? null;
}

async function profissionalFazProcedimento(
  tenant: string, profissionalId: number, procedimentoId: number,
): Promise<boolean> {
  const row = await get<{ n: number }>(
    `SELECT 1 as n FROM profissional_procedimentos
     WHERE tenant_id = ? AND profissional_id = ? AND procedimento_id = ?`,
    [tenant, profissionalId, procedimentoId],
  );
  return !!row;
}

export async function createBooking(
  input: CreateBookingInput,
  env: Record<string, unknown>,
  now: Date = new Date(),
): Promise<CreateBookingResult> {
  const tenant = input.tenant;
  const plano = await estadoDoPlano(tenant, now);
  if (!plano.pode_criar_atendimento) {
    const origem = input.origem === "painel" ? "painel" : "publico";
    return { ok: false, codigo: "limite_plano", error: mensagemLimite(plano, origem) };
  }
  const nome = (input.nome ?? "").trim();
  const telefone = digitsOnly(input.telefone ?? "");
  if (nome.length < 2) return { ok: false, error: "Informe o nome completo." };
  if (!isValidPhoneBR(telefone)) return { ok: false, error: "Informe o telefone com DDD." };
  const publico = (input.origem ?? "agendamento_publico") === "agendamento_publico";
  if (publico && input.termoAceito !== true) {
    return { ok: false, error: "É preciso aceitar o termo de responsabilidade e de uso dos dados." };
  }
  const termoAceito = publico && input.termoAceito === true;
  if (!Number.isInteger(input.procedimentoId) || input.procedimentoId <= 0) {
    return { ok: false, error: "Escolha o procedimento." };
  }
  if (!Number.isInteger(input.profissionalId) || input.profissionalId <= 0) {
    return { ok: false, error: "Escolha a profissional." };
  }
  if (!isValidDateBR(input.data)) return { ok: false, error: "Data inválida." };
  if (!isValidTimeBR(input.hora)) return { ok: false, error: "Hora inválida." };

  const procedimento = await get<ProcedimentoRow>(
    `SELECT id, name, duration, price FROM procedimentos
     WHERE id = ? AND tenant_id = ? AND COALESCE(ativo, 1) = 1`,
    [input.procedimentoId, tenant],
  );
  if (!procedimento) return { ok: false, error: "Procedimento não encontrado." };
  const profissional = await get<ProfissionalRow>(
    "SELECT id, name, comissao_percent FROM profissionais WHERE id = ? AND tenant_id = ?",
    [input.profissionalId, tenant],
  );
  if (!profissional) return { ok: false, error: "Profissional não encontrada." };
  if (!(await profissionalFazProcedimento(tenant, profissional.id, procedimento.id))) {
    return { ok: false, error: "Esta profissional não realiza este procedimento." };
  }

  const settings: Settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, input.data);
  if (!dia) return { ok: false, error: "A clínica não abre neste dia." };
  if (input.hora < dia.inicio || input.hora >= dia.fim) {
    return { ok: false, error: `Horário fora do funcionamento (${dia.inicio} às ${dia.fim}).` };
  }
  const fimHora = endTimeFromDuration(input.hora, procedimento.duration);
  if (fimHora > dia.fim) return { ok: false, error: "O atendimento termina depois do fechamento." };
  if (await isFolga(tenant, profissional.id, input.data)) {
    return { ok: false, error: "A profissional não atende neste dia." };
  }
  if (isPastDateTime(input.data, input.hora, now)) {
    return { ok: false, error: "Escolha um horário no futuro." };
  }
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const [y, m, d] = input.data.split("-").map(Number);
  const [hh, mm] = input.hora.split(":").map(Number);
  const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (slot.getTime() - now.getTime() < antecedenciaMs) {
    return { ok: false, error: `Agende com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` };
  }
  if (await profissionalOcupada(tenant, profissional.id, input.data, input.hora, fimHora)) {
    return { ok: false, error: "Este horário já está ocupado para a profissional." };
  }
  if (input.limite) {
    const espera = await input.limite();
    if (espera > 0) return { ok: false, codigo: "limite", error: mensagemBloqueio(espera) };
  }

  let cliente = await get<{ id: number; name: string }>(
    "SELECT id, name FROM clientes WHERE tenant_id = ? AND phone = ?",
    [tenant, telefone],
  );
  if (!cliente) {
    // Cliente nova: sem consentimento de saúde na ficha. O termo marcado na
    // agenda fica no agendamento; quem digitou pode não ser a titular.
    const res = await run(
      "INSERT INTO clientes (tenant_id, name, email, phone) VALUES (?, ?, ?, ?)",
      [tenant, nome, (input.email ?? "").trim(), telefone],
    );
    cliente = { id: Number(res.lastInsertRowid), name: nome };
  } else if (cliente.name !== nome && !publico) {
    // Só a dona corrige o nome de uma cliente já cadastrada. Pela agenda
    // pública, quem digita o telefone de outra pessoa não troca o nome dela.
    await run("UPDATE clientes SET name = ? WHERE id = ? AND tenant_id = ?", [nome, cliente.id, tenant]);
  }

  const hojeISO = now.toISOString().slice(0, 10);
  let creditoOrigem = "avulso";
  let total = procedimento.price;
  let pacoteClienteId = 0;
  if (!publico) {
    // Debita primeiro, conferindo o saldo na mesma instrução: só um pedido
    // leva o último crédito, mesmo com vários ao mesmo tempo.
    const pacote = await pacoteComCredito(tenant, cliente.id, hojeISO);
    if (pacote) {
      const debito = await run(
        `UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes - 1
         WHERE id = ? AND tenant_id = ? AND creditos_restantes > 0`,
        [pacote.id, tenant],
      );
      if (debito.changes === 1) {
        creditoOrigem = "pacote";
        total = 0;
        pacoteClienteId = pacote.id;
      }
    }
  }

  const sinalValor = total > 0 ? calcularSinal(settings.sinal_tipo, settings.sinal_valor, total) : 0;
  const pix = sinalValor > 0 ? pixDaLoja(settings, tenant, env, await nomeDaLoja(tenant, settings, env)) : null;
  let sinalPix = "";
  let pixPayload = "";
  if (pix) {
    pixPayload = buildPixPayload({ chave: pix.chave, nome: pix.nome, cidade: pix.cidade, valor: sinalValor });
    sinalPix = pixPayload;
  }
  const sinalStatus = sinalValor <= 0 ? "isento" : pixPayload ? "pendente" : "isento";

  const identifier = await nextBookingIdentifier();
  // INSERT ... SELECT ... WHERE NOT EXISTS: o horário é conferido livre na
  // mesma instrução que grava, então dois pedidos ao mesmo tempo para o
  // mesmo horário não entram os dois (o D1 executa cada instrução inteira).
  const res = await run(
    `INSERT INTO agendamentos (
       tenant_id, identifier, cliente_id, procedimento_id, profissional_id,
       scheduled_date, start_time, end_time, status, origem, observacoes,
       termo_aceito, termo_aceito_em, termo_versao, total, credito_origem, pacote_cliente_id,
       sinal_valor, sinal_status, sinal_pix
     ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?, ?, ${termoAceito ? "datetime('now')" : "''"}, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM agendamentos
         WHERE tenant_id = ? AND profissional_id = ? AND scheduled_date = ?
           AND status IN ('agendado', 'confirmado', 'concluido')
           AND start_time < ? AND end_time > ?
       )`,
    [
      tenant, identifier, cliente.id, procedimento.id, profissional.id,
      input.data, input.hora, fimHora,
      input.origem ?? "agendamento_publico", (input.observacoes ?? "").trim(),
      termoAceito ? 1 : 0, termoAceito ? TERMO_VERSAO : "",
      total, creditoOrigem, pacoteClienteId, sinalValor, sinalStatus, sinalPix,
      tenant, profissional.id, input.data, fimHora, input.hora,
    ],
  );
  if (!res.changes) {
    // Outro pedido levou o horário no meio: devolve o crédito debitado.
    if (pacoteClienteId) {
      await run(
        "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacoteClienteId, tenant],
      );
    }
    return { ok: false, error: "Este horário já está ocupado para a profissional." };
  }
  const bookingId = Number(res.lastInsertRowid);
  return {
    ok: true,
    bookingId,
    identifier,
    clienteId: cliente.id,
    creditoOrigem,
    total,
    sinalValor,
    sinalPix,
    pixPayload,
  };
}

/** Cancela um agendamento e devolve o crédito no pacote de onde ele saiu. */
export async function cancelBooking(tenant: string, bookingId: number): Promise<boolean> {
  const booking = await get<{
    id: number; status: string; credito_origem: string; cliente_id: number; pacote_cliente_id: number;
  }>(
    "SELECT id, status, credito_origem, cliente_id, pacote_cliente_id FROM agendamentos WHERE id = ? AND tenant_id = ?",
    [bookingId, tenant],
  );
  if (!booking || booking.status === "concluido" || booking.status === "cancelado") return false;
  // Só um cancelamento muda o status: dois ao mesmo tempo não devolvem dois créditos.
  const mudou = await run(
    `UPDATE agendamentos SET status = 'cancelado', updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND status NOT IN ('concluido', 'cancelado')`,
    [bookingId, tenant],
  );
  if (!mudou.changes) return false;
  if (booking.credito_origem === "pacote") {
    // Agendamento antigo (sem pacote_cliente_id): o pacote mais recente, como antes.
    const pacote = booking.pacote_cliente_id
      ? await get<{ id: number }>(
          "SELECT id FROM pacotes_clientes WHERE id = ? AND tenant_id = ? AND cliente_id = ?",
          [booking.pacote_cliente_id, tenant, booking.cliente_id],
        )
      : await get<{ id: number }>(
          `SELECT id FROM pacotes_clientes WHERE tenant_id = ? AND cliente_id = ?
           ORDER BY comprado_em DESC, id DESC LIMIT 1`,
          [tenant, booking.cliente_id],
        );
    if (pacote) {
      await run(
        "UPDATE pacotes_clientes SET creditos_restantes = creditos_restantes + 1 WHERE id = ? AND tenant_id = ?",
        [pacote.id, tenant],
      );
    }
  }
  return true;
}
