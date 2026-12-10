/** Tela Procedimentos — catálogo, criar, editar e desativar. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento } from "../api";
import { formatBRL } from "../lib/format";
import { Banner, Card, EmptyState, ErrorState, RowActions, ScreenHeader, SkeletonList, TouchButton } from "./ui";

const VAZIO = { name: "", description: "", duration: 60, price: 120 };

export function ProcedimentosView() {
  const [lista, setLista] = useState<Procedimento[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [criando, setCriando] = useState(false);
  const [editando, setEditando] = useState<number | null>(null);
  const [form, setForm] = useState(VAZIO);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const a = await api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos");
      setLista(a.procedimentos);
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
      await api("POST", "/api/owner/procedimentos", { ...form, color: "#12663D", category: "estetica", ativo: 1 });
      setForm(VAZIO);
      setCriando(false);
      setOk("Procedimento criado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  async function salvar(id: number) {
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      await api("PUT", `/api/owner/procedimentos/${id}`, form);
      setEditando(null);
      setOk("Procedimento atualizado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  async function alternar(p: Procedimento) {
    try {
      const ativo = (p.ativo ?? 1) === 1 ? 0 : 1;
      await api("PUT", `/api/owner/procedimentos/${p.id}`, { ativo });
      setOk(ativo ? "Procedimento reativado." : "Procedimento desativado.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && lista.length === 0 && !erro) {
    return <div><ScreenHeader title="Procedimentos" subtitle="O que a clínica oferece." /><SkeletonList /></div>;
  }
  if (erro && lista.length === 0) {
    return <div><ScreenHeader title="Procedimentos" /><ErrorState message={erro} onRetry={carregar} /></div>;
  }

  return (
    <div>
      <ScreenHeader
        title="Procedimentos"
        subtitle="Nome, duração e preço de cada serviço."
        action={!criando && (
          <TouchButton variant="primary" style={{ width: "auto", padding: "0 16px" }} onClick={() => { setCriando(true); setForm(VAZIO); }}>
            Novo
          </TouchButton>
        )}
      />
      {erro && <Banner kind="error">{erro}</Banner>}
      {ok && <Banner kind="ok">{ok}</Banner>}

      {criando && (
        <Card style={{ marginBottom: 16 }}>
          <p class="item-title" style={{ marginBottom: 12 }}>Novo procedimento</p>
          <FormProc form={form} setForm={setForm} />
          <RowActions>
            <TouchButton variant="primary" style={{ flex: 1 }} disabled={!form.name || salvando} onClick={criar}>
              {salvando ? "Salvando..." : "Cadastrar"}
            </TouchButton>
            <TouchButton style={{ flex: 1 }} onClick={() => setCriando(false)}>Cancelar</TouchButton>
          </RowActions>
        </Card>
      )}

      {lista.length === 0 && !criando && (
        <EmptyState
          title="Nenhum procedimento cadastrado"
          body="Cadastre limpeza de pele, sobrancelha e os demais serviços com preço e duração."
          actionLabel="Cadastrar procedimento"
          onAction={() => setCriando(true)}
        />
      )}

      {lista.map((p) => (
        <Card key={p.id} muted={(p.ativo ?? 1) === 0} style={{ marginBottom: 12 }}>
          {editando === p.id ? (
            <div>
              <FormProc form={form} setForm={setForm} />
              <RowActions>
                <TouchButton variant="primary" style={{ flex: 1 }} disabled={salvando} onClick={() => salvar(p.id)}>Salvar</TouchButton>
                <TouchButton style={{ flex: 1 }} onClick={() => setEditando(null)}>Cancelar</TouchButton>
              </RowActions>
            </div>
          ) : (
            <>
              <div class="row-between">
                <p class="item-title">{p.name}{(p.ativo ?? 1) === 0 ? " (desativado)" : ""}</p>
                <p class="font-mono item-price">{formatBRL(p.price)}</p>
              </div>
              <p class="item-meta">{p.duration} min{p.description ? ` · ${p.description}` : ""}</p>
              <RowActions>
                <TouchButton
                  style={{ flex: 1 }}
                  onClick={() => {
                    setEditando(p.id);
                    setForm({ name: p.name, description: p.description, duration: p.duration, price: p.price });
                  }}
                >
                  Editar
                </TouchButton>
                <TouchButton style={{ flex: 1 }} onClick={() => alternar(p)}>
                  {(p.ativo ?? 1) === 1 ? "Desativar" : "Reativar"}
                </TouchButton>
              </RowActions>
            </>
          )}
        </Card>
      ))}
    </div>
  );
}

function FormProc(props: { form: typeof VAZIO; setForm: (f: typeof VAZIO) => void }) {
  const { form, setForm } = props;
  return (
    <div>
      <label class="label">Nome</label>
      <input class="field" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
      <div style={{ marginTop: 12 }}>
        <label class="label">Descrição</label>
        <input class="field" value={form.description} onInput={(e) => setForm({ ...form, description: (e.target as HTMLInputElement).value })} />
      </div>
      <div class="field-row" style={{ marginTop: 12 }}>
        <div style={{ flex: 1 }}>
          <label class="label">Duração (min)</label>
          <input class="field" type="number" value={form.duration} onInput={(e) => setForm({ ...form, duration: Number((e.target as HTMLInputElement).value) })} />
        </div>
        <div style={{ flex: 1 }}>
          <label class="label">Preço (R$)</label>
          <input class="field" type="number" value={form.price} onInput={(e) => setForm({ ...form, price: Number((e.target as HTMLInputElement).value) })} />
        </div>
      </div>
    </div>
  );
}
