/**
 * Rotas da dona — painel, PIN, agendamentos, cadastros, pacotes,
 * anamnese e caixa.
 *
 * O PIN (setup/login/status) é público por necessidade; o resto passa
 * pela guarda do index.ts e exige o token da dona da própria clínica.
 * O login por PIN tem limite de tentativas por tenant e por IP.
 *
 * LGPD (anamnese é dado de saúde, art. 11): a anamnese só é gravada com o
 * consentimento da cliente registrado (data/hora, versão e origem), e a
 * dona atende os direitos do titular (art. 18): exporta todos os dados de
 * uma cliente em JSON e exclui a cliente com tudo o que é dela.
 */
import { Hono, type Context } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner, requireOwnerStrict, setupOwnerPin, loginOwnerPin, ownerHasPin, definirPinDaDona, pedidoDoSuporte } from "../lib/auth.ts";
import { LIMITE_CONTA, LIMITE_IP, ipDoPedido, tentar, limparTentativas, mensagemBloqueio } from "../core/limite.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";
import { createBooking, cancelBooking, TERMO_VERSAO } from "../lib/create-booking.ts";
import {
  getBooking, listBookingsForDate, caixaDoDia, resumoDoDia,
  canTransition, calcularComissao,
} from "../lib/bookings.ts";
import { carregarAgendamentoFila, gerarFilaParaAgendamento, cancelarFilaPendente } from "../lib/lembretes.ts";
import { ensureSeeded } from "../seed.ts";
import { exigirRecurso, registrarConclusao } from "../lib/plano.ts";

export const ownerRoutes = new Hono();

// Venda no balcão e controle de estoque são do plano pago; a lista de
// produtos (GET) segue liberada para leitura em qualquer plano.
ownerRoutes.on(["POST", "PUT", "DELETE"], ["/api/owner/produtos", "/api/owner/produtos/*"], exigirRecurso("produtos"));
ownerRoutes.post("/api/owner/agendamentos/:id/produtos", exigirRecurso("produtos"));

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

async function guard(c: Parameters<typeof requireOwner>[0]) {
  const owner = await requireOwner(c);
  if (!owner) return null;
  return owner;
}

/* ---------- PIN da dona ---------- */

// Sem token, o setup só cria o primeiro PIN do piloto (`default`), e só com
// o segredo do suporte (header `x-facin-suporte`); sem ele, 404. Logada, a
// clínica cria ou troca o PIN em POST /api/owner/pin, com a senha da dona.
ownerRoutes.post("/api/owner/setup", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string; senha?: string; pin_atual?: string } | null;
  const pin = String(body?.pin ?? "");
  if (await requireOwner(c as never)) return trocarPin(c, tenant, pin, body ?? {});
  const doSuporte = pedidoDoSuporte(c as never);
  if (!doSuporte && tenant === "default") return c.json({ error: "Clínica não encontrada." }, 404);
  if (await ownerHasPin(c, tenant)) {
    return c.json({ error: "PIN já criado para esta clínica — entre com o PIN." }, 409);
  }
  const result = await setupOwnerPin(c, tenant, pin, doSuporte);
  if (!result.ok) {
    if (result.status === 409) return c.json({ error: "Entre com a conta da clínica para criar o PIN." }, 401);
    return c.json({ error: result.error }, result.status ?? 400);
  }
  return c.json({ ok: true });
});

/**
 * Criar ou trocar o PIN, logada: PIN novo de 6 a 8 dígitos e a senha da
 * conta da dona (ou, sem conta, o PIN atual). Um acesso da equipe não sabe
 * a senha da dona e não cria nem troca o PIN. Troca o segredo da clínica:
 * os outros tokens caem; quem trocou recebe um token novo.
 */
