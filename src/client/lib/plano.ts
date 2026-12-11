/**
 * Plano da clínica no painel: estado compartilhado entre as telas.
 *
 * Uma única fonte (GET /api/owner/plano) alimenta o aviso da casca, o
 * medidor da tela Hoje, a tela Seu plano e as travas de recurso. Quem
 * conclui atendimento chama `recarregarPlano()` e todas as telas
 * atualizam juntas.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

export type Situacao = "livre" | "perto" | "carencia" | "bloqueado" | "ilimitado";
export type RecursoPago = "relatorios" | "caixa_periodo" | "equipe" | "sem_marca" | "produtos";

export interface EstadoPlano {
  plano: "gratis" | "pago";
  situacao: Situacao;
  mes: string;
  uso: number;
  teto: number | null;
  restante: number | null;
  percentual: number;
  carencia: { inicio: string; fim: string; restante_ms: number; horas: number } | null;
  pode_criar_atendimento: boolean;
  proxima_virada: string;
  recursos: Record<RecursoPago, boolean>;
  usuarios: { usados: number; limite: number };
  addons: { usuarios_extra: number; unidades_extra: number };
  ativacao: { ativado_em: string; origem: string; ativado_por: string } | null;
  marca_facin: boolean;
  regras: { teto_gratis: number; carencia_horas: number; usuarios_gratis: number };
}

let atual: EstadoPlano | null = null;
let pendente: Promise<EstadoPlano | null> | null = null;
const ouvintes = new Set<(e: EstadoPlano | null) => void>();

export function recarregarPlano(): Promise<EstadoPlano | null> {
  pendente = api<EstadoPlano>("GET", "/api/owner/plano")
    .then((e) => {
      atual = e;
      ouvintes.forEach((fn) => fn(e));
      return e;
    })
    .catch(() => atual)
    .finally(() => { pendente = null; });
  return pendente;
}

/** Ao sair do painel: a próxima sessão pode ser de outra clínica. */
export function limparPlano(): void {
  atual = null;
  ouvintes.forEach((fn) => fn(null));
}

export function usePlano(): EstadoPlano | null {
  const [estado, setEstado] = useState<EstadoPlano | null>(atual);
  useEffect(() => {
    ouvintes.add(setEstado);
    if (!atual && !pendente) recarregarPlano();
    return () => { ouvintes.delete(setEstado); };
  }, []);
  return estado;
}

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

export function nomeMes(mes: string): string {
  return MESES[Number(mes.slice(5, 7)) - 1] ?? "";
}

/** "1º de janeiro" a partir do instante da virada (Brasília). */
export function dataVirada(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 3 * 3600_000);
  const dia = d.getUTCDate();
  return `${dia === 1 ? "1º" : dia} de ${MESES[d.getUTCMonth()]}`;
}

export function dataBR(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(iso));
}

export function tempoRestante(ms: number): string {
  if (ms <= 0) return "menos de 1 minuto";
  const horas = Math.floor(ms / 3600_000);
  const minutos = Math.floor((ms % 3600_000) / 60_000);
  const dias = Math.floor(horas / 24);
  const h = horas % 24;
  if (dias > 0) return h > 0 ? `${dias} ${dias === 1 ? "dia" : "dias"} e ${h} h` : `${dias} ${dias === 1 ? "dia" : "dias"}`;
  if (horas > 0) return minutos > 0 ? `${horas} h e ${minutos} min` : `${horas} h`;
  return `${Math.max(1, minutos)} min`;
}

export type Tom = "ok" | "aviso" | "alerta" | "pago";

export function resumoSituacao(e: EstadoPlano, agora: number = Date.now()): { tom: Tom; titulo: string; corpo: string } {
  const mes = nomeMes(e.mes);
  const conta = `${e.uso} ${e.uso === 1 ? "atendimento concluído" : "atendimentos concluídos"} em ${mes}`;
  const restanteCarencia = e.carencia ? Math.max(0, new Date(e.carencia.fim).getTime() - agora) : 0;
  switch (e.situacao) {
    case "ilimitado":
      return { tom: "pago", titulo: "Atendimentos ilimitados", corpo: `${conta}. O plano pago não tem teto.` };
    case "livre":
      return {
        tom: "ok",
        titulo: `${e.restante} ${e.restante === 1 ? "atendimento livre" : "atendimentos livres"} em ${mes}`,
        corpo: `${conta}, de ${e.teto} do plano grátis. A contagem zera em ${dataVirada(e.proxima_virada)}.`,
      };
    case "perto":
      return {
        tom: "aviso",
        titulo: `Faltam ${e.restante} para o teto de ${mes}`,
        corpo: `${conta}, de ${e.teto}. Ao chegar no teto, a agenda segue aberta por mais ${e.regras.carencia_horas} horas.`,
      };
    case "carencia":
      return {
        tom: "aviso",
        titulo: `Teto atingido. Agenda aberta por mais ${tempoRestante(restanteCarencia)}`,
        corpo: `${conta}. Depois desse prazo, só novos agendamentos param até ${dataVirada(e.proxima_virada)}. Agenda marcada, caixa e fichas seguem normais.`,
      };
    case "bloqueado":
      return {
        tom: "alerta",
        titulo: `Novos agendamentos pausados até ${dataVirada(e.proxima_virada)}`,
        corpo: `${conta}, acima dos ${e.teto} do plano grátis. Agenda já marcada, caixa, fichas e anamnese seguem normais.`,
      };
  }
}

export const RECURSOS_INFO: Record<RecursoPago, { titulo: string; descricao: string }> = {
  relatorios: {
    titulo: "Relatórios",
    descricao: "Receita por período e por procedimento, mostrando onde a agenda rende mais.",
  },
  caixa_periodo: {
    titulo: "Caixa por período",
    descricao: "Fechamento da semana ou do mês e comissões detalhadas por profissional.",
  },
  equipe: {
    titulo: "Acessos da equipe",
    descricao: "Cada esteticista com o próprio login no painel.",
  },
  produtos: {
    titulo: "Venda de produtos",
    descricao: "Sérum, protetor e cosméticos de uso em casa vendidos no balcão, com estoque e alerta de estoque baixo.",
  },
  sem_marca: {
    titulo: "Página sem a marca facin",
    descricao: "Sua página pública e a confirmação do agendamento só com o nome da clínica.",
  },
};

export const GRATIS_PARA_SEMPRE = [
  "Página pública da clínica com agendamento em 3 passos",
  "Agenda do dia, procedimentos e clientes",
  "Ficha da cliente com histórico e anamnese",
  "Caixa do dia",
  "Lista Hora de voltar e lembretes pelo WhatsApp",
];
