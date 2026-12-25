/**
 * Rotas públicas — agendamento de procedimentos, sem login.
 *
 * Tudo aqui é público por natureza: procedimentos, profissionais, horários,
 * pacotes e o agendamento em si. O tenant vem de `?tenant=` (vitrine) ou
 * do host. Nada aqui toca dado da dona.
 *
 * Dado de saúde (anamnese), observações, telefone e valores da cliente
 * NUNCA saem por aqui: quem sabe o código E o telefone vê data, hora,
 * procedimento, profissional e status (`agendamentoPublico`). Não existe
 * mais lista de agendamentos só pelo telefone (dava o histórico de
 * procedimentos e os códigos para cancelar/remarcar).
 *
 * Limites (core/limite.ts): agendar, 30 por hora por IP e clínica
 * (LIMITE_PUBLICO), contados só depois de o pedido passar na validação
 * (erro de formulário ou horário ocupado não pesam); consultar, cancelar e
 * remarcar, 20 em 15 min por IP e clínica (LIMITE_CONSULTA). Nenhum dos dois
 * dobra, e não há teto da clínica inteira (de fora, ninguém trava a agenda).
 * Clínica que não existe: 404 antes de qualquer coisa.
 *
 * Código do agendamento: só o formato novo, com sufixo aleatório
 * (`AGD-123-K7Q2MX`, lib/identifiers.ts). Os `AGD-N` antigos eram
 * sequenciais e adivinháveis: por aqui, a cliente é orientada a falar com a
 * clínica; a dona continua vendo e gerindo todos no painel.
 *
 * A agenda pública nunca gasta crédito de pacote: quem sabe o telefone da
 * cliente não usa o pacote dela. A dona aplica o crédito no painel.
 */
import { Hono, type Context } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { getSettings, horarioDoDia, isFolga, nomeDaLoja, pixDaLoja } from "../lib/settings.ts";
import { createBooking, cancelBooking } from "../lib/create-booking.ts";
import {
  getBookingByIdentifier,
  profissionalOcupada, endTimeFromDuration, type BookingRow,
} from "../lib/bookings.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, limparFilaPendente } from "../lib/lembretes.ts";
import { digitsOnly, isValidPhoneBR, isValidDateBR, isValidTimeBR, minutesToTime } from "../../shared/format.ts";
import { ensureSeeded } from "../seed.ts";
import { codigoPublicoValido } from "../lib/identifiers.ts";
import { temRecurso } from "../lib/plano.ts";
import { DEFAULT_TENANT } from "../lib/tenancy.ts";
import {
  LIMITE_PUBLICO, LIMITE_CONSULTA, ipDoPedido, tentar, mensagemBloqueio,
} from "../core/limite.ts";

export const publicRoutes = new Hono();