async function trocarPin(
  c: Context, tenant: string, pinNovo: string, prova: { senha?: string; pin_atual?: string },
) {
  // A senha da dona (ou o PIN atual) é conferida aqui: conta como tentativa de login.
  const chaveConta = `pin:${tenant}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await definirPinDaDona(tenant, pinNovo, { senha: prova.senha, pinAtual: prova.pin_atual });
  if (!result.ok) return c.json({ error: result.error }, result.status ?? 400);
  await limparTentativas(chaveConta);
  return c.json({ ok: true, token: result.token });
}

ownerRoutes.post("/api/owner/pin", async (c) => {
  if (!(await guard(c as never))) return c.json({ error: "Login necessário." }, 401);
  const body = await c.req.json().catch(() => null) as { pin_novo?: string; senha?: string; pin_atual?: string } | null;
  return trocarPin(c, tenantId(c as never), String(body?.pin_novo ?? ""), body ?? {});
});

ownerRoutes.post("/api/owner/login", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { pin?: string } | null;
  // Clínica sem PIN: 401 sem gravar tentativa (um ?tenant= inventado não
  // cria linha em tentativas_login). /api/owner/status já diz quem tem PIN.
  if (!(await ownerHasPin(c, tenant))) return c.json({ error: "Nenhum PIN criado para esta clínica." }, 401);
  // Conta a tentativa ANTES de conferir: rajada em paralelo não passa do limite.
  const chaveConta = `pin:${tenant}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const result = await loginOwnerPin(c, tenant, String(body?.pin ?? ""));
  if (!result.ok) return c.json({ error: result.error }, 401);
  await limparTentativas(chaveConta);
  return c.json({ ok: true, token: result.token, tenant });
});

ownerRoutes.get("/api/owner/status", async (c) => {
  const tenant = tenantId(c);
  const hasPin = await ownerHasPin(c, tenant);
  return c.json({ tenant, hasPin });
});

ownerRoutes.get("/api/owner/me", async (c) => {
  const owner = await requireOwnerStrict(c);
  if (!owner) return c.json({ error: "Login necessário." }, 401);
  return c.json({ tenant: owner.tenant, iss: owner.iss ?? null });
});

/* ---------- Resumo e caixa ---------- */

ownerRoutes.get("/api/owner/resumo", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const resumo = await resumoDoDia(tenant, data);
  const settings = await getSettings(tenant);
  return c.json({ ...resumo, shopName: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) });
});

ownerRoutes.get("/api/owner/caixa", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const data = c.req.query("data") ?? todayISO();
  const caixa = await caixaDoDia(tenant, data);
  return c.json(caixa);
});

/* ---------- Agendamentos ---------- */

ownerRoutes.get("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const data = c.req.query("data");
  const status = c.req.query("status");
  const clienteId = Number(c.req.query("cliente_id") ?? 0);
  let rows;
  if (data) {
    rows = await listBookingsForDate(tenant, data);
  } else if (clienteId > 0) {
    rows = await query(
      `SELECT b.*, c.name as cliente_name, c.phone as cliente_phone,
              s.name as procedimento_name, st.name as profissional_name
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
       LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? AND b.cliente_id = ?
       ORDER BY b.scheduled_date DESC, b.start_time DESC`,
      [tenant, clienteId],
    );
  } else {
    rows = await query(
      `SELECT b.*, c.name as cliente_name, c.phone as cliente_phone,
              s.name as procedimento_name, st.name as profissional_name
       FROM agendamentos b LEFT JOIN clientes c ON c.id = b.cliente_id AND c.tenant_id = b.tenant_id
       LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
       LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
       WHERE b.tenant_id = ?
       ORDER BY b.scheduled_date DESC, b.start_time DESC LIMIT 200`,
      [tenant],
    );
  }
  if (status) rows = rows.filter((r: { status: string }) => r.status === status);
  return c.json({ agendamentos: rows });
});

ownerRoutes.get("/api/owner/agendamentos/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const booking = await getBooking(tenant, Number(c.req.param("id")));
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const produtos = await query(
    `SELECT ap.*, p.name as produto_name FROM agendamento_produtos ap
     LEFT JOIN produtos p ON p.id = ap.produto_id AND p.tenant_id = ap.tenant_id WHERE ap.tenant_id = ? AND ap.agendamento_id = ?`,
    [tenant, booking.id],
  );
  return c.json({ ...booking, produtos });
});

