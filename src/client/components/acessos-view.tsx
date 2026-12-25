/** Tela Acessos: quem entra no painel. Grátis tem 1 acesso; o pago abre acessos extras. */
import { useEffect, useState } from "preact/hooks";
import { api, getTenant, setToken } from "../api";
import type { ScreenId } from "../lib/format";
import { dataBR, recarregarPlano } from "../lib/plano";
import { RecursoPlanoPago } from "./plano-ui";
import { Banner, Card, ErrorState, RowActions, ScreenHeader, SkeletonList, TouchButton } from "./ui";

type Equipe = {
  contas: Array<{ id: number; email: string; nome: string; created_at: string }>;
  usados: number;
  limite: number;
  pode_adicionar: boolean;
  plano: "gratis" | "pago";
};

const VAZIO = { nome: "", email: "", senha: "", senha_dona: "" };

export function AcessosView(props: { onIr: (tela: ScreenId) => void }) {
  const [equipe, setEquipe] = useState<Equipe | null>(null);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [form, setForm] = useState(VAZIO);
  const [criando, setCriando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [removendo, setRemovendo] = useState<number | null>(null);

  async function carregar() {
    setErro("");
    try {
      setEquipe(await api<Equipe>("GET", "/api/owner/equipe"));
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function adicionar() {
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      await api("POST", "/api/owner/equipe", form);
      setOk(`Acesso criado para ${form.nome}. Ela entra com o e-mail e a senha informados.`);
      setForm(VAZIO);
      setCriando(false);
      await carregar();
      recarregarPlano();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  async function remover(id: number) {
    setErro("");
    setOk("");
    try {
      // Quem saiu perde a sessão na hora: o servidor troca o segredo da
      // clínica e devolve um token novo só para quem removeu.
      const r = await api<{ token?: string }>("DELETE", `/api/owner/equipe/${id}`);
      if (r.token) setToken(r.token, getTenant() ?? undefined);
      setRemovendo(null);
      setOk("Acesso removido. Quem saiu já não entra mais; os outros acessos entram de novo com a senha. O PIN do painel foi apagado: crie outro em Ajustes.");
      await carregar();
      recarregarPlano();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (!equipe && erro) return <div><ScreenHeader title="Acessos" /><ErrorState message={erro} onRetry={carregar} /></div>;
  if (!equipe) return <div><ScreenHeader title="Acessos" subtitle="Quem entra no painel." /><SkeletonList rows={2} /></div>;

  const gratis = equipe.plano !== "pago";

  return (
    <div>
      <ScreenHeader
        title="Acessos"
        subtitle={`${equipe.usados} de ${equipe.limite} ${equipe.limite === 1 ? "acesso" : "acessos"} em uso.`}
        action={equipe.pode_adicionar && !criando && (
          <TouchButton variant="primary" style={{ width: "auto", padding: "0 16px" }} onClick={() => setCriando(true)}>
            Novo
          </TouchButton>
        )}
      />
      {erro && <Banner kind="error">{erro}</Banner>}
      {ok && <Banner kind="ok">{ok}</Banner>}

      {criando && (
        <Card style={{ marginBottom: 16 }}>
          <p class="item-title" style={{ marginBottom: 12 }}>Novo acesso ao painel</p>
          <label class="label">Nome</label>
          <input class="field" value={form.nome} onInput={(e) => setForm({ ...form, nome: (e.target as HTMLInputElement).value })} />
          <label class="label" style={{ marginTop: 12 }}>E-mail</label>
          <input class="field" type="email" autocomplete="off" value={form.email} onInput={(e) => setForm({ ...form, email: (e.target as HTMLInputElement).value })} />
          <label class="label" style={{ marginTop: 12 }}>Senha inicial</label>
          <input class="field" type="password" autocomplete="new-password" value={form.senha} onInput={(e) => setForm({ ...form, senha: (e.target as HTMLInputElement).value })} />
          <p class="item-meta">Pelo menos 6 caracteres. Combine a senha pessoalmente.</p>
          <label class="label" style={{ marginTop: 12 }}>Sua senha (dona da clínica)</label>
          <input class="field" type="password" autocomplete="current-password" value={form.senha_dona} onInput={(e) => setForm({ ...form, senha_dona: (e.target as HTMLInputElement).value })} />
          <p class="item-meta">Só a dona cria acessos.</p>
          <RowActions>
            <TouchButton variant="primary" style={{ flex: 1 }} disabled={salvando || !form.nome || !form.email || form.senha.length < 6 || !form.senha_dona} onClick={adicionar}>
              {salvando ? "Salvando..." : "Criar acesso"}
            </TouchButton>
            <TouchButton style={{ flex: 1 }} onClick={() => setCriando(false)}>Cancelar</TouchButton>
          </RowActions>
        </Card>
      )}

      {equipe.contas.length === 0 && (
        <Card muted>
          <p class="item-title">Painel aberto com PIN</p>
          <p class="item-meta">Ainda não há acesso com e-mail e senha. Crie o primeiro para entrar de qualquer celular.</p>
        </Card>
      )}
      {equipe.contas.map((c) => (
        <Card key={c.id} style={{ marginBottom: 8 }}>
          <div class="row-between" style={{ gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              <p class="item-title">{c.nome || c.email}</p>
              <p class="item-meta" style={{ overflowWrap: "anywhere" }}>{c.email}</p>
              {c.created_at && <p class="item-meta">Desde {dataBR(c.created_at.replace(" ", "T") + "Z")}</p>}
            </div>
            {equipe.contas.length > 1 && removendo !== c.id && (
              <button type="button" class="btn-ghost" onClick={() => setRemovendo(c.id)}>Remover</button>
            )}
          </div>
          {removendo === c.id && (
            <RowActions>
              <TouchButton variant="primary" style={{ flex: 1 }} onClick={() => remover(c.id)}>Confirmar remoção</TouchButton>
              <TouchButton style={{ flex: 1 }} onClick={() => setRemovendo(null)}>Manter</TouchButton>
            </RowActions>
          )}
        </Card>
      ))}

      {!equipe.pode_adicionar && gratis && (
        <div style={{ marginTop: 16 }}>
          <RecursoPlanoPago recurso="equipe" compacto onAbrirPlano={() => props.onIr("plano")} />
        </div>
      )}
      {!equipe.pode_adicionar && !gratis && (
        <Card muted style={{ marginTop: 16 }}>
          <p class="item-title">Todos os acessos estão em uso</p>
          <p class="item-meta">Um acesso extra para outra esteticista pode ser incluído pelo suporte do facin.</p>
        </Card>
      )}
    </div>
  );
}
