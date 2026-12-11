/**
 * Marca facin nas páginas públicas. No plano grátis aparece o "facin" no
 * topo e a linha "Horário marcado com o facin"; no plano pago as duas
 * somem e o topo mostra só o nome da clínica. Enquanto a loja carrega,
 * nada de marca aparece (sem piscar a marca para quem paga).
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

export interface MarcaPublica {
  /** null = ainda carregando. */
  marca: boolean | null;
  nome: string;
}

export function useMarcaPublica(qs: string): MarcaPublica {
  const [estado, setEstado] = useState<MarcaPublica>({ marca: null, nome: "" });
  useEffect(() => {
    api<{ nome?: string; marca_facin?: boolean }>("GET", `/api/public/loja${qs}`)
      .then((l) => setEstado({ marca: l.marca_facin !== false, nome: l.nome || "" }))
      .catch(() => setEstado({ marca: true, nome: "" }));
  }, [qs]);
  return estado;
}

export function MarcaTopo(props: { marca: boolean | null; nome?: string; class?: string; style?: Record<string, string | number> }) {
  const base = { fontWeight: 700, fontSize: 28, color: "#12663D", letterSpacing: "-0.02em", minHeight: 34, ...props.style };
  if (props.marca === true) return <p class={props.class} style={base}>facin</p>;
  if (props.marca === false && props.nome) {
    return <p class={props.class} style={{ ...base, fontSize: 20, lineHeight: "34px" }}>{props.nome}</p>;
  }
  return <p class={props.class} style={base} aria-hidden="true" />;
}

export function SeloFacin(props: { marca: boolean | null; claro?: boolean }) {
  if (props.marca !== true) return null;
  return (
    <a
      href="https://estetica.facin.app"
      target="_blank"
      rel="noreferrer"
      class={props.claro ? "selo-facin selo-facin-claro" : "selo-facin"}
    >
      <span class="selo-facin-ponto" aria-hidden="true" />
      Horário marcado com o <strong>facin</strong>
    </a>
  );
}