ownerRoutes.post("/api/owner/agendamentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  await ensureSeeded();
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as {
    nome?: string; telefone?: string; email?: string; procedimento_id?: number;
    profissional_id?: number; data?: string; hora?: string; observacoes?: string;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const result = await createBooking(
    {
      tenant,
      nome: body.nome ?? "",
      telefone: body.telefone ?? "",
      email: body.email ?? "",
      procedimentoId: Number(body.procedimento_id ?? 0),
      profissionalId: Number(body.profissional_id ?? 0),
      data: String(body.data ?? ""),
      hora: String(body.hora ?? ""),
      observacoes: body.observacoes ?? "",
      // O termo é da cliente: o painel nunca marca como aceito por ela.
      termoAceito: false,
      origem: "painel",
    },
    (c.env ?? {}) as Record<string, unknown>,
  );
  if (!result.ok) {
    if (result.codigo === "limite_plano") return c.json({ error: result.error, codigo: result.codigo }, 402);
    return c.json({ error: result.error }, 400);
  }
  const settings = await getSettings(tenant);
  const shopName = await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined);
  const apt = await carregarAgendamentoFila(tenant, result.bookingId!);
  if (apt) await gerarFilaParaAgendamento(tenant, shopName, apt, settings.lembrete_janelas);
  return c.json({ ok: true, identifier: result.identifier }, 201);
});

ownerRoutes.patch("/api/owner/agendamentos/:id/status", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { status?: string; forma_pagamento?: string } | null;
  const to = String(body?.status ?? "");
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (!canTransition(booking.status, to)) {
    return c.json({ error: `Não dá para mudar de ${booking.status} para ${to}.` }, 400);
  }
  if (to === "concluido") {
    const forma = String(body?.forma_pagamento ?? "").trim();
    if (!forma) return c.json({ error: "Informe a forma de pagamento para concluir." }, 400);
    const profissional = await get<{ comissao_percent: number }>(
      "SELECT comissao_percent FROM profissionais WHERE id = ? AND tenant_id = ?",
      [booking.profissional_id, tenant],
    );
    const comissao = calcularComissao(booking.total, profissional?.comissao_percent ?? 0);
    await run(
      "UPDATE agendamentos SET status = 'concluido', forma_pagamento = ?, comissao_valor = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      [forma, comissao, id, tenant],
    );
    await registrarConclusao(tenant, id);
    await cancelarFilaPendente(tenant, id);
  } else if (to === "cancelado") {
    await cancelBooking(tenant, id);
    await cancelarFilaPendente(tenant, id);
  } else {
    await run(
      "UPDATE agendamentos SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      [to, id, tenant],
    );
  }
  const updated = await getBooking(tenant, id);
  return c.json({ ok: true, booking: updated });
});

ownerRoutes.post("/api/owner/agendamentos/:id/sinal-confirmado", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  if (booking.sinal_status !== "pendente") {
    return c.json({ error: "Este agendamento não tem sinal pendente." }, 400);
  }
  await run(
    "UPDATE agendamentos SET sinal_status = 'confirmado', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [id, tenant],
  );
  return c.json({ ok: true });
});

ownerRoutes.patch("/api/owner/agendamentos/:id/atendimento", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    produtos_usados?: string; observacoes?: string;
  } | null;
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const produtosUsados = body?.produtos_usados !== undefined ? String(body.produtos_usados) : booking.produtos_usados;
  const observacoes = body?.observacoes !== undefined ? String(body.observacoes) : booking.observacoes;
  await run(
    "UPDATE agendamentos SET produtos_usados = ?, observacoes = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [produtosUsados, observacoes, id, tenant],
  );
  return c.json({ ok: true, booking: await getBooking(tenant, id) });
});

