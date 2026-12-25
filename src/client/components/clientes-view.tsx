/** Tela Clientes — lista, criar, ficha com anamnese, pacotes e histórico. */
import { useEffect, useState } from "preact/hooks";
import { api, type Agendamento, type Cliente } from "../api";
import { formatDateInput } from "./date-input";
import { Banner, Card, EmptyState, ErrorState, RowActions, ScreenHeader, SkeletonList, TouchButton } from "./ui";

const VAZIO = { name: "", phone: "", email: "" };

export function ClientesView() {
  const [lista, setLista] = useState<Cliente[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [criando, setCriando] = useState(false);
  const [form, setForm] = useState(VAZIO);
  const [busca, setBusca] = useState("");
  const [selecionado, setSelecionado] = useState<Cliente | null>(null);
  const [ficha, setFicha] = useState<null | {
    cliente: Cliente;
    historico: Agendamento[];
    pacotes: Array<{ pacote_nome: string; creditos_restantes: number; valido_ate: string }>;
  }>(null);
  const [consentiu, setConsentiu] = useState(false);
  const [anamnese, setAnamnese] = useState({
    anamnese_alergias: "",
    anamnese_acido_remedio: "",
    anamnese_gestacao: "",
    anamnese_procedimento_anterior: "",
    anamnese_observacoes: "",
  });

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const d = await api<{ clientes: Cliente[] }>("GET", "/api/owner/clientes");
      setLista(d.clientes);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criar() {
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      await api("POST", "/api/owner/clientes", form);
      setForm(VAZIO);
      setCriando(false);
      setOk("Cliente cadastrada.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  async function abrirCliente(a: Cliente) {
    setConsentiu(false);
    setSelecionado(a);
    setOk("");
    setErro("");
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
    setSalvando(true);
    try {
      const r = await api<{ cliente: Cliente }>("PUT", `/api/owner/clientes/${selecionado.id}/anamnese`, {
        ...anamnese, consentimento_cliente: consentiu,
      });
      setOk("Anamnese salva.");
      setSelecionado(r.cliente);
      if (ficha) setFicha({ ...ficha, cliente: r.cliente });
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  // Direitos da titular (LGPD art. 18): cópia de tudo e exclusão de tudo.
  async function exportar() {
    if (!selecionado) return;
    setErro("");
    try {
      const dados = await api<unknown>("GET", `/api/owner/clientes/${selecionado.id}/exportar`);
      const blob = new Blob([JSON.stringify(dados, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cliente-${selecionado.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function excluir() {
    if (!selecionado) return;
    if (!confirm(`Excluir ${selecionado.name} e TODOS os dados dela (anamnese, agendamentos, observações, pacotes e mensagens)? Não dá para desfazer.`)) return;
    setErro("");
    try {
      await api("DELETE", `/api/owner/clientes/${selecionado.id}`);
      setSelecionado(null);
      setFicha(null);
      setOk("Cliente e todos os dados dela foram excluídos.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  const filtrados = busca.trim()
    ? lista.filter((a) => {
        const q = busca.toLowerCase();
        return a.name.toLowerCase().includes(q) || (a.phone || "").includes(q) || (a.email || "").toLowerCase().includes(q);
      })
    : lista;

  if (carregando && lista.length === 0 && !erro) {
    return <div><ScreenHeader title="Clientes" subtitle="Quem passa pela clínica." /><SkeletonList /></div>;
  }
  if (erro && lista.length === 0 && !selecionado) {
    return <div><ScreenHeader title="Clientes" /><ErrorState message={erro} onRetry={carregar} /></div>;
  }

  if (selecionado && ficha && !criando) {
    return (
      <div>
        <ScreenHeader
          title={selecionado.name}
          subtitle={selecionado.phone || "Sem telefone"}
          action={
            <TouchButton style={{ width: "auto", padding: "0 16px" }} onClick={() => { setSelecionado(null); setFicha(null); }}>
              Voltar
            </TouchButton>
          }
        />
        {erro && <Banner kind="error">{erro}</Banner>}
        {ok && <Banner kind="ok">{ok}</Banner>}

        <h2 class="section-title" style={{ marginTop: 0 }}>Anamnese</h2>
        <Card style={{ marginBottom: 16 }}>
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
          {selecionado.consentimento_em ? (
            <p class="item-meta" style={{ marginTop: 12 }}>
              Consentimento registrado em {selecionado.consentimento_em} ({selecionado.consentimento_origem === "agenda" ? "pela cliente, na agenda online" : "na clínica"}).
            </p>
          ) : (
            <label style={{ display: "flex", gap: 10, marginTop: 12, alignItems: "flex-start", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={consentiu}
                onChange={(e) => setConsentiu((e.target as HTMLInputElement).checked)}
                style={{ width: 20, height: 20, marginTop: 2 }}
              />
              <span class="item-meta">
                A cliente autorizou a clínica a guardar os dados de saúde dela para o atendimento (LGPD).
                A data e a hora ficam registradas.
              </span>
            </label>
          )}
          <TouchButton variant="primary" style={{ marginTop: 16 }} disabled={salvando} onClick={salvarAnamnese}>
            {salvando ? "Salvando..." : "Salvar anamnese"}
          </TouchButton>
        </Card>

        <h2 class="section-title">Pacotes</h2>
        {ficha.pacotes.length === 0 && <p class="muted">Nenhum pacote comprado.</p>}
        {ficha.pacotes.map((p, i) => (
          <Card key={i} style={{ marginBottom: 8 }}>
            <p class="item-title">{p.pacote_nome}</p>
            <p class="item-meta">{p.creditos_restantes} sessões · válido até {formatDateInput(p.valido_ate)}</p>
          </Card>
        ))}

        <h2 class="section-title">Histórico</h2>
        {ficha.historico.length === 0 && <p class="muted">Nenhum procedimento registrado.</p>}
        {ficha.historico.map((h) => (
          <Card key={h.id} style={{ marginBottom: 8 }}>
            <p class="item-title">{formatDateInput(h.scheduled_date)} · {h.procedimento_name}</p>
            <p class="item-meta">
              {h.profissional_name} · {h.status}
              {h.produtos_usados ? ` · produtos: ${h.produtos_usados}` : ""}
            </p>
          </Card>
        ))}

        <h2 class="section-title">Dados da cliente (LGPD)</h2>
        <RowActions>
          <TouchButton style={{ flex: 1 }} onClick={exportar}>Baixar todos os dados</TouchButton>
          <TouchButton style={{ flex: 1 }} onClick={excluir}>Excluir cliente e dados</TouchButton>
        </RowActions>
      </div>
    );
  }

  return (
    <div>
      <ScreenHeader
        title="Clientes"
        subtitle="Cliente voltando e avisada mantém a agenda cheia."
        action={!criando && (
          <TouchButton variant="primary" style={{ width: "auto", padding: "0 16px" }} onClick={() => { setCriando(true); setForm(VAZIO); }}>
            Nova
          </TouchButton>
        )}
      />
      {erro && <Banner kind="error">{erro}</Banner>}
      {ok && <Banner kind="ok">{ok}</Banner>}

      <label class="label" htmlFor="busca-cliente">Buscar</label>
      <input
        id="busca-cliente"
        class="field"
        placeholder="Nome ou telefone"
        value={busca}
        onInput={(e) => setBusca((e.target as HTMLInputElement).value)}
        style={{ marginBottom: 16 }}
      />

      {criando && (
        <Card style={{ marginBottom: 16 }}>
          <p class="item-title" style={{ marginBottom: 12 }}>Nova cliente</p>
          <label class="label">Nome</label>
          <input class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Telefone</label>
            <input class="field" inputMode="tel" value={form.phone} onInput={(e) => setForm({ ...form, phone: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">E-mail (opcional)</label>
            <input class="field" inputMode="email" value={form.email} onInput={(e) => setForm({ ...form, email: (e.target as HTMLInputElement).value })} />
          </div>
          <RowActions>
            <TouchButton variant="primary" style={{ flex: 1 }} disabled={!form.name || !form.phone || salvando} onClick={criar}>
              {salvando ? "Salvando..." : "Cadastrar"}
            </TouchButton>
            <TouchButton style={{ flex: 1 }} onClick={() => setCriando(false)}>Cancelar</TouchButton>
          </RowActions>
        </Card>
      )}

      {filtrados.length === 0 && !criando && (
        <EmptyState
          title={busca ? "Nenhuma cliente encontrada" : "Nenhuma cliente cadastrada"}
          body={busca ? "Tente outro nome ou telefone." : "Cadastre na mão ou espere o primeiro agendamento público."}
          actionLabel={busca ? undefined : "Cadastrar cliente"}
          onAction={busca ? undefined : () => setCriando(true)}
        />
      )}

      {filtrados.map((a) => (
        <Card key={a.id} asButton onClick={() => abrirCliente(a)} style={{ marginBottom: 12 }}>
          <p class="item-title">{a.name}</p>
          <p class="item-meta">{a.phone}{a.email ? ` · ${a.email}` : ""}</p>
        </Card>
      ))}
    </div>
  );
}
