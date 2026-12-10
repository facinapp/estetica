/** Painel da dona — hoje, procedimentos, clientes e caixa (navegação inferior, 4 abas). */
import { useEffect, useState } from "preact/hooks";
import { api, getToken, setToken, type Agendamento, type Procedimento, type Profissional, type Cliente, type Pacote, type Produto, type FilaItem } from "./api";
import { LoginView } from "./components/login-view";
import { SettingsView } from "./components/settings-view";
import { MessagesView } from "./components/messages-view";
import { LoadState } from "./components/load-state";
import { DateInput, parseDateInput, formatDateInput } from "./components/date-input";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function hojeISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusPill(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", label: "Agendado" };
    case "confirmado": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Confirmado" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", label: "Cancelado" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: status };
  }
}

function anamneseResumo(b: Agendamento): string {
  const partes = [
    b.anamnese_alergias && `Alergias: ${b.anamnese_alergias}`,
    b.anamnese_acido_remedio && `Ácido/remédio: ${b.anamnese_acido_remedio}`,
    b.anamnese_gestacao && `Gestação: ${b.anamnese_gestacao}`,
    b.anamnese_procedimento_anterior && `Anterior: ${b.anamnese_procedimento_anterior}`,
    b.anamnese_observacoes && b.anamnese_observacoes,
  ].filter(Boolean);
  return partes.join(" · ");
}