ownerRoutes.post("/api/owner/agendamentos/:id/produtos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    produto_id?: number; quantidade?: number; forma_pagamento?: string;
  } | null;
  const produtoId = Number(body?.produto_id ?? 0);
  const quantidade = Number(body?.quantidade ?? 1);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!Number.isInteger(produtoId) || produtoId <= 0) return c.json({ error: "Escolha o produto." }, 400);
  if (!Number.isInteger(quantidade) || quantidade <= 0) return c.json({ error: "Quantidade inválida." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const booking = await getBooking(tenant, id);
  if (!booking) return c.json({ error: "Agendamento não encontrado." }, 404);
  const produto = await get<{ id: number; price: number; stock: number }>(
    "SELECT id, price, stock FROM produtos WHERE id = ? AND tenant_id = ?", [produtoId, tenant],
  );
  if (!produto) return c.json({ error: "Produto não encontrado." }, 404);
  if (produto.stock < quantidade) return c.json({ error: "Estoque insuficiente." }, 409);
  await run(
    "UPDATE produtos SET stock = stock - ? WHERE id = ? AND tenant_id = ?",
    [quantidade, produtoId, tenant],
  );
  await run(
    "INSERT INTO agendamento_produtos (tenant_id, agendamento_id, produto_id, quantidade, preco_unitario, forma_pagamento) VALUES (?, ?, ?, ?, ?, ?)",
    [tenant, id, produtoId, quantidade, produto.price, forma],
  );
  return c.json({ ok: true }, 201);
});

/* ---------- Cadastros ---------- */

function crud(table: string, cols: string[], required: string[], defaults: Record<string, unknown> = {}) {
  const r = new Hono();
  r.get("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    await ensureSeeded();
    const tenant = tenantId(c);
    const rows = await query(`SELECT * FROM ${table} WHERE tenant_id = ? ORDER BY id`, [tenant]);
    return c.json({ [table]: rows });
  });
  r.post("/", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    for (const col of required) {
      if (body[col] === undefined || body[col] === null || String(body[col]).trim() === "") {
        return c.json({ error: `Informe ${col}.` }, 400);
      }
    }
    const values = cols.map((col) => body[col] ?? defaults[col] ?? null);
    const res = await run(
      `INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`,
      [tenant, ...values],
    );
    return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
  });
  r.put("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return c.json({ error: "Dados inválidos." }, 400);
    const sets = cols.filter((col) => body[col] !== undefined).map((col) => `${col} = ?`);
    if (sets.length === 0) return c.json({ error: "Nada para atualizar." }, 400);
    const values = cols.filter((col) => body[col] !== undefined).map((col) => body[col]);
    await run(
      `UPDATE ${table} SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      [...values, Number(c.req.param("id")), tenant],
    );
    return c.json({ ok: true });
  });
  r.delete("/:id", async (c) => {
    if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
    const tenant = tenantId(c);
    await run(`DELETE FROM ${table} WHERE id = ? AND tenant_id = ?`, [Number(c.req.param("id")), tenant]);
    return c.json({ ok: true });
  });
  return r;
}

// A anamnese não passa pelo cadastro genérico: só por PUT .../anamnese,
// que exige o consentimento. A exclusão também não: DELETE abaixo apaga
// a cliente com tudo o que é dela.
ownerRoutes.delete("/api/owner/clientes/:id", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const cliente = await get<{ id: number }>(
    "SELECT id FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant],
  );
  if (!cliente) return c.json({ error: "Cliente não encontrada." }, 404);
  await excluirCliente(tenant, clienteId);
  return c.json({ ok: true });
});
ownerRoutes.route(
  "/api/owner/clientes",
  crud(
    "clientes",
    ["name", "email", "phone", "nao_receber_whatsapp"],
    ["name", "phone"],
    { email: "", nao_receber_whatsapp: 0 },
  ),
);
ownerRoutes.route(
  "/api/owner/profissionais",
  crud(
    "profissionais",
    ["name", "email", "title", "color", "comissao_percent"],
    ["name"],
    { email: "", title: "", color: "#12663D", comissao_percent: 0 },
  ),
);
ownerRoutes.route(
  "/api/owner/procedimentos",
  crud(
    "procedimentos",
    ["name", "description", "duration", "price", "color", "category", "ativo"],
    ["name"],
    { description: "", color: "#12663D", category: "estetica", ativo: 1 },
  ),
);
ownerRoutes.route(
  "/api/owner/pacotes",
  crud(
    "pacotes",
    ["nome", "sessoes_inclusas", "preco", "validade_dias", "ativo"],
    ["nome"],
    { preco: 0, validade_dias: 30, ativo: 1 },
  ),
);
ownerRoutes.route(
  "/api/owner/produtos",
  crud(
    "produtos",
    ["name", "brand", "category", "price", "cost", "stock"],
    ["name"],
    { brand: "", category: "", price: 0, cost: 0, stock: 0 },
  ),
);

/* ---------- Anamnese e ficha da cliente ---------- */

ownerRoutes.get("/api/owner/clientes/:id/ficha", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const cliente = await get(
    "SELECT * FROM clientes WHERE id = ? AND tenant_id = ?",
    [clienteId, tenant],
  );
  if (!cliente) return c.json({ error: "Cliente não encontrada." }, 404);
  const historico = await query(
    `SELECT b.*, s.name as procedimento_name, st.name as profissional_name
     FROM agendamentos b
     LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
     LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.cliente_id = ?
     ORDER BY b.scheduled_date DESC, b.start_time DESC`,
    [tenant, clienteId],
  );
  const pacotes = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_clientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.cliente_id = ? ORDER BY pa.comprado_em DESC`,
    [tenant, clienteId],
  );
  return c.json({ cliente, historico, pacotes });
});

