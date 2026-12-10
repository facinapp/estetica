/** Estado de carregamento / erro com botão de tentar de novo. Nada de spinner infinito. */
import type { ComponentChildren } from "preact";

export function LoadState(props: {
  carregando?: boolean;
  erro?: string;
  onRetry?: () => void;
  empty?: boolean;
  emptyText?: string;
  children?: ComponentChildren;
}) {
  if (props.erro) {
    return (
      <div style={{ padding: "8px 0" }}>
        <p
          style={{
            color: "#8B1D1D",
            background: "#FBE6E4",
            border: "1px solid #C8524B",
            borderRadius: 12,
            padding: 12,
            margin: "0 0 12px",
          }}
        >
          {props.erro}
        </p>
        {props.onRetry && (
          <button class="btn-secondary" type="button" onClick={props.onRetry}>
            Tentar de novo
          </button>
        )}
      </div>
    );
  }
  if (props.carregando) {
    return <p style={{ color: "#57534C", margin: "8px 0" }}>Carregando...</p>;
  }
  if (props.empty) {
    return <p style={{ color: "#57534C", margin: "8px 0" }}>{props.emptyText ?? "Nada por aqui ainda."}</p>;
  }
  return <>{props.children}</>;
}