/** A clínica existe? O piloto `default` sempre; as outras, com linha em `tenants`. */
export async function clinicaExiste(tenant: string): Promise<boolean> {
  if (tenant === DEFAULT_TENANT) return true;
  const row = await get("SELECT 1 AS n FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  return !!row;
}

// Clínica inventada (?tenant=qualquer): 404 antes de ler plano, uso,
// thelinkpays ou criar qualquer linha.
publicRoutes.use("/api/public/*", async (c, next) => {
  if (!(await clinicaExiste(tenantId(c)))) return c.json({ error: "Clínica não encontrada." }, 404);
  await next();
});

/** Consultar/cancelar/remarcar por código: 20 em 15 min por IP e clínica. 0 = pode seguir. */
async function limiteConsulta(c: Context): Promise<number> {
  return tentar([[`consulta:${tenantId(c as never)}:${ipDoPedido(c)}`, LIMITE_CONSULTA]]);
}

const MSG_CODIGO_ANTIGO = "Este código de agendamento é do formato antigo e não pode ser consultado por aqui. Para consultar, cancelar ou remarcar, fale com a clínica.";

/** Código do pedido, em maiúsculas; null quando é do formato antigo (ou inválido). */
function codigoDoPedido(c: { req: { param: (k: string) => string } }): string | null {
  const codigo = String(c.req.param("id") ?? "").trim().toUpperCase();
  return codigoPublicoValido(codigo) ? codigo : null;
}

/** O que uma rota aberta pode mostrar de um agendamento: data, hora,
 * procedimento, profissional, status e o código. Nada de anamnese,
 * observações, telefone, nome ou valores da cliente. */
export function agendamentoPublico(b: BookingRow | null) {
  if (!b) return null;
  const r = b as unknown as Record<string, unknown>;
  return {
    identifier: String(r.identifier ?? ""),
    scheduled_date: String(r.scheduled_date ?? ""),
    start_time: String(r.start_time ?? ""),
    end_time: String(r.end_time ?? ""),
    status: String(r.status ?? ""),
    procedimento_name: String(r.procedimento_name ?? ""),
    profissional_name: String(r.profissional_name ?? ""),
  };
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

publicRoutes.get("/api/public/loja", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  return c.json({
    tenant,
    nome: shopName,
    whatsapp: settings.whatsapp,
    endereco: settings.endereco,
    horarios: settings.horarios,
    pix: {
      configurado: pixDaLoja(settings, tenant, c.env as Record<string, unknown> | undefined, shopName) !== null,
    },
    marca_facin: !(await temRecurso(tenant, "sem_marca")),
  });
});

publicRoutes.get("/api/public/procedimentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT id, name, description, duration, price, color, category FROM procedimentos
     WHERE tenant_id = ? AND COALESCE(ativo, 1) = 1 ORDER BY name`,
    [tenant],
  );
  return c.json({ procedimentos: rows });
});

publicRoutes.get("/api/public/profissionais", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const procedimentoId = Number(c.req.query("procedimento_id") ?? 0);
  let rows: unknown[];
  if (Number.isInteger(procedimentoId) && procedimentoId > 0) {
    rows = await query(
      `SELECT p.id, p.name, p.title, p.color
       FROM profissionais p
       JOIN profissional_procedimentos pp
         ON pp.profissional_id = p.id AND pp.tenant_id = p.tenant_id
       WHERE p.tenant_id = ? AND pp.procedimento_id = ?
       ORDER BY p.name`,
      [tenant, procedimentoId],
    );
  } else {
    rows = await query(
      "SELECT id, name, title, color FROM profissionais WHERE tenant_id = ? ORDER BY name",
      [tenant],
    );
  }
  return c.json({ profissionais: rows });
});

publicRoutes.get("/api/public/pacotes", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const rows = await query(
    "SELECT id, nome, sessoes_inclusas, preco, validade_dias FROM pacotes WHERE tenant_id = ? AND ativo = 1 ORDER BY preco",
    [tenant],
  );
  return c.json({ pacotes: rows });
});

/**
 * Horários livres de um dia, para um procedimento e uma profissional.
 * `profissional_id=0` = qualquer profissional que faça o procedimento.
 * O slot só aparece se o intervalo inteiro (duração do procedimento) estiver
 * livre — sem invadir o atendimento seguinte.
 */
publicRoutes.get("/api/public/disponibilidade", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const procedimentoId = Number(c.req.query("procedimento_id") ?? 0);
  const profissionalId = Number(c.req.query("profissional_id") ?? 0);
  const data = c.req.query("data") ?? "";
  if (!Number.isInteger(procedimentoId) || procedimentoId <= 0) {
    return c.json({ error: "Escolha o procedimento." }, 400);
  }
  if (!isValidDateBR(data)) return c.json({ error: "Data inválida." }, 400);
  const procedimento = await get<{ id: number; name: string; duration: number; price: number }>(
    `SELECT id, name, duration, price FROM procedimentos
     WHERE id = ? AND tenant_id = ? AND COALESCE(ativo, 1) = 1`,
    [procedimentoId, tenant],
  );
  if (!procedimento) return c.json({ error: "Procedimento não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, data);
  if (!dia) return c.json({ procedimento, data, horarios: [] });
  const profissionais = profissionalId > 0
    ? await query<{ id: number; name: string }>(
        `SELECT p.id, p.name FROM profissionais p
         JOIN profissional_procedimentos pp ON pp.profissional_id = p.id AND pp.tenant_id = p.tenant_id
         WHERE p.id = ? AND p.tenant_id = ? AND pp.procedimento_id = ?`,
        [profissionalId, tenant, procedimentoId],
      )
    : await query<{ id: number; name: string }>(
        `SELECT p.id, p.name FROM profissionais p
         JOIN profissional_procedimentos pp ON pp.profissional_id = p.id AND pp.tenant_id = p.tenant_id
         WHERE p.tenant_id = ? AND pp.procedimento_id = ?
         ORDER BY p.name`,
        [tenant, procedimentoId],
      );
  if (profissionais.length === 0) return c.json({ error: "Profissional não encontrada." }, 404);

  // Pré-carrega folgas e agenda do dia (evita N+1 por slot × profissional).
  const weekday = (() => {
    const [y, m, d] = data.split("-").map(Number);
    return new Date(y, m - 1, d, 12).getDay();
  })();
  const folgasRows = await query<{ profissional_id: number }>(
    `SELECT profissional_id FROM folgas_profissional
     WHERE tenant_id = ? AND dia_semana = ? AND profissional_id IN (${profissionais.map(() => "?").join(",")})`,
    [tenant, weekday, ...profissionais.map((p) => p.id)],
  );
  const emFolga = new Set(folgasRows.map((f) => f.profissional_id));
  const agenda = await query<{ profissional_id: number; start_time: string; end_time: string }>(
    `SELECT profissional_id, start_time, end_time FROM agendamentos
     WHERE tenant_id = ? AND scheduled_date = ?
       AND status IN ('agendado', 'confirmado', 'concluido')
       AND profissional_id IN (${profissionais.map(() => "?").join(",")})`,
    [tenant, data, ...profissionais.map((p) => p.id)],
  );
  const porProf = new Map<number, Array<{ start_time: string; end_time: string }>>();
  for (const row of agenda) {
    const list = porProf.get(row.profissional_id) ?? [];
    list.push({ start_time: row.start_time, end_time: row.end_time });
    porProf.set(row.profissional_id, list);
  }

  const now = new Date();
  const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
  const inicioMin = Number(dia.inicio.slice(0, 2)) * 60 + Number(dia.inicio.slice(3, 5));
  const fimMin = Number(dia.fim.slice(0, 2)) * 60 + Number(dia.fim.slice(3, 5));
  const passo = Math.max(15, settings.intervalo_min);
  const horarios: Array<{ hora: string; profissionais: Array<{ id: number; name: string }> }> = [];
  for (let start = inicioMin; start + procedimento.duration <= fimMin; start += passo) {
    const hora = minutesToTime(start);
    const fimHora = endTimeFromDuration(hora, procedimento.duration);
    const [y, m, d] = data.split("-").map(Number);
    const [hh, mm] = hora.split(":").map(Number);
    const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
    if (slot.getTime() - now.getTime() < antecedenciaMs) continue;
    const livres: Array<{ id: number; name: string }> = [];
    for (const prof of profissionais) {
      if (emFolga.has(prof.id)) continue;
      const ocupados = porProf.get(prof.id) ?? [];
      const conflita = ocupados.some((o) => hora < o.end_time && fimHora > o.start_time);
      if (conflita) continue;
      livres.push(prof);
    }
    if (livres.length > 0) horarios.push({ hora, profissionais: livres });
  }
  return c.json({ procedimento, data, horarios });
});

publicRoutes.post("/api/public/agendamentos", async (c) => {
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; procedimento_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
    termo_aceito?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  let profissionalId = Number(body.profissional_id ?? 0);
  const procedimentoId = Number(body.procedimento_id ?? 0);
  const data = String(body.data ?? "");
  const hora = String(body.hora ?? "");
  if (profissionalId === 0) {
    const procedimento = await get<{ duration: number }>(
      "SELECT duration FROM procedimentos WHERE id = ? AND tenant_id = ?",
      [procedimentoId, tenant],
    );
    if (!procedimento) return c.json({ error: "Escolha o procedimento." }, 400);
    const fimHora = endTimeFromDuration(hora, procedimento.duration);
    const profissionais = await query<{ id: number }>(
      `SELECT p.id FROM profissionais p
       JOIN profissional_procedimentos pp ON pp.profissional_id = p.id AND pp.tenant_id = p.tenant_id
       WHERE p.tenant_id = ? AND pp.procedimento_id = ?
       ORDER BY p.id`,
      [tenant, procedimentoId],
    );
    let escolhido = 0;
    for (const prof of profissionais) {
      if (await isFolga(tenant, prof.id, data)) continue;
      if (await profissionalOcupada(tenant, prof.id, data, hora, fimHora)) continue;
      escolhido = prof.id;
      break;
    }
    if (!escolhido) return c.json({ error: "Sem horário livre neste período." }, 409);
    profissionalId = escolhido;
  }
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      procedimentoId,
      profissionalId,
      data,
      hora,
      observacoes: body.observacoes ?? "",
      termoAceito: body.termo_aceito === true,
      origem: "agendamento_publico",
      // Por IP e clínica, sem teto global da clínica (de fora, ninguém trava
      // a agenda dela). Conta só aqui, com o pedido já validado.
      limite: () => tentar([[`pub:${tenant}:${ipDoPedido(c)}`, LIMITE_PUBLICO]]),
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) {
    if (result.codigo === "limite_plano") return c.json({ error: result.error, codigo: result.codigo }, 402);
    if (result.codigo === "limite") return c.json({ error: result.error }, 429);
    return c.json({ error: result.error }, 400);
  }
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  const booking = await getBookingByIdentifier(tenant, result.identifier!);
  return c.json({
    ok: true,
    identifier: result.identifier,
    total: result.total,
    sinal_valor: result.sinalValor,
    sinal_pix: result.sinalPix ?? "",
    pix_payload: result.pixPayload ?? "",
    booking: agendamentoPublico(booking),
  }, 201);
});

/**
 * Um agendamento pelo código E pelo telefone de quem agendou. Sem lista por
 * telefone: o telefone sozinho não mostra nada.
 */
publicRoutes.get("/api/public/agendamentos/:id", async (c) => {
  const espera = await limiteConsulta(c);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const tenant = tenantId(c);
  const codigo = codigoDoPedido(c);
  if (!codigo) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  const telefone = digitsOnly(c.req.query("telefone") ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  const booking = await getBookingByIdentifier(tenant, codigo);
  if (!booking || digitsOnly(booking.cliente_phone) !== telefone) {
    return c.json({ error: "Agendamento não encontrado." }, 404);
  }
  return c.json({ booking: agendamentoPublico(booking) });
});

publicRoutes.post("/api/public/agendamentos/:id/cancelar", async (c) => {
  const espera = await limiteConsulta(c);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  await ensureSeeded();
  const tenant = tenantId(c);
  const identifier = codigoDoPedido(c);
  if (!identifier) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  const body = await c.req.json().catch(() => null) as { telefone?: string } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  const booking = await getBookingByIdentifier(tenant, identifier);
  if (!booking || digitsOnly(booking.cliente_phone) !== telefone) {
    return c.json({ error: "Agendamento não encontrado." }, 404);
  }
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser cancelado." }, 400);
  }
  await cancelBooking(tenant, booking.id);
  return c.json({ ok: true });
});

publicRoutes.post("/api/public/agendamentos/:id/remarcar", async (c) => {
  const espera = await limiteConsulta(c);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  await ensureSeeded();
  const tenant = tenantId(c);
  const identifier = codigoDoPedido(c);
  if (!identifier) return c.json({ error: MSG_CODIGO_ANTIGO, codigo: "codigo_antigo" }, 400);
  const body = await c.req.json().catch(() => null) as {
    telefone?: string; data?: string; hora?: string; profissional_id?: number;
  } | null;
  const telefone = digitsOnly(body?.telefone ?? "");
  if (!isValidPhoneBR(telefone)) return c.json({ error: "Informe o telefone com DDD." }, 400);
  if (!isValidDateBR(String(body?.data ?? ""))) return c.json({ error: "Data inválida." }, 400);
  const booking = await getBookingByIdentifier(tenant, identifier);
  if (!booking || digitsOnly(booking.cliente_phone) !== telefone) {
    return c.json({ error: "Agendamento não encontrado." }, 404);
  }
  if (booking.status === "concluido" || booking.status === "cancelado") {
    return c.json({ error: "Este agendamento não pode ser remarcado." }, 400);
  }
  const profissionalId = Number(body?.profissional_id ?? booking.profissional_id);
  // A profissional do corpo tem de ser desta clínica e fazer o procedimento.
  const profissional = await get<{ id: number }>(
    `SELECT p.id FROM profissionais p
     JOIN profissional_procedimentos pp ON pp.profissional_id = p.id AND pp.tenant_id = p.tenant_id
     WHERE p.id = ? AND p.tenant_id = ? AND pp.procedimento_id = ?`,
    [profissionalId, tenant, booking.procedimento_id],
  );
  if (!profissional) return c.json({ error: "Profissional não encontrada." }, 400);
  if (!isValidTimeBR(String(body?.hora ?? ""))) return c.json({ error: "Hora inválida." }, 400);
  const procedimento = await get<{ duration: number }>(
    "SELECT duration FROM procedimentos WHERE id = ? AND tenant_id = ?",
    [booking.procedimento_id, tenant],
  );
  if (!procedimento) return c.json({ error: "Procedimento não encontrado." }, 404);
  const settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, String(body!.data));
  if (!dia) return c.json({ error: "A clínica não abre neste dia." }, 400);
  const hora = String(body!.hora ?? "");
  if (hora < dia.inicio || hora >= dia.fim) return c.json({ error: "Horário fora do funcionamento." }, 400);
  const fimHora = endTimeFromDuration(hora, procedimento.duration);
  if (fimHora > dia.fim) return c.json({ error: "O atendimento termina depois do fechamento." }, 400);
  // Mesma regra do agendamento: nada no passado nem sem a antecedência mínima.
  const [ay, am, ad] = String(body!.data).split("-").map(Number);
  const [hh, mm] = hora.split(":").map(Number);
  const slot = new Date(ay, am - 1, ad, hh, mm, 0, 0).getTime();
  if (slot - Date.now() < settings.antecedencia_minima_min * 60 * 1000) {
    return c.json({ error: `Remarque com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` }, 400);
  }
  if (await isFolga(tenant, profissionalId, String(body!.data))) {
    return c.json({ error: "A profissional não atende neste dia." }, 400);
  }
  if (await profissionalOcupada(tenant, profissionalId, String(body!.data), hora, fimHora, booking.id)) {
    return c.json({ error: "Este horário já está ocupado para a profissional." }, 409);
  }
  // Confere o horário livre na mesma instrução que grava: duas remarcações
  // em paralelo para o mesmo horário não entram as duas.
  const mudou = await run(
    `UPDATE agendamentos SET scheduled_date = ?, start_time = ?, end_time = ?, profissional_id = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND status NOT IN ('concluido', 'cancelado')
       AND NOT EXISTS (
         SELECT 1 FROM agendamentos o
         WHERE o.tenant_id = ? AND o.profissional_id = ? AND o.scheduled_date = ? AND o.id <> ?
           AND o.status IN ('agendado', 'confirmado', 'concluido')
           AND o.start_time < ? AND o.end_time > ?
       )`,
    [String(body!.data), hora, fimHora, profissionalId, booking.id, tenant,
      tenant, profissionalId, String(body!.data), booking.id, fimHora, hora],
  );
  if (!mudou.changes) return c.json({ error: "Este horário já está ocupado para a profissional." }, 409);
  await limparFilaPendente(tenant, booking.id);
  const apt = await carregarAgendamentoFila(tenant, booking.id);
  if (apt) {
    await gerarFilaParaAgendamento(
      tenant,
      await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
      apt,
      settings.lembrete_janelas,
    );
  }
  const updated = await getBookingByIdentifier(tenant, identifier);
  return c.json({ ok: true, booking: agendamentoPublico(updated) });
});

publicRoutes.get("/api/public/auth-config", async (c) => {
  const tenant = tenantId(c);
  const settings = await getSettings(tenant);
  return c.json({
    tenant,
    google: typeof (c.env as Record<string, unknown> | undefined)?.GOOGLE_CLIENT_ID === "string"
      && !!(c.env as Record<string, unknown>).GOOGLE_CLIENT_ID,
    emailSenha: true,
    pin: true,
    shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
  });
});

publicRoutes.get("/api/public/tenant", async (c) => {
  const tenant = tenantId(c);
  const row = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?", [tenant],
  ).catch(() => null);
  return c.json({ tenant, nome: row?.nome ?? "", whatsapp: row?.whatsapp ?? "" });
});

void todayISO;