ownerRoutes.put("/api/owner/clientes/:id/anamnese", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as {
    anamnese_alergias?: string;
    anamnese_acido_remedio?: string;
    anamnese_gestacao?: string;
    anamnese_procedimento_anterior?: string;
    anamnese_observacoes?: string;
    /** A dona confirma que a cliente consentiu, na clínica, com o uso dos dados de saúde. */
    consentimento_cliente?: boolean;
  } | null;
  if (!body) return c.json({ error: "Dados inválidos." }, 400);
  const cliente = await get<{ id: number; consentimento_em: string }>(
    "SELECT id, consentimento_em FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant],
  );
  if (!cliente) return c.json({ error: "Cliente não encontrada." }, 404);
  const temDado = [
    body.anamnese_alergias, body.anamnese_acido_remedio, body.anamnese_gestacao,
    body.anamnese_procedimento_anterior, body.anamnese_observacoes,
  ].some((v) => String(v ?? "").trim() !== "");
  if (!cliente.consentimento_em && temDado) {
    if (body.consentimento_cliente !== true) {
      return c.json({
        error: "Registre antes o consentimento da cliente para guardar dados de saúde (LGPD art. 11).",
        codigo: "sem_consentimento",
      }, 409);
    }
    await run(
      `UPDATE clientes SET consentimento_em = datetime('now'), consentimento_versao = ?, consentimento_origem = 'painel'
       WHERE id = ? AND tenant_id = ? AND consentimento_em = ''`,
      [TERMO_VERSAO, clienteId, tenant],
    );
  }
  await run(
    `UPDATE clientes SET
       anamnese_alergias = ?, anamnese_acido_remedio = ?, anamnese_gestacao = ?,
       anamnese_procedimento_anterior = ?, anamnese_observacoes = ?,
       updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    [
      String(body.anamnese_alergias ?? ""),
      String(body.anamnese_acido_remedio ?? ""),
      String(body.anamnese_gestacao ?? ""),
      String(body.anamnese_procedimento_anterior ?? ""),
      String(body.anamnese_observacoes ?? ""),
      clienteId, tenant,
    ],
  );
  const updated = await get("SELECT * FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  return c.json({ ok: true, cliente: updated });
});

/* ---------- Pacotes da cliente ---------- */

ownerRoutes.post("/api/owner/clientes/:id/pacote", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { pacote_id?: number; forma_pagamento?: string } | null;
  const pacoteId = Number(body?.pacote_id ?? 0);
  const forma = String(body?.forma_pagamento ?? "").trim();
  if (!Number.isInteger(pacoteId) || pacoteId <= 0) return c.json({ error: "Escolha o pacote." }, 400);
  if (!forma) return c.json({ error: "Informe a forma de pagamento." }, 400);
  const cliente = await get<{ id: number }>("SELECT id FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  if (!cliente) return c.json({ error: "Cliente não encontrada." }, 404);
  const pacote = await get<{ id: number; sessoes_inclusas: number; validade_dias: number }>(
    "SELECT id, sessoes_inclusas, validade_dias FROM pacotes WHERE id = ? AND tenant_id = ?", [pacoteId, tenant],
  );
  if (!pacote) return c.json({ error: "Pacote não encontrado." }, 404);
  const hoje = todayISO();
  const valido = new Date(Date.now() + pacote.validade_dias * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await run(
    "INSERT INTO pacotes_clientes (tenant_id, cliente_id, pacote_id, creditos_restantes, comprado_em, valido_ate, forma_pagamento) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [tenant, clienteId, pacoteId, pacote.sessoes_inclusas, hoje, valido, forma],
  );
  return c.json({ ok: true }, 201);
});

ownerRoutes.get("/api/owner/clientes/:id/pacotes", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_clientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.cliente_id = ? ORDER BY pa.comprado_em DESC`,
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ pacotes: rows });
});

