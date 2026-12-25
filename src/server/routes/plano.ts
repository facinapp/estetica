/**
 * Plano da clínica no painel: estado do plano e uso do mês, relatórios e
 * caixa por período (plano pago) e acessos da equipe ao painel.
 *
 * Tudo aqui vive sob /api/owner/*, então passa pela guarda estrita do
 * index.ts. Toda query filtra pelo tenant do pedido.
 */
import { Hono } from "hono";
import { get, query, run } from "../db.ts";
import { tenantId } from "../lib/tenancy.ts";
import { isValidDateBR } from "../../shared/format.ts";
import { hashPin, generateJwtSecret, signOwnerToken } from "../core/cripto.ts";
import { LIMITE_CONTA, LIMITE_IP, ipDoPedido, tentar, limparTentativas, mensagemBloqueio } from "../core/limite.ts";
import { confirmarDona, contaDaDona } from "../lib/auth.ts";
import { PLANO_CONFIG } from "../lib/plano-config.ts";
import {
  diaReferencia, estadoDoPlano, exigirRecurso, getPlano, limiteUsuarios, respostaRecursoBloqueado,
} from "../lib/plano.ts";

export const planoRoutes = new Hono();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DIA_MS = 24 * 60 * 60 * 1000;
const PERIODO_MAX_DIAS = 366;

const centavos = (v: number) => Math.round((v ?? 0) * 100) / 100;

planoRoutes.get("/api/owner/plano", async (c) => {
  const estado = await estadoDoPlano(tenantId(c));
  return c.json({
    ...estado,
    regras: {
      teto_gratis: PLANO_CONFIG.gratis.tetoAtendimentosMes,
      carencia_horas: PLANO_CONFIG.carenciaHoras,
      usuarios_gratis: PLANO_CONFIG.gratis.usuariosPainel,
      fuso: PLANO_CONFIG.fusoHorario,
      valores: "em_definicao",
    },
  });
});

