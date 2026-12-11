/** Tela Relatórios (plano pago): receita por período e procedimento, fechamento e comissões. */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { formatBRL, hojeISO } from "../lib/format";
import type { ScreenId } from "../lib/format";
import { usePlano } from "../lib/plano";
import { RecursoPlanoPago } from "./plano-ui";
import { Card, EmptyState, ErrorState, ScreenHeader, SkeletonList } from "./ui";

type Relatorio = {
  de: string;
  ate: string;
  totais: { receita: number; receita_atendimentos: number; receita_produtos: number; atendimentos: number; ticket_medio: number };
  por_dia: Array<{ dia: string; atendimentos: number; receita: number }>;
  por_procedimento: Array<{
    procedimento_id: number; nome: string; atendimentos: number; receita: number; receita_por_hora: number; participacao: number;
  }>;
};

type CaixaPeriodo = {
  total: number;
  sinais: number;
  comissao_total: number;
  liquido_apos_comissoes: number;
  por_forma: Record<string, number>;
  comissao_por_profissional: Array<{
    profissional_id: number; profissional_name: string; comissao_percent: number;
    atendimentos: number; receita: number; comissao: number;
    itens: Array<{ id: number; data: string; hora: string; cliente: string; procedimento: string; total: number; comissao: number }>;
  }>;
};

type Atalho = "mes" | "mes_passado" | "7d" | "30d";