ownerRoutes.post("/api/owner/clientes/:id/opt-out", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { nao_receber_whatsapp?: boolean } | null;
  await run(
    "UPDATE clientes SET nao_receber_whatsapp = ? WHERE id = ? AND tenant_id = ?",
    [body?.nao_receber_whatsapp ? 1 : 0, clienteId, tenant],
  );
  return c.json({ ok: true });
});

/* ---------- Vínculo profissional × procedimento ---------- */

ownerRoutes.get("/api/owner/profissionais/:id/procedimentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const rows = await query(
    `SELECT pr.* FROM procedimentos pr
     JOIN profissional_procedimentos pp ON pp.procedimento_id = pr.id AND pp.tenant_id = pr.tenant_id
     WHERE pp.tenant_id = ? AND pp.profissional_id = ? ORDER BY pr.name`,
    [tenant, Number(c.req.param("id"))],
  );
  return c.json({ procedimentos: rows });
});

ownerRoutes.put("/api/owner/profissionais/:id/procedimentos", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const profissionalId = Number(c.req.param("id"));
  const body = await c.req.json().catch(() => null) as { procedimento_ids?: number[] } | null;
  const ids = Array.isArray(body?.procedimento_ids) ? body!.procedimento_ids.map(Number) : [];
  const profissional = await get<{ id: number }>(
    "SELECT id FROM profissionais WHERE id = ? AND tenant_id = ?", [profissionalId, tenant],
  );
  if (!profissional) return c.json({ error: "Profissional não encontrada." }, 404);
  await run(
    "DELETE FROM profissional_procedimentos WHERE tenant_id = ? AND profissional_id = ?",
    [tenant, profissionalId],
  );
  for (const procedimentoId of ids) {
    if (!Number.isInteger(procedimentoId) || procedimentoId <= 0) continue;
    // Só procedimento desta clínica: id de outra clínica é ignorado.
    const proc = await get<{ id: number }>(
      "SELECT id FROM procedimentos WHERE id = ? AND tenant_id = ?", [procedimentoId, tenant],
    );
    if (!proc) continue;
    await run(
      "INSERT OR IGNORE INTO profissional_procedimentos (tenant_id, profissional_id, procedimento_id) VALUES (?, ?, ?)",
      [tenant, profissionalId, procedimentoId],
    );
  }
  return c.json({ ok: true });
});

/* ---------- Direitos do titular (LGPD): exportar e excluir ---------- */

/**
 * Apaga a cliente e TUDO o que é dela nesta clínica: agendamentos (com
 * observações e produtos usados), produtos vendidos nesses agendamentos,
 * lembretes e mensagens na fila, envios de mensagem e pacotes. O uso do
 * mês (uso_mensal) fica: é só um contador, sem dado pessoal, e não pode
 * zerar o limite do plano.
 */
