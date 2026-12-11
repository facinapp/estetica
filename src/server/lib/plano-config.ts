/**
 * Plano da clínica: o ÚNICO ponto de configuração de teto, carência,
 * recursos do plano pago e valores propostos.
 *
 * Valores de dinheiro aqui são PROPOSTA aguardando a decisão do dono do
 * facin. Nenhuma tela pode tratá-los como cobrança ativa: o app não cobra
 * nada, a ativação do plano pago é manual (suporte) e fica registrada no D1.
 */

export type PlanoId = "gratis" | "pago";

export type RecursoPago =
  | "relatorios"
  | "caixa_periodo"
  | "equipe"
  | "sem_marca"
  | "produtos";

export const PLANO_CONFIG = {
  /** Métrica de sucesso do segmento: atendimento concluído no mês. */
  metrica: "atendimentos",
  /** Mês da contagem calculado neste fuso (virada à meia-noite de Brasília). */
  fusoHorario: "America/Sao_Paulo",

  gratis: {
    /** Radar de mercado: teto grátis de 20 atendimentos concluídos por mês. */
    tetoAtendimentosMes: 20,
    usuariosPainel: 1,
  },
  pago: {
    /** null = ilimitado. O plano pago nunca trava a métrica. */
    tetoAtendimentosMes: null as number | null,
    usuariosPainelInclusos: 1,
  },

  /** Ao bater o teto, a clínica segue funcionando por esta janela. */
  carenciaHoras: 72,
  /** A partir desta fração do teto o painel avisa que está perto. */
  avisoFracao: 0.8,

  recursosPagos: ["relatorios", "caixa_periodo", "equipe", "sem_marca", "produtos"] as RecursoPago[],

  /** Add-ons permitidos pelo plano do segmento (nunca pacote de volume). */
  addons: {
    usuarioExtra: { maximo: 10 },
    unidadeExtra: { maximo: 5 },
  },

  precoProposto: {
    status: "proposta" as const,
    planoPagoMensal: 39.9,
    usuarioExtraMensal: 9.9,
    unidadeExtraMensal: 19.9,
  },
} as const;

export function tetoDoPlano(plano: PlanoId): number | null {
  return plano === "pago" ? PLANO_CONFIG.pago.tetoAtendimentosMes : PLANO_CONFIG.gratis.tetoAtendimentosMes;
}

export function recursoLiberado(plano: PlanoId, recurso: RecursoPago): boolean {
  return plano === "pago" || !PLANO_CONFIG.recursosPagos.includes(recurso);
}