const ATALHOS: Array<{ id: Atalho; label: string }> = [
  { id: "mes", label: "Este mês" },
  { id: "mes_passado", label: "Mês passado" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
];

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function periodoDe(a: Atalho): { de: string; ate: string } {
  const hoje = new Date();
  if (a === "mes") return { de: `${hojeISO().slice(0, 7)}-01`, ate: hojeISO() };
  if (a === "mes_passado") {
    const ini = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
    const fim = new Date(hoje.getFullYear(), hoje.getMonth(), 0);
    return { de: iso(ini), ate: iso(fim) };
  }
  const dias = a === "7d" ? 6 : 29;
  const ini = new Date(hoje);
  ini.setDate(ini.getDate() - dias);
  return { de: iso(ini), ate: hojeISO() };
}

function diaCurto(isoDia: string): string {
  return `${isoDia.slice(8, 10)}/${isoDia.slice(5, 7)}`;
}

function AmostraRelatorio() {
  const barras = [40, 65, 30, 80, 55, 90, 70];
  return (
    <div>
      <div class="kpi-grid">
        {["Receita", "Atendimentos", "Ticket médio"].map((k) => (
          <div key={k} class="kpi"><span class="kpi-rotulo">{k}</span><span class="font-mono kpi-valor">00</span></div>
        ))}
      </div>
      <div class="barras-dia" style={{ marginTop: 16 }}>
        {barras.map((h, i) => <div key={i} class="barra-dia"><div class="barra-dia-cheia" style={{ height: `${h}%` }} /></div>)}
      </div>
    </div>
  );
}

export function RelatoriosView(props: { onIr: (tela: ScreenId) => void }) {
  const plano = usePlano();
  const [atalho, setAtalho] = useState<Atalho>("mes");
  const [rel, setRel] = useState<Relatorio | null>(null);
  const [caixa, setCaixa] = useState<CaixaPeriodo | null>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [aberta, setAberta] = useState<number | null>(null);
  const liberado = !!plano?.recursos.relatorios;

  async function carregar(a: Atalho) {
    const { de, ate } = periodoDe(a);
    setErro("");
    setCarregando(true);
    try {
      const qs = `?de=${de}&ate=${ate}`;
      const [r, c] = await Promise.all([
        api<Relatorio>("GET", `/api/owner/relatorios${qs}`),
        api<CaixaPeriodo>("GET", `/api/owner/caixa/periodo${qs}`),
      ]);
      setRel(r);
      setCaixa(c);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { if (liberado) carregar(atalho); }, [liberado, atalho]);

  if (!plano) return <div><ScreenHeader title="Relatórios" /><SkeletonList rows={3} /></div>;

  if (!liberado) {
    return (
      <div>
        <ScreenHeader title="Relatórios" subtitle="Onde a agenda da clínica rende mais." />
        <RecursoPlanoPago
          recurso="relatorios"
          extra={["caixa_periodo"]}
          onAbrirPlano={() => props.onIr("plano")}
          amostra={<AmostraRelatorio />}
        />
        <p class="muted" style={{ marginTop: 16, fontSize: 14 }}>
          O caixa do dia segue liberado no plano grátis, com formas de pagamento e comissões do dia.
        </p>
      </div>
    );
  }

  const maxDia = Math.max(1, ...(rel?.por_dia.map((d) => d.receita) ?? [1]));
  const maxHora = Math.max(1, ...(rel?.por_procedimento.map((p) => p.receita_por_hora) ?? [1]));
  const vazio = rel && rel.totais.atendimentos === 0 && rel.totais.receita_produtos === 0;

  return (
    <div>
      <ScreenHeader title="Relatórios" subtitle="Receita por período, por procedimento e comissões." />
      <div class="chip-row" style={{ marginBottom: 16 }}>
        {ATALHOS.map((a) => (
          <button
            key={a.id}
            type="button"
            class={atalho === a.id ? "chip chip-active" : "chip"}
            style={{ height: 48 }}
            onClick={() => setAtalho(a.id)}
          >
            {a.label}
          </button>
        ))}
      </div>

      {carregando && !rel && <SkeletonList rows={4} />}
      {erro && <ErrorState message={erro} onRetry={() => carregar(atalho)} />}

      {rel && caixa && !erro && (
        <div style={{ opacity: carregando ? 0.55 : 1, transition: "opacity 160ms" }}>
          <div class="kpi-grid">
            <div class="kpi kpi-destaque">
              <span class="kpi-rotulo">Receita</span>
              <span class="font-mono kpi-valor">{formatBRL(rel.totais.receita)}</span>
            </div>
            <div class="kpi">
              <span class="kpi-rotulo">Atendimentos</span>
              <span class="font-mono kpi-valor">{rel.totais.atendimentos}</span>
            </div>
            <div class="kpi">
              <span class="kpi-rotulo">Ticket médio</span>
              <span class="font-mono kpi-valor">{formatBRL(rel.totais.ticket_medio)}</span>
            </div>
          </div>

          {vazio ? (
            <div style={{ marginTop: 16 }}>
              <EmptyState
                title="Nenhum atendimento concluído no período"
                body="Os números aparecem aqui conforme os atendimentos são concluídos na agenda."
              />
            </div>
          ) : (
            <>
              <h2 class="section-title">Receita por dia</h2>
              <Card>
                <div class="barras-dia" role="img" aria-label="Receita por dia">
                  {rel.por_dia.map((d) => (
                    <div key={d.dia} class="barra-dia" title={`${diaCurto(d.dia)}: ${formatBRL(d.receita)}`}>
                      <div class="barra-dia-cheia" style={{ height: `${Math.max(4, (d.receita / maxDia) * 100)}%` }} />
                    </div>
                  ))}
                </div>
                {rel.por_dia.length > 0 && (
                  <div class="row-between item-meta" style={{ marginTop: 8 }}>
                    <span>{diaCurto(rel.por_dia[0].dia)}</span>
                    <span>{diaCurto(rel.por_dia[rel.por_dia.length - 1].dia)}</span>
                  </div>
                )}
              </Card>

              <h2 class="section-title">Onde a agenda rende mais</h2>
              <p class="muted" style={{ margin: "-4px 0 12px", fontSize: 14 }}>
                Receita por hora de agenda ocupada. Procedimento longo e barato aparece lá embaixo.
              </p>
              {rel.por_procedimento.map((p) => (
                <Card key={p.procedimento_id} style={{ marginBottom: 8 }}>
                  <div class="row-between" style={{ gap: 12 }}>
                    <p class="item-title" style={{ minWidth: 0 }}>{p.nome}</p>
                    <p class="font-mono item-price">{formatBRL(p.receita)}</p>
                  </div>
                  <div class="barra-horizontal"><div class="barra-horizontal-cheia" style={{ width: `${(p.receita_por_hora / maxHora) * 100}%` }} /></div>
                  <p class="item-meta">
                    {formatBRL(p.receita_por_hora)} por hora · {p.atendimentos} {p.atendimentos === 1 ? "atendimento" : "atendimentos"} · {p.participacao}% da receita
                  </p>
                </Card>
              ))}

              <h2 class="section-title">Fechamento do período</h2>
              <Card>
                {Object.entries(caixa.por_forma).map(([forma, valor]) => (
                  <div key={forma} class="row-between linha-fechamento">
                    <span style={{ textTransform: "capitalize" }}>{forma}</span>
                    <span class="font-mono">{formatBRL(valor)}</span>
                  </div>
                ))}
                {caixa.sinais > 0 && (
                  <div class="row-between linha-fechamento">
                    <span>Sinais confirmados</span>
                    <span class="font-mono">{formatBRL(caixa.sinais)}</span>
                  </div>
                )}
                <div class="row-between linha-fechamento">
                  <span>Comissões</span>
                  <span class="font-mono">- {formatBRL(caixa.comissao_total)}</span>
                </div>
                <div class="row-between linha-fechamento linha-fechamento-total">
                  <span>Fica na clínica</span>
                  <span class="font-mono">{formatBRL(caixa.liquido_apos_comissoes)}</span>
                </div>
              </Card>

              <h2 class="section-title">Comissões por profissional</h2>
              {caixa.comissao_por_profissional.map((p) => (
                <Card key={p.profissional_id} style={{ marginBottom: 8 }}>
                  <button
                    type="button"
                    class="linha-expansivel"
                    aria-expanded={aberta === p.profissional_id}
                    onClick={() => setAberta(aberta === p.profissional_id ? null : p.profissional_id)}
                  >
                    <div style={{ textAlign: "left", minWidth: 0 }}>
                      <p class="item-title">{p.profissional_name || "Sem profissional"}</p>
                      <p class="item-meta">
                        {p.atendimentos} {p.atendimentos === 1 ? "atendimento" : "atendimentos"} · {formatBRL(p.receita)} · {p.comissao_percent}%
                      </p>
                    </div>
                    <span class="font-mono item-price">{formatBRL(p.comissao)}</span>
                  </button>
                  {aberta === p.profissional_id && (
                    <ul class="lista-itens">
                      {p.itens.map((i) => (
                        <li key={i.id}>
                          <span>{diaCurto(i.data)} {i.hora} · {i.cliente || "Cliente"} · {i.procedimento}</span>
                          <span class="font-mono">{formatBRL(i.comissao)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
