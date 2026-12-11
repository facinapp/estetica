/** Peças visuais do plano: medidor do mês, aviso da casca e recurso do plano pago. */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import {
  RECURSOS_INFO, resumoSituacao, usePlano,
  type EstadoPlano, type RecursoPago, type Tom,
} from "../lib/plano";

const COR_TOM: Record<Tom, string> = {
  ok: "var(--color-brand)",
  aviso: "#B7791F",
  alerta: "var(--color-error-border)",
  pago: "var(--color-brand)",
};

/** Atualiza a cada minuto para a contagem regressiva da carência. */
export function useAgora(intervaloMs = 60_000): number {
  const [agora, setAgora] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setAgora(Date.now()), intervaloMs);
    return () => clearInterval(id);
  }, [intervaloMs]);
  return agora;
}

export function AnelUso(props: { estado: EstadoPlano; tamanho?: number }) {
  const { estado } = props;
  const tamanho = props.tamanho ?? 96;
  const traco = 9;
  const raio = (tamanho - traco) / 2;
  const circ = 2 * Math.PI * raio;
  const { tom } = resumoSituacao(estado);
  const fracao = estado.teto === null ? 1 : Math.min(1, estado.uso / Math.max(1, estado.teto));
  return (
    <div class="anel-uso" style={{ width: tamanho, height: tamanho }}>
      <svg width={tamanho} height={tamanho} viewBox={`0 0 ${tamanho} ${tamanho}`} aria-hidden="true">
        <circle cx={tamanho / 2} cy={tamanho / 2} r={raio} fill="none" stroke="var(--color-subtle)" stroke-width={traco} />
        <circle
          class="anel-uso-progresso"
          cx={tamanho / 2}
          cy={tamanho / 2}
          r={raio}
          fill="none"
          stroke={COR_TOM[tom]}
          stroke-width={traco}
          stroke-linecap="round"
          stroke-dasharray={estado.teto === null ? "2 7" : `${circ}`}
          stroke-dashoffset={estado.teto === null ? 0 : circ * (1 - fracao)}
          transform={`rotate(-90 ${tamanho / 2} ${tamanho / 2})`}
        />
      </svg>
      <div class="anel-uso-centro">
        <span class="font-mono anel-uso-numero">{estado.uso}</span>
        <span class="anel-uso-teto">{estado.teto === null ? "sem teto" : `de ${estado.teto}`}</span>
      </div>
    </div>
  );
}

export function SeloPlano(props: { plano: "gratis" | "pago" }) {
  return (
    <span class={props.plano === "pago" ? "selo-plano selo-plano-pago" : "selo-plano"}>
      {props.plano === "pago" ? "Plano pago" : "Plano grátis"}
    </span>
  );
}

/** Cartão do uso do mês (tela Hoje): anel + frase da situação. */
export function CartaoUso(props: { estado: EstadoPlano; onAbrir?: () => void }) {
  const agora = useAgora();
  const r = resumoSituacao(props.estado, agora);
  const conteudo = (
    <>
      <AnelUso estado={props.estado} tamanho={76} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div class="row-between" style={{ gap: 8, alignItems: "center" }}>
          <p class="label" style={{ margin: 0 }}>Atendimentos do mês</p>
          <SeloPlano plano={props.estado.plano} />
        </div>
        <p class="cartao-uso-titulo">{r.titulo}</p>
        <p class="cartao-uso-corpo">{r.corpo}</p>
      </div>
    </>
  );
  const cls = `cartao-uso cartao-uso-${r.tom}`;
  if (!props.onAbrir) return <div class={cls}>{conteudo}</div>;
  return (
    <button type="button" class={cls} onClick={props.onAbrir} aria-label="Abrir Seu plano">
      {conteudo}
    </button>
  );
}

/** Faixa da casca: aparece só na carência e depois dela. */
export function AvisoPlano(props: { estado: EstadoPlano | null; onAbrir: () => void }) {
  const agora = useAgora();
  const e = props.estado;
  if (!e || (e.situacao !== "carencia" && e.situacao !== "bloqueado")) return null;
  const r = resumoSituacao(e, agora);
  const total = e.carencia ? new Date(e.carencia.fim).getTime() - new Date(e.carencia.inicio).getTime() : 1;
  const passado = e.carencia ? Math.min(total, Math.max(0, agora - new Date(e.carencia.inicio).getTime())) : total;
  return (
    <div class={`aviso-plano aviso-plano-${r.tom}`} role="status">
      <div class="aviso-plano-linha">
        <span class="aviso-plano-ponto" aria-hidden="true" />
        <p class="aviso-plano-titulo">{r.titulo}</p>
      </div>
      <p class="aviso-plano-corpo">{r.corpo}</p>
      {e.situacao === "carencia" && (
        <div class="aviso-plano-trilho" aria-hidden="true">
          <div class="aviso-plano-trilho-cheio" style={{ width: `${Math.round((passado / total) * 100)}%` }} />
        </div>
      )}
      <button type="button" class="link-btn" style={{ marginTop: 8 }} onClick={props.onAbrir}>
        Ver o plano da clínica
      </button>
    </div>
  );
}

function IconeCadeado() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" stroke-width="1.8" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
      <circle cx="12" cy="15.5" r="1.4" fill="currentColor" />
    </svg>
  );
}

/**
 * Recurso do plano pago. `amostra` aparece desfocada atrás do cartão
 * (sempre rotulada como exemplo, nunca com dado real de outra clínica).
 */
export function RecursoPlanoPago(props: {
  recurso: RecursoPago;
  extra?: RecursoPago[];
  onAbrirPlano?: () => void;
  amostra?: ComponentChildren;
  compacto?: boolean;
}) {
  const info = RECURSOS_INFO[props.recurso];
  const extras = (props.extra ?? []).map((r) => RECURSOS_INFO[r]);
  const cartao = (
    <div class={props.compacto ? "recurso-pago recurso-pago-compacto" : "recurso-pago"}>
      <div class="recurso-pago-icone"><IconeCadeado /></div>
      <p class="recurso-pago-rotulo">Do plano pago</p>
      <p class="recurso-pago-titulo">{info.titulo}</p>
      <p class="recurso-pago-texto">{info.descricao}</p>
      {extras.length > 0 && (
        <ul class="recurso-pago-lista">
          {extras.map((x) => <li key={x.titulo}><strong>{x.titulo}.</strong> {x.descricao}</li>)}
        </ul>
      )}
      {props.onAbrirPlano && (
        <button type="button" class="btn-secondary" style={{ marginTop: 16 }} onClick={props.onAbrirPlano}>
          Ver o que o plano pago libera
        </button>
      )}
    </div>
  );
  if (!props.amostra) return cartao;
  return (
    <div class="recurso-pago-palco">
      <div class="recurso-pago-amostra" aria-hidden="true">
        <span class="recurso-pago-exemplo">Exemplo</span>
        {props.amostra}
      </div>
      <div class="recurso-pago-sobre">{cartao}</div>
    </div>
  );
}

/** Faixa do plano já ligada ao estado compartilhado (só renderizar com sessão). */
export function AvisoPlanoConectado(props: { onAbrir: () => void }) {
  const estado = usePlano();
  return <AvisoPlano estado={estado} onAbrir={props.onAbrir} />;
}

/** Etiqueta "Pago" no menu Mais para recurso ainda não liberado. */
export function EtiquetaPago(props: { recurso?: RecursoPago }) {
  const estado = usePlano();
  if (!props.recurso || !estado || estado.recursos[props.recurso]) return null;
  return <span class="etiqueta-pago">Pago</span>;
}