async function excluirCliente(tenant: string, clienteId: number): Promise<void> {
  const deAgendamentos = "(SELECT id FROM agendamentos WHERE tenant_id = ? AND cliente_id = ?)";
  await run(`DELETE FROM lembretes_fila WHERE tenant_id = ? AND agendamento_id IN ${deAgendamentos}`, [tenant, tenant, clienteId]);
  await run(`DELETE FROM agendamento_produtos WHERE tenant_id = ? AND agendamento_id IN ${deAgendamentos}`, [tenant, tenant, clienteId]);
  await run("DELETE FROM mensagem_envios WHERE tenant_id = ? AND cliente_id = ?", [tenant, clienteId]);
  await run("DELETE FROM pacotes_clientes WHERE tenant_id = ? AND cliente_id = ?", [tenant, clienteId]);
  await run("DELETE FROM agendamentos WHERE tenant_id = ? AND cliente_id = ?", [tenant, clienteId]);
  await run("DELETE FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
}

/**
 * Todos os dados de UMA cliente desta clínica num JSON para baixar:
 * cadastro e anamnese (com o consentimento), agendamentos (com o termo de
 * cada um), produtos, pacotes, mensagens e lembretes. É o que a dona
 * entrega quando a titular pede acesso ou portabilidade.
 */
ownerRoutes.get("/api/owner/clientes/:id/exportar", async (c) => {
  if (!(await guard(c))) return c.json({ error: "Login necessário." }, 401);
  const tenant = tenantId(c);
  const clienteId = Number(c.req.param("id"));
  const cliente = await get<{ id: number }>("SELECT * FROM clientes WHERE id = ? AND tenant_id = ?", [clienteId, tenant]);
  if (!cliente) return c.json({ error: "Cliente não encontrada." }, 404);
  const agendamentos = await query(
    `SELECT b.*, s.name as procedimento_name, st.name as profissional_name
     FROM agendamentos b
     LEFT JOIN procedimentos s ON s.id = b.procedimento_id AND s.tenant_id = b.tenant_id
     LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.cliente_id = ? ORDER BY b.scheduled_date, b.start_time`,
    [tenant, clienteId],
  );
  const produtos = await query(
    `SELECT ap.*, p.name as produto_name FROM agendamento_produtos ap
     JOIN agendamentos a ON a.id = ap.agendamento_id AND a.tenant_id = ap.tenant_id
     LEFT JOIN produtos p ON p.id = ap.produto_id AND p.tenant_id = ap.tenant_id
     WHERE ap.tenant_id = ? AND a.cliente_id = ? ORDER BY ap.id`,
    [tenant, clienteId],
  );
  const pacotes = await query(
    `SELECT pa.*, p.nome as pacote_nome FROM pacotes_clientes pa
     LEFT JOIN pacotes p ON p.id = pa.pacote_id AND p.tenant_id = pa.tenant_id
     WHERE pa.tenant_id = ? AND pa.cliente_id = ? ORDER BY pa.comprado_em, pa.id`,
    [tenant, clienteId],
  );
  const mensagens = await query(
    `SELECT e.id, e.status, e.enviado_em, e.created_at, m.titulo, m.mensagem
     FROM mensagem_envios e
     LEFT JOIN mensagens_agendadas m ON m.id = e.mensagem_id AND m.tenant_id = e.tenant_id
     WHERE e.tenant_id = ? AND e.cliente_id = ? ORDER BY e.id`,
    [tenant, clienteId],
  );
  const lembretes = await query(
    `SELECT f.* FROM lembretes_fila f
     JOIN agendamentos a ON a.id = f.agendamento_id AND a.tenant_id = f.tenant_id
     WHERE f.tenant_id = ? AND a.cliente_id = ? ORDER BY f.id`,
    [tenant, clienteId],
  );
  const settings = await getSettings(tenant);
  const dados = {
    exportado_em: new Date().toISOString(),
    controladora: await nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined),
    operadora: "facin.app",
    cliente,
    agendamentos,
    produtos,
    pacotes,
    mensagens,
    lembretes,
  };
  return new Response(JSON.stringify(dados, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="cliente-${cliente.id}.json"`,
      "cache-control": "no-store",
    },
  });
});