/** Lê ?de=&ate= (AAAA-MM-DD). Sem parâmetros, usa o mês corrente até hoje. */
function lerPeriodo(c: { req: { query: (k: string) => string | undefined } }):
  { de: string; ate: string } | { error: string } {
  const hoje = diaReferencia();
  const de = c.req.query("de") ?? `${hoje.slice(0, 7)}-01`;
  const ate = c.req.query("ate") ?? hoje;
  if (!isValidDateBR(de) || !isValidDateBR(ate)) return { error: "Período inválido." };
  if (de > ate) return { error: "A data inicial precisa vir antes da final." };
  const dias = (Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / DIA_MS;
  if (dias > PERIODO_MAX_DIAS) return { error: "Escolha um período de até um ano." };
  return { de, ate };
}

planoRoutes.get("/api/owner/relatorios", exigirRecurso("relatorios"), async (c) => {
  const tenant = tenantId(c);
  const periodo = lerPeriodo(c);
  if ("error" in periodo) return c.json({ error: periodo.error }, 400);
  const { de, ate } = periodo;

  const porDia = await query<{ dia: string; atendimentos: number; receita: number }>(
    `SELECT scheduled_date as dia, COUNT(*) as atendimentos, COALESCE(SUM(total), 0) as receita
     FROM agendamentos
     WHERE tenant_id = ? AND status = 'concluido' AND scheduled_date BETWEEN ? AND ?
     GROUP BY scheduled_date ORDER BY scheduled_date`,
    [tenant, de, ate],
  );
  const porProcedimento = await query<{
    procedimento_id: number; nome: string; atendimentos: number; receita: number; minutos: number;
  }>(
    `SELECT b.procedimento_id, COALESCE(p.name, 'Procedimento removido') as nome,
            COUNT(*) as atendimentos, COALESCE(SUM(b.total), 0) as receita,
            COALESCE(SUM(p.duration), 0) as minutos
     FROM agendamentos b
     LEFT JOIN procedimentos p ON p.id = b.procedimento_id AND p.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.status = 'concluido' AND b.scheduled_date BETWEEN ? AND ?
     GROUP BY b.procedimento_id ORDER BY receita DESC`,
    [tenant, de, ate],
  );
  const produtos = await get<{ receita: number; itens: number }>(
    `SELECT COALESCE(SUM(quantidade * preco_unitario), 0) as receita, COALESCE(SUM(quantidade), 0) as itens
     FROM agendamento_produtos
     WHERE tenant_id = ? AND substr(created_at, 1, 10) BETWEEN ? AND ?`,
    [tenant, de, ate],
  );

  const receitaAtendimentos = porDia.reduce((s, d) => s + d.receita, 0);
  const atendimentos = porDia.reduce((s, d) => s + d.atendimentos, 0);
  return c.json({
    de,
    ate,
    totais: {
      receita: centavos(receitaAtendimentos + (produtos?.receita ?? 0)),
      receita_atendimentos: centavos(receitaAtendimentos),
      receita_produtos: centavos(produtos?.receita ?? 0),
      atendimentos,
      ticket_medio: atendimentos > 0 ? centavos(receitaAtendimentos / atendimentos) : 0,
    },
    por_dia: porDia.map((d) => ({ ...d, receita: centavos(d.receita) })),
    por_procedimento: porProcedimento.map((p) => ({
      procedimento_id: p.procedimento_id,
      nome: p.nome,
      atendimentos: p.atendimentos,
      receita: centavos(p.receita),
      receita_por_hora: p.minutos > 0 ? centavos(p.receita / (p.minutos / 60)) : 0,
      participacao: receitaAtendimentos > 0 ? Math.round((p.receita / receitaAtendimentos) * 1000) / 10 : 0,
    })),
  });
});

planoRoutes.get("/api/owner/caixa/periodo", exigirRecurso("caixa_periodo"), async (c) => {
  const tenant = tenantId(c);
  const periodo = lerPeriodo(c);
  if ("error" in periodo) return c.json({ error: periodo.error }, 400);
  const { de, ate } = periodo;

  const concluidos = await query<{
    id: number; scheduled_date: string; start_time: string; total: number; forma_pagamento: string;
    comissao_valor: number; profissional_id: number; profissional_name: string; comissao_percent: number;
    cliente_name: string; procedimento_name: string;
  }>(
    `SELECT b.id, b.scheduled_date, b.start_time, b.total, b.forma_pagamento, b.comissao_valor,
            b.profissional_id, COALESCE(st.name, '') as profissional_name,
            COALESCE(st.comissao_percent, 0) as comissao_percent,
            COALESCE(cl.name, '') as cliente_name, COALESCE(pr.name, '') as procedimento_name
     FROM agendamentos b
     LEFT JOIN profissionais st ON st.id = b.profissional_id AND st.tenant_id = b.tenant_id
     LEFT JOIN clientes cl ON cl.id = b.cliente_id AND cl.tenant_id = b.tenant_id
     LEFT JOIN procedimentos pr ON pr.id = b.procedimento_id AND pr.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.status = 'concluido' AND b.scheduled_date BETWEEN ? AND ?
     ORDER BY b.scheduled_date, b.start_time`,
    [tenant, de, ate],
  );
  const produtos = await query<{ total: number; forma_pagamento: string }>(
    `SELECT (quantidade * preco_unitario) as total, forma_pagamento FROM agendamento_produtos
     WHERE tenant_id = ? AND substr(created_at, 1, 10) BETWEEN ? AND ?`,
    [tenant, de, ate],
  );
  const sinais = await get<{ valor: number }>(
    `SELECT COALESCE(SUM(sinal_valor), 0) as valor FROM agendamentos
     WHERE tenant_id = ? AND sinal_status = 'confirmado' AND scheduled_date BETWEEN ? AND ?`,
    [tenant, de, ate],
  );

  const porForma: Record<string, number> = {};
  type Prof = {
    profissional_id: number; profissional_name: string; comissao_percent: number;
    atendimentos: number; receita: number; comissao: number;
    itens: Array<{ id: number; data: string; hora: string; cliente: string; procedimento: string; total: number; comissao: number }>;
  };
  const profs = new Map<number, Prof>();
  let total = 0;
  for (const r of concluidos) {
    const forma = r.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + r.total;
    total += r.total;
    const p = profs.get(r.profissional_id) ?? {
      profissional_id: r.profissional_id, profissional_name: r.profissional_name,
      comissao_percent: r.comissao_percent, atendimentos: 0, receita: 0, comissao: 0, itens: [],
    };
    p.atendimentos += 1;
    p.receita += r.total;
    p.comissao += r.comissao_valor;
    p.itens.push({
      id: r.id, data: r.scheduled_date, hora: r.start_time, cliente: r.cliente_name,
      procedimento: r.procedimento_name, total: centavos(r.total), comissao: centavos(r.comissao_valor),
    });
    profs.set(r.profissional_id, p);
  }
  for (const r of produtos) {
    const forma = r.forma_pagamento || "não informado";
    porForma[forma] = (porForma[forma] ?? 0) + r.total;
    total += r.total;
  }
  const comissoes = [...profs.values()].sort((a, b) => b.receita - a.receita);
  const comissaoTotal = comissoes.reduce((s, p) => s + p.comissao, 0);
  return c.json({
    de,
    ate,
    total: centavos(total),
    atendimentos: concluidos.length,
    produtos: produtos.length,
    sinais: centavos(sinais?.valor ?? 0),
    comissao_total: centavos(comissaoTotal),
    liquido_apos_comissoes: centavos(total - comissaoTotal),
    por_forma: Object.fromEntries(Object.entries(porForma).map(([k, v]) => [k, centavos(v)])),
    comissao_por_profissional: comissoes.map((p) => ({
      ...p, receita: centavos(p.receita), comissao: centavos(p.comissao),
    })),
  });
});

/* ---------- Acessos da equipe ao painel ---------- */

planoRoutes.get("/api/owner/equipe", async (c) => {
  const tenant = tenantId(c);
  const plano = await getPlano(tenant);
  const contas = await query<{ id: number; email: string; nome: string; created_at: string }>(
    "SELECT id, email, nome, created_at FROM tenant_contas WHERE tenant_id = ? ORDER BY id",
    [tenant],
  );
  const limite = limiteUsuarios(plano);
  return c.json({ contas, usados: contas.length, limite, pode_adicionar: contas.length < limite, plano: plano.plano });
});

planoRoutes.post("/api/owner/equipe", async (c) => {
  const tenant = tenantId(c);
  const body = await c.req.json().catch(() => null) as { nome?: string; email?: string; senha?: string; senha_dona?: string; pin_atual?: string } | null;
  const nome = String(body?.nome ?? "").trim();
  const email = String(body?.email ?? "").trim().toLowerCase();
  const senha = String(body?.senha ?? "");
  const plano = await getPlano(tenant);
  const usados = await get<{ n: number }>("SELECT COUNT(*) as n FROM tenant_contas WHERE tenant_id = ?", [tenant]);
  if (Number(usados?.n ?? 0) >= limiteUsuarios(plano)) {
    if (plano.plano !== "pago") return c.json(respostaRecursoBloqueado("equipe"), 402);
    return c.json({
      error: "Todos os acessos do plano estão em uso. Um acesso extra pode ser incluído pelo suporte do facin.",
      codigo: "limite_acessos",
    }, 402);
  }
  if (nome.length < 2) return c.json({ error: "Informe o nome de quem vai entrar." }, 400);
  if (!EMAIL_RE.test(email)) return c.json({ error: "E-mail inválido." }, 400);
  if (senha.length < 6) return c.json({ error: "A senha precisa de pelo menos 6 caracteres." }, 400);
  // Só a dona cria acesso: um token roubado (ou de alguém da equipe) não
  // abre uma porta permanente para outra pessoa sem a senha dela.
  const chaveConta = `pin:${tenant}`;
  const espera = await tentar([[chaveConta, LIMITE_CONTA], [`ip:${ipDoPedido(c)}`, LIMITE_IP]]);
  if (espera > 0) return c.json({ error: mensagemBloqueio(espera) }, 429);
  const dona = await confirmarDona(tenant, { senha: body?.senha_dona, pinAtual: body?.pin_atual });
  if (!dona.ok) return c.json({ error: dona.error, codigo: "senha_dona" }, dona.status ?? 403);
  await limparTentativas(chaveConta);
  const dupe = await get<{ id: number }>("SELECT id FROM tenant_contas WHERE email = ?", [email]);
  if (dupe) return c.json({ error: "Este e-mail já tem acesso ao facin." }, 409);
  const res = await run(
    "INSERT INTO tenant_contas (tenant_id, email, nome, senha_hash, google_sub) VALUES (?, ?, ?, ?, '')",
    [tenant, email, nome, await hashPin(senha)],
  );
  return c.json({ ok: true, id: Number(res.lastInsertRowid) }, 201);
});

planoRoutes.delete("/api/owner/equipe/:id", async (c) => {
  const tenant = tenantId(c);
  const id = Number(c.req.param("id"));
  const conta = await get<{ id: number }>("SELECT id FROM tenant_contas WHERE id = ? AND tenant_id = ?", [id, tenant]);
  if (!conta) return c.json({ error: "Acesso não encontrado." }, 404);
  // A conta da dona (a do cadastro) não sai pelo painel: um acesso da
  // equipe não tira a dona da própria clínica.
  if ((await contaDaDona(tenant))?.id === conta.id) {
    return c.json({ error: "A conta da dona não pode ser removida por aqui. Fale com o suporte." }, 403);
  }
  const total = await get<{ n: number }>("SELECT COUNT(*) as n FROM tenant_contas WHERE tenant_id = ?", [tenant]);
  if (Number(total?.n ?? 0) <= 1) return c.json({ error: "A clínica precisa de pelo menos um acesso." }, 400);
  await run("DELETE FROM tenant_contas WHERE id = ? AND tenant_id = ?", [id, tenant]);
  // Todos os acessos assinam com o mesmo segredo da clínica: troca o
  // segredo para o token de quem saiu parar de valer na hora, e devolve um
  // token novo para quem removeu. Os outros acessos entram de novo.
  // O PIN da clínica também sai: quem saiu podia conhecê-lo. A dona cria
  // outro em Ajustes, com a senha dela.
  const segredo = generateJwtSecret();
  await run("UPDATE owner_auth SET jwt_secret = ?, pin_hash = '', updated_at = datetime('now') WHERE tenant_id = ?", [segredo, tenant]);
  return c.json({ ok: true, token: await signOwnerToken(segredo, tenant, 24 * 60 * 60) });
});