type Aba = "hoje" | "procedimentos" | "clientes" | "caixa" | "mensagens" | "config";

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [aba, setAba] = useState<Aba>("hoje");

  useEffect(() => {
    const token = getToken();
    if (!token) {
      api<{ hasPin: boolean; accessConfigured?: boolean }>("GET", "/api/owner/status")
        .then((s) => {
          if (!s.hasPin && !s.accessConfigured) setLogado(true);
          setChecando(false);
        })
        .catch(() => setChecando(false));
    } else {
      setLogado(true);
      setChecando(false);
    }
  }, []);

  if (checando) return <p style={{ padding: 20, color: "#57534C" }}>Carregando...</p>;
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 20px 96px" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 24, color: "#12663D" }}>facin</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("mensagens")}>
            Mensagens
          </button>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("config")}>
            Ajustes
          </button>
          <button
            class="btn-secondary"
            style={{ width: "auto", height: 40, padding: "0 12px" }}
            onClick={() => { setToken(null); setLogado(false); }}
          >
            Sair
          </button>
        </div>
      </header>

      {aba === "hoje" && <Hoje />}
      {aba === "procedimentos" && <ProcedimentosTab />}
      {aba === "clientes" && <ClientesTab />}
      {aba === "caixa" && <CaixaTab />}
      {aba === "mensagens" && <MessagesView />}
      {aba === "config" && <SettingsView />}

      <nav
        style={{
          position: "fixed", left: 0, right: 0, bottom: 0, background: "#FAF8F4",
          borderTop: "1px solid #D4CEC2", display: "flex", zIndex: 10,
        }}
      >
        {(["hoje", "procedimentos", "clientes", "caixa"] as Aba[]).map((t) => (
          <button
            key={t}
            style={{
              flex: 1, height: 64, border: "none", cursor: "pointer",
              background: "none", color: aba === t ? "#12663D" : "#57534C",
              fontWeight: aba === t ? 700 : 500, fontSize: 14,
            }}
            onClick={() => setAba(t)}
          >
            {t === "hoje" && "Hoje"}
            {t === "procedimentos" && "Procedimentos"}
            {t === "clientes" && "Clientes"}
            {t === "caixa" && "Caixa"}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Hoje() {
  const [data, setData] = useState(hojeISO());
  const [resumo, setResumo] = useState<null | {
    total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[];
  }>(null);
  const [fila, setFila] = useState<FilaItem[]>([]);
  const [retorno, setRetorno] = useState<Array<{
    cliente_id: number; cliente_name: string; cliente_phone: string;
    ultima_visita: string; dias_sem_visita: number; mensagem: string; whatsapp_link: string;
  }>>([]);
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [forma, setForma] = useState<Record<number, string>>({});
  const [novo, setNovo] = useState({
    nome: "", telefone: "", procedimento_id: 0, profissional_id: 0, data: hojeISO(), hora: "09:00",
  });
  const [criando, setCriando] = useState(false);

  async function carregar(d: string) {
    setErro("");
    setCarregando(true);
    try {
      const r = await api<{ total: number; por_status: Record<string, number>; receita: number; proximos: Agendamento[] }>(
        "GET", `/api/owner/resumo?data=${d}`,
      );
      setResumo(r);
      const f = await api<{ fila: FilaItem[] }>("GET", "/api/lembretes");
      setFila(f.fila);
      const ret = await api<{ lista: typeof retorno }>("GET", "/api/retencao/retorno");
      setRetorno(ret.lista);
      const procs = await api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos");
      setProcedimentos(procs.procedimentos.filter((p) => (p.ativo ?? 1) === 1));
      const profs = await api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais");
      setProfissionais(profs.profissionais);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar o dia.");
      setResumo(null);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  async function mudarStatus(id: number, status: string) {
    setErro("");
    setOk("");
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const f = forma[id];
        if (!f) { setErro("Escolha a forma de pagamento para concluir."); return; }
        body.forma_pagamento = f;
      }
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, body);
      setOk(status === "cancelado" ? "Agendamento cancelado." : status === "confirmado" ? "Agendamento confirmado." : "Atendimento concluído.");
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function marcarEnviado(id: number) {
    try {
      await api("POST", `/api/lembretes/${id}/enviado`);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarAgendamento() {
    setErro("");
    setOk("");
    setCriando(true);
    try {
      const r = await api<{ identifier: string }>("POST", "/api/owner/agendamentos", {
        nome: novo.nome,
        telefone: novo.telefone,
        procedimento_id: novo.procedimento_id,
        profissional_id: novo.profissional_id,
        data: novo.data,
        hora: novo.hora,
      });
      setOk(`Agendamento ${r.identifier} criado.`);
      setNovo({ nome: "", telefone: "", procedimento_id: 0, profissional_id: 0, data, hora: "09:00" });
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCriando(false);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Dia organizado</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) { setData(iso); setNovo((n) => ({ ...n, data: iso })); }
          }}
        />
      </div>
      {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", borderRadius: 12, padding: 12 }}>{ok}</p>}
      <LoadState carregando={carregando} erro={erro} onRetry={() => carregar(data)} />
      {!carregando && !erro && resumo && (
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <div class="card" style={{ flex: 1, textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{resumo.total}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>atendimentos</p>
          </div>
          <div class="card" style={{ flex: 1, textAlign: "center" }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{formatBRL(resumo.receita)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 13 }}>dinheiro no bolso</p>
          </div>
        </div>
      )}

      {!carregando && !erro && (
        <>
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Novo agendamento</h2>
          <div class="card" style={{ marginBottom: 16 }}>
            <label class="label">Nome da cliente</label>
            <input class="field" placeholder="Nome completo" value={novo.nome} onInput={(e) => setNovo({ ...novo, nome: (e.target as HTMLInputElement).value })} />
            <div style={{ marginTop: 12 }}>
              <label class="label">Telefone com DDD</label>
              <input class="field" inputMode="tel" placeholder="(00) 00000-0000" value={novo.telefone} onInput={(e) => setNovo({ ...novo, telefone: (e.target as HTMLInputElement).value })} />
            </div>
            <div style={{ marginTop: 12 }}>
              <label class="label">Procedimento</label>
              <select class="field" value={novo.procedimento_id} onChange={(e) => setNovo({ ...novo, procedimento_id: Number((e.target as HTMLSelectElement).value) })}>
                <option value={0}>Escolha</option>
                {procedimentos.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div style={{ marginTop: 12 }}>
              <label class="label">Profissional</label>
              <select class="field" value={novo.profissional_id} onChange={(e) => setNovo({ ...novo, profissional_id: Number((e.target as HTMLSelectElement).value) })}>
                <option value={0}>Escolha</option>
                {profissionais.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <div style={{ flex: 1 }}>
                <label class="label">Data (AAAA-MM-DD)</label>
                <input class="field" value={novo.data} onInput={(e) => setNovo({ ...novo, data: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Hora (HH:MM)</label>
                <input class="field" value={novo.hora} onInput={(e) => setNovo({ ...novo, hora: (e.target as HTMLInputElement).value })} />
              </div>
            </div>
            <button
              class="btn-primary"
              type="button"
              style={{ marginTop: 16 }}
              disabled={criando || !novo.nome || !novo.telefone || !novo.procedimento_id || !novo.profissional_id}
              onClick={criarAgendamento}
            >
              {criando ? "Criando..." : "Criar agendamento"}
            </button>
          </div>

          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Próximos atendimentos</h2>
          {resumo?.proximos.length === 0 && <p style={{ color: "#57534C" }}>Nada agendado neste dia.</p>}
          {resumo?.proximos.map((b) => {
            const pill = statusPill(b.status);
            const anamnese = anamneseResumo(b);
            return (
              <div key={b.id} class="card" style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <p style={{ margin: 0, fontWeight: 600 }}>{b.cliente_name}</p>
                  <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
                </div>
                <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
                  {b.procedimento_name} com {b.profissional_name}
                </p>
                <p class="font-mono" style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                  {b.start_time} às {b.end_time} · {formatBRL(b.total)}
                  {b.credito_origem !== "avulso" ? ` · ${b.credito_origem}` : ""}
                </p>
                <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>Código {b.identifier}</p>
                {anamnese && (
                  <p style={{ margin: "8px 0 0", color: "#0D4F2F", background: "#E3F1EA", borderRadius: 8, padding: "8px 10px", fontSize: 13 }}>
                    Anamnese · {anamnese}
                  </p>
                )}
                {b.sinal_status === "pendente" && (
                  <p style={{ margin: "8px 0 0", color: "#78440A", background: "#FBF0D9", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}>
                    Sinal de {formatBRL(b.sinal_valor)} aguardando confirmação.
                    <button
                      type="button"
                      style={{ background: "none", border: "none", color: "#78440A", fontWeight: 700, marginLeft: 8, cursor: "pointer" }}
                      onClick={async () => {
                        await api("POST", `/api/owner/agendamentos/${b.id}/sinal-confirmado`);
                        await carregar(data);
                      }}
                    >
                      Confirmar recebimento
                    </button>
                  </p>
                )}
                <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                  {b.status === "agendado" && (
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "confirmado")}>
                      Confirmar
                    </button>
                  )}
                  {b.status === "confirmado" && (
                    <>
                      <select
                        class="field"
                        style={{ height: 44, flex: 1 }}
                        value={forma[b.id] ?? ""}
                        onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                      >
                        <option value="">Pagamento...</option>
                        <option value="pix">Pix</option>
                        <option value="dinheiro">Dinheiro</option>
                        <option value="cartao">Cartão</option>
                      </select>
                      <button class="btn-primary" type="button" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "concluido")}>
                        Concluir
                      </button>
                    </>
                  )}
                  {(b.status === "agendado" || b.status === "confirmado") && (
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => mudarStatus(b.id, "cancelado")}>
                      Cancelar
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Confirmar hoje</h2>
          {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").length === 0 && (
            <p style={{ color: "#57534C" }}>Nada para confirmar agora.</p>
          )}
          {fila.filter((f) => f.tipo === "confirmacao" && f.status === "pendente").map((f) => (
            <div key={f.id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{f.cliente_name} · {f.identifier}</p>
              <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
              <div style={{ display: "flex", gap: 8 }}>
                <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
                  Enviar no WhatsApp
                </a>
                <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
                  Marcar enviado
                </button>
              </div>
            </div>
          ))}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Lembretes para enviar</h2>
          {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").length === 0 && (
            <p style={{ color: "#57534C" }}>Nenhum lembrete pendente.</p>
          )}
          {fila.filter((f) => f.tipo === "lembrete" && f.status === "pendente").map((f) => (
            <div key={f.id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{f.cliente_name} · {f.identifier}</p>
              <p style={{ margin: "6px 0", color: "#4A4640", fontSize: 14 }}>{f.mensagem}</p>
              <div style={{ display: "flex", gap: 8 }}>
                <a href={f.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
                  Enviar no WhatsApp
                </a>
                <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(f.id)}>
                  Marcar enviado
                </button>
              </div>
            </div>
          ))}

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Hora de voltar</h2>
          {retorno.length === 0 && <p style={{ color: "#57534C" }}>Ninguém sumido por aqui.</p>}
          {retorno.map((r) => (
            <div key={r.cliente_id} class="card" style={{ marginBottom: 12 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{r.cliente_name}</p>
              <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
                Última visita {formatDateInput(r.ultima_visita)} · {r.dias_sem_visita} dias sem aparecer
              </p>
              <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{r.mensagem}</p>
              <a href={r.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44 }}>
                Chamar no WhatsApp
              </a>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function ProcedimentosTab() {
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [pacotes, setPacotes] = useState<Pacote[]>([]);
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [novo, setNovo] = useState({ name: "", description: "", duration: 60, price: 120 });
  const [editando, setEditando] = useState<Procedimento | null>(null);
  const [novaProf, setNovaProf] = useState({ name: "", title: "", comissao_percent: 30 });
  const [editandoProf, setEditandoProf] = useState<Profissional | null>(null);
  const [novoPacote, setNovoPacote] = useState({ nome: "", sessoes_inclusas: 4, preco: 400, validade_dias: 60 });
  const [editandoPacote, setEditandoPacote] = useState<Pacote | null>(null);
  const [novoProduto, setNovoProduto] = useState({ name: "", brand: "", category: "", price: 0, cost: 0, stock: 0 });
  const [editandoProduto, setEditandoProduto] = useState<Produto | null>(null);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const a = await api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos");
      setProcedimentos(a.procedimentos);
      const p = await api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais");
      setProfissionais(p.profissionais);
      const pc = await api<{ pacotes: Pacote[] }>("GET", "/api/owner/pacotes");
      setPacotes(pc.pacotes);
      const pr = await api<{ produtos: Produto[] }>("GET", "/api/owner/produtos");
      setProdutos(pr.produtos);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar os procedimentos.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  function limparEdicoes() {
    setEditando(null);
    setEditandoProf(null);
    setEditandoPacote(null);
    setEditandoProduto(null);
  }

  async function criar() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/procedimentos", { ...novo, color: "#12663D", category: "estetica", ativo: 1 });
      setOk("Procedimento criado.");
      setNovo({ name: "", description: "", duration: 60, price: 120 });
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarEdicao() {
    if (!editando) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/procedimentos/${editando.id}`, {
        name: editando.name,
        description: editando.description,
        duration: editando.duration,
        price: editando.price,
      });
      setOk("Procedimento atualizado.");
      limparEdicoes();
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function desativar(id: number) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/procedimentos/${id}`, { ativo: 0 });
      setOk("Procedimento desativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function reativar(id: number) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/procedimentos/${id}`, { ativo: 1 });
      setOk("Procedimento reativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarProfissional() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/profissionais", {
        ...novaProf,
        email: "",
        color: "#12663D",
      });
      setOk("Profissional criada.");
      setNovaProf({ name: "", title: "", comissao_percent: 30 });
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarProfissional() {
    if (!editandoProf) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/profissionais/${editandoProf.id}`, {
        name: editandoProf.name,
        title: editandoProf.title ?? "",
        comissao_percent: editandoProf.comissao_percent ?? 0,
      });
      setOk("Profissional atualizada.");
      limparEdicoes();
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarPacote() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/pacotes", { ...novoPacote, ativo: 1 });
      setOk("Pacote criado.");
      setNovoPacote({ nome: "", sessoes_inclusas: 4, preco: 400, validade_dias: 60 });
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarPacote() {
    if (!editandoPacote) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${editandoPacote.id}`, {
        nome: editandoPacote.nome,
        sessoes_inclusas: editandoPacote.sessoes_inclusas,
        preco: editandoPacote.preco,
        validade_dias: editandoPacote.validade_dias,
      });
      setOk("Pacote atualizado.");
      limparEdicoes();
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function desativarPacote(id: number) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${id}`, { ativo: 0 });
      setOk("Pacote desativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function reativarPacote(id: number) {
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/pacotes/${id}`, { ativo: 1 });
      setOk("Pacote reativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function criarProduto() {
    setErro("");
    setOk("");
    try {
      await api("POST", "/api/owner/produtos", { ...novoProduto });
      setOk("Produto criado.");
      setNovoProduto({ name: "", brand: "", category: "", price: 0, cost: 0, stock: 0 });
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarProduto() {
    if (!editandoProduto) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", `/api/owner/produtos/${editandoProduto.id}`, {
        name: editandoProduto.name,
        brand: editandoProduto.brand,
        category: editandoProduto.category,
        price: editandoProduto.price,
        cost: editandoProduto.cost,
        stock: editandoProduto.stock,
      });
      setOk("Produto atualizado.");
      limparEdicoes();
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Procedimentos</h1>
      {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", borderRadius: 12, padding: 12 }}>{ok}</p>}
      <LoadState carregando={carregando} erro={erro} onRetry={carregar} />

      {!carregando && !erro && (
        <>
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Lista</h2>
          {procedimentos.length === 0 && <p style={{ color: "#57534C" }}>Nenhum procedimento cadastrado.</p>}
          {procedimentos.map((a) => (
            <div key={a.id} class="card" style={{ marginBottom: 12, opacity: (a.ativo ?? 1) === 1 ? 1 : 0.65 }}>
              {editando?.id === a.id ? (
                <div>
                  <label class="label">Nome</label>
                  <input class="field" value={editando.name} onInput={(e) => setEditando({ ...editando, name: (e.target as HTMLInputElement).value })} />
                  <div style={{ marginTop: 12 }}>
                    <label class="label">Descrição</label>
                    <input class="field" value={editando.description} onInput={(e) => setEditando({ ...editando, description: (e.target as HTMLInputElement).value })} />
                  </div>
                  <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                    <div style={{ flex: 1 }}>
                      <label class="label">Duração (min)</label>
                      <input class="field" type="number" value={editando.duration} onInput={(e) => setEditando({ ...editando, duration: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label class="label">Preço (R$)</label>
                      <input class="field" type="number" value={editando.price} onInput={(e) => setEditando({ ...editando, price: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-primary" type="button" style={{ flex: 1, height: 44 }} onClick={salvarEdicao}>Salvar</button>
                    <button class="btn-secondary" type="button" style={{ flex: 1, height: 44 }} onClick={() => setEditando(null)}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
                    <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(a.price)}</p>
                  </div>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                    {a.duration} min{(a.ativo ?? 1) === 0 ? " · desativado" : ""}
                  </p>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => { limparEdicoes(); setEditando(a); }}>Editar</button>
                    {(a.ativo ?? 1) === 1 ? (
                      <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => desativar(a.id)}>Desativar</button>
                    ) : (
                      <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => reativar(a.id)}>Reativar</button>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
          <div class="card" style={{ marginTop: 8 }}>
            <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo procedimento</p>
            <label class="label">Nome</label>
            <input class="field" placeholder="Ex.: Limpeza de pele" value={novo.name} onInput={(e) => setNovo({ ...novo, name: (e.target as HTMLInputElement).value })} />
            <div style={{ marginTop: 12 }}>
              <label class="label">Descrição</label>
              <input class="field" placeholder="O que inclui o procedimento" value={novo.description} onInput={(e) => setNovo({ ...novo, description: (e.target as HTMLInputElement).value })} />
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <div style={{ flex: 1 }}>
                <label class="label">Duração (min)</label>
                <input class="field" type="number" value={novo.duration} onInput={(e) => setNovo({ ...novo, duration: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Preço (R$)</label>
                <input class="field" type="number" value={novo.price} onInput={(e) => setNovo({ ...novo, price: Number((e.target as HTMLInputElement).value) })} />
              </div>
            </div>
            <button class="btn-primary" type="button" style={{ marginTop: 16 }} disabled={!novo.name} onClick={criar}>
              Criar procedimento
            </button>
          </div>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Profissionais</h2>
          {profissionais.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma profissional cadastrada.</p>}
          {profissionais.map((p) => (
            <div key={p.id} class="card" style={{ marginBottom: 12 }}>
              {editandoProf?.id === p.id ? (
                <div>
                  <label class="label">Nome</label>
                  <input class="field" value={editandoProf.name} onInput={(e) => setEditandoProf({ ...editandoProf, name: (e.target as HTMLInputElement).value })} />
                  <div style={{ marginTop: 12 }}>
                    <label class="label">Função</label>
                    <input class="field" value={editandoProf.title ?? ""} onInput={(e) => setEditandoProf({ ...editandoProf, title: (e.target as HTMLInputElement).value })} />
                  </div>
                  <div style={{ marginTop: 12 }}>
                    <label class="label">Comissão (%)</label>
                    <input class="field" type="number" value={editandoProf.comissao_percent ?? 0} onInput={(e) => setEditandoProf({ ...editandoProf, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-primary" type="button" style={{ flex: 1, height: 44 }} onClick={salvarProfissional}>Salvar</button>
                    <button class="btn-secondary" type="button" style={{ flex: 1, height: 44 }} onClick={() => setEditandoProf(null)}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <>
                  <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                    {p.title}{p.comissao_percent ? ` · comissão ${p.comissao_percent}%` : ""}
                  </p>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => { limparEdicoes(); setEditandoProf(p); }}>Editar</button>
                  </div>
                </>
              )}
            </div>
          ))}
          <div class="card" style={{ marginTop: 8 }}>
            <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Nova profissional</p>
            <label class="label">Nome</label>
            <input class="field" placeholder="Ex.: Juliana Castro" value={novaProf.name} onInput={(e) => setNovaProf({ ...novaProf, name: (e.target as HTMLInputElement).value })} />
            <div style={{ marginTop: 12 }}>
              <label class="label">Função</label>
              <input class="field" placeholder="Ex.: Esteticista" value={novaProf.title} onInput={(e) => setNovaProf({ ...novaProf, title: (e.target as HTMLInputElement).value })} />
            </div>
            <div style={{ marginTop: 12 }}>
              <label class="label">Comissão (%)</label>
              <input class="field" type="number" value={novaProf.comissao_percent} onInput={(e) => setNovaProf({ ...novaProf, comissao_percent: Number((e.target as HTMLInputElement).value) })} />
            </div>
            <button class="btn-primary" type="button" style={{ marginTop: 16 }} disabled={!novaProf.name} onClick={criarProfissional}>
              Criar profissional
            </button>
          </div>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Pacotes de sessões</h2>
          {pacotes.length === 0 && <p style={{ color: "#57534C" }}>Nenhum pacote cadastrado.</p>}
          {pacotes.map((p) => (
            <div key={p.id} class="card" style={{ marginBottom: 12, opacity: p.ativo === 1 ? 1 : 0.65 }}>
              {editandoPacote?.id === p.id ? (
                <div>
                  <label class="label">Nome</label>
                  <input class="field" value={editandoPacote.nome} onInput={(e) => setEditandoPacote({ ...editandoPacote, nome: (e.target as HTMLInputElement).value })} />
                  <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                    <div style={{ flex: 1 }}>
                      <label class="label">Sessões</label>
                      <input class="field" type="number" value={editandoPacote.sessoes_inclusas} onInput={(e) => setEditandoPacote({ ...editandoPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label class="label">Preço (R$)</label>
                      <input class="field" type="number" value={editandoPacote.preco} onInput={(e) => setEditandoPacote({ ...editandoPacote, preco: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                  </div>
                  <div style={{ marginTop: 12 }}>
                    <label class="label">Validade (dias)</label>
                    <input class="field" type="number" value={editandoPacote.validade_dias} onInput={(e) => setEditandoPacote({ ...editandoPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-primary" type="button" style={{ flex: 1, height: 44 }} onClick={salvarPacote}>Salvar</button>
                    <button class="btn-secondary" type="button" style={{ flex: 1, height: 44 }} onClick={() => setEditandoPacote(null)}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{p.nome}</p>
                    <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.preco)}</p>
                  </div>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                    {p.sessoes_inclusas} sessões · válido por {p.validade_dias} dias{p.ativo === 0 ? " · desativado" : ""}
                  </p>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => { limparEdicoes(); setEditandoPacote(p); }}>Editar</button>
                    {p.ativo === 1 ? (
                      <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => desativarPacote(p.id)}>Desativar</button>
                    ) : (
                      <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => reativarPacote(p.id)}>Reativar</button>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
          <div class="card" style={{ marginTop: 8 }}>
            <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo pacote</p>
            <label class="label">Nome</label>
            <input class="field" placeholder="Ex.: Pacote 4 limpezas" value={novoPacote.nome} onInput={(e) => setNovoPacote({ ...novoPacote, nome: (e.target as HTMLInputElement).value })} />
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <div style={{ flex: 1 }}>
                <label class="label">Sessões</label>
                <input class="field" type="number" value={novoPacote.sessoes_inclusas} onInput={(e) => setNovoPacote({ ...novoPacote, sessoes_inclusas: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Preço (R$)</label>
                <input class="field" type="number" value={novoPacote.preco} onInput={(e) => setNovoPacote({ ...novoPacote, preco: Number((e.target as HTMLInputElement).value) })} />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <label class="label">Validade (dias)</label>
              <input class="field" type="number" value={novoPacote.validade_dias} onInput={(e) => setNovoPacote({ ...novoPacote, validade_dias: Number((e.target as HTMLInputElement).value) })} />
            </div>
            <button class="btn-primary" type="button" style={{ marginTop: 16 }} disabled={!novoPacote.nome} onClick={criarPacote}>
              Criar pacote
            </button>
          </div>

          <h2 style={{ fontSize: 18, margin: "24px 0 12px" }}>Produtos</h2>
          {produtos.length === 0 && <p style={{ color: "#57534C" }}>Nenhum produto cadastrado.</p>}
          {produtos.map((p) => (
            <div key={p.id} class="card" style={{ marginBottom: 12 }}>
              {editandoProduto?.id === p.id ? (
                <div>
                  <label class="label">Nome</label>
                  <input class="field" value={editandoProduto.name} onInput={(e) => setEditandoProduto({ ...editandoProduto, name: (e.target as HTMLInputElement).value })} />
                  <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                    <div style={{ flex: 1 }}>
                      <label class="label">Marca</label>
                      <input class="field" value={editandoProduto.brand} onInput={(e) => setEditandoProduto({ ...editandoProduto, brand: (e.target as HTMLInputElement).value })} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label class="label">Categoria</label>
                      <input class="field" value={editandoProduto.category} onInput={(e) => setEditandoProduto({ ...editandoProduto, category: (e.target as HTMLInputElement).value })} />
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                    <div style={{ flex: 1 }}>
                      <label class="label">Preço (R$)</label>
                      <input class="field" type="number" value={editandoProduto.price} onInput={(e) => setEditandoProduto({ ...editandoProduto, price: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label class="label">Custo (R$)</label>
                      <input class="field" type="number" value={editandoProduto.cost} onInput={(e) => setEditandoProduto({ ...editandoProduto, cost: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label class="label">Estoque</label>
                      <input class="field" type="number" value={editandoProduto.stock} onInput={(e) => setEditandoProduto({ ...editandoProduto, stock: Number((e.target as HTMLInputElement).value) })} />
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-primary" type="button" style={{ flex: 1, height: 44 }} onClick={salvarProduto}>Salvar</button>
                    <button class="btn-secondary" type="button" style={{ flex: 1, height: 44 }} onClick={() => setEditandoProduto(null)}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
                    <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(p.price)}</p>
                  </div>
                  <p style={{ margin: "4px 0 0", color: p.stock <= 3 ? "#8B1D1D" : "#57534C", fontSize: 14 }}>
                    Estoque: {p.stock} {p.stock <= 3 ? "· estoque baixo" : ""}
                    {p.brand ? ` · ${p.brand}` : ""}
                  </p>
                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => { limparEdicoes(); setEditandoProduto(p); }}>Editar</button>
                  </div>
                </>
              )}
            </div>
          ))}
          <div class="card" style={{ marginTop: 8 }}>
            <p style={{ margin: "0 0 12px", fontWeight: 600 }}>Novo produto</p>
            <label class="label">Nome</label>
            <input class="field" placeholder="Ex.: Sérum vitamina C" value={novoProduto.name} onInput={(e) => setNovoProduto({ ...novoProduto, name: (e.target as HTMLInputElement).value })} />
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <div style={{ flex: 1 }}>
                <label class="label">Marca</label>
                <input class="field" placeholder="Marca" value={novoProduto.brand} onInput={(e) => setNovoProduto({ ...novoProduto, brand: (e.target as HTMLInputElement).value })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Categoria</label>
                <input class="field" placeholder="Ex.: rosto" value={novoProduto.category} onInput={(e) => setNovoProduto({ ...novoProduto, category: (e.target as HTMLInputElement).value })} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <div style={{ flex: 1 }}>
                <label class="label">Preço (R$)</label>
                <input class="field" type="number" value={novoProduto.price} onInput={(e) => setNovoProduto({ ...novoProduto, price: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Custo (R$)</label>
                <input class="field" type="number" value={novoProduto.cost} onInput={(e) => setNovoProduto({ ...novoProduto, cost: Number((e.target as HTMLInputElement).value) })} />
              </div>
              <div style={{ flex: 1 }}>
                <label class="label">Estoque</label>
                <input class="field" type="number" value={novoProduto.stock} onInput={(e) => setNovoProduto({ ...novoProduto, stock: Number((e.target as HTMLInputElement).value) })} />
              </div>
            </div>
            <button class="btn-primary" type="button" style={{ marginTop: 16 }} disabled={!novoProduto.name} onClick={criarProduto}>
              Criar produto
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ClientesTab() {
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [selecionado, setSelecionado] = useState<Cliente | null>(null);
  const [ficha, setFicha] = useState<null | {
    cliente: Cliente;
    historico: Agendamento[];
    pacotes: Array<{ pacote_nome: string; creditos_restantes: number; valido_ate: string }>;
  }>(null);
  const [anamnese, setAnamnese] = useState({
    anamnese_alergias: "",
    anamnese_acido_remedio: "",
    anamnese_gestacao: "",
    anamnese_procedimento_anterior: "",
    anamnese_observacoes: "",
  });
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const d = await api<{ clientes: Cliente[] }>("GET", "/api/owner/clientes");
      setClientes(d.clientes);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar as clientes.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function abrirCliente(a: Cliente) {
    setSelecionado(a);
    setOk("");
    try {
      const f = await api<NonNullable<typeof ficha>>("GET", `/api/owner/clientes/${a.id}/ficha`);
      setFicha(f);
      setAnamnese({
        anamnese_alergias: f.cliente.anamnese_alergias ?? "",
        anamnese_acido_remedio: f.cliente.anamnese_acido_remedio ?? "",
        anamnese_gestacao: f.cliente.anamnese_gestacao ?? "",
        anamnese_procedimento_anterior: f.cliente.anamnese_procedimento_anterior ?? "",
        anamnese_observacoes: f.cliente.anamnese_observacoes ?? "",
      });
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarAnamnese() {
    if (!selecionado) return;
    setErro("");
    setOk("");
    try {
      const r = await api<{ cliente: Cliente }>("PUT", `/api/owner/clientes/${selecionado.id}/anamnese`, anamnese);
      setOk("Anamnese salva.");
      setSelecionado(r.cliente);
      if (ficha) setFicha({ ...ficha, cliente: r.cliente });
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Clientes</h1>
      <p style={{ color: "#57534C", margin: "0 0 16px" }}>Cliente voltando e avisada mantém a agenda cheia.</p>
      <LoadState carregando={carregando} erro={erro && !selecionado ? erro : ""} onRetry={carregar} />
      {!carregando && !(erro && !selecionado) && clientes.length === 0 && (
        <p style={{ color: "#57534C" }}>Nenhuma cliente cadastrada ainda.</p>
      )}
      {!carregando && !(erro && !selecionado) && clientes.map((a) => (
        <button
          key={a.id}
          type="button"
          class="card"
          style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
          onClick={() => abrirCliente(a)}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.phone}</p>
        </button>
      ))}
      {selecionado && erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}

      {selecionado && ficha && (
        <div class="card" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>{selecionado.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{selecionado.phone}</p>

          <h3 style={{ fontSize: 16, margin: "16px 0 8px", color: "#0D4F2F" }}>Anamnese</h3>
          {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", borderRadius: 8, padding: 8, fontSize: 14 }}>{ok}</p>}
          <label class="label">Alergias</label>
          <input class="field" value={anamnese.anamnese_alergias} onInput={(e) => setAnamnese({ ...anamnese, anamnese_alergias: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Uso de ácido ou remédio na pele</label>
            <input class="field" value={anamnese.anamnese_acido_remedio} onInput={(e) => setAnamnese({ ...anamnese, anamnese_acido_remedio: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Gestação</label>
            <input class="field" value={anamnese.anamnese_gestacao} onInput={(e) => setAnamnese({ ...anamnese, anamnese_gestacao: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Procedimento anterior</label>
            <input class="field" value={anamnese.anamnese_procedimento_anterior} onInput={(e) => setAnamnese({ ...anamnese, anamnese_procedimento_anterior: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Observações</label>
            <input class="field" value={anamnese.anamnese_observacoes} onInput={(e) => setAnamnese({ ...anamnese, anamnese_observacoes: (e.target as HTMLInputElement).value })} />
          </div>
          <button class="btn-primary" style={{ marginTop: 16 }} onClick={salvarAnamnese}>
            Salvar anamnese
          </button>

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Pacotes</h3>
          {ficha.pacotes.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum pacote comprado.</p>}
          {ficha.pacotes.map((p, i) => (
            <p key={i} style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>
              {p.pacote_nome} · {p.creditos_restantes} sessões · válido até {formatDateInput(p.valido_ate)}
            </p>
          ))}

          <h3 style={{ fontSize: 16, margin: "16px 0 8px" }}>Histórico</h3>
          {ficha.historico.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum procedimento registrado.</p>}
          {ficha.historico.map((h) => (
            <div key={h.id} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: "1px solid #E7E2D7" }}>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 14 }}>
                {formatDateInput(h.scheduled_date)} · {h.procedimento_name}
              </p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
                {h.profissional_name} · {h.status}
                {h.produtos_usados ? ` · produtos: ${h.produtos_usados}` : ""}
              </p>
            </div>
          ))}

          <button
            style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "12px 0 0", cursor: "pointer" }}
            onClick={() => { setSelecionado(null); setFicha(null); }}
          >
            Fechar
          </button>
        </div>
      )}
    </div>
  );
}

function CaixaTab() {
  const [data, setData] = useState(hojeISO());
  const [caixa, setCaixa] = useState<null | {
    total: number; por_forma: Record<string, number>;
    comissao_por_profissional: Array<{ profissional_id: number; profissional_name: string; comissao: number; atendimentos: number }>;
    atendimentos: number; produtos: number; sinais: number;
  }>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar(d: string) {
    setErro("");
    setCarregando(true);
    try {
      const c = await api<NonNullable<typeof caixa>>("GET", `/api/owner/caixa?data=${d}`);
      setCaixa(c);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar o caixa.");
      setCaixa(null);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Caixa fechado</h1>
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) setData(iso);
          }}
        />
      </div>
      <LoadState carregando={carregando} erro={erro} onRetry={() => carregar(data)} />
      {!carregando && !erro && caixa && (
        <div>
          <div class="card" style={{ textAlign: "center", marginBottom: 12 }}>
            <p class="font-mono" style={{ margin: 0, fontSize: 32, fontWeight: 700 }}>{formatBRL(caixa.total)}</p>
            <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>
              {caixa.atendimentos} {caixa.atendimentos === 1 ? "atendimento" : "atendimentos"}
              {" · "}{caixa.produtos} {caixa.produtos === 1 ? "produto" : "produtos"} vendidos
            </p>
          </div>
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Por forma de pagamento</h2>
          {Object.entries(caixa.por_forma).map(([forma, valor]) => (
            <div key={forma} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span style={{ textTransform: "capitalize" }}>{forma}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
            </div>
          ))}
          {caixa.sinais > 0 && (
            <div class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>Sinais confirmados</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(caixa.sinais)}</span>
            </div>
          )}
          <h2 style={{ fontSize: 18, margin: "20px 0 12px" }}>Comissão por profissional</h2>
          {caixa.comissao_por_profissional.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma comissão neste dia.</p>}
          {caixa.comissao_por_profissional.map((c) => (
            <div key={c.profissional_id} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>{c.profissional_name} · {c.atendimentos} {c.atendimentos === 1 ? "atendimento" : "atendimentos"}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(c.comissao)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
