/** Formatação e helpers de UI compartilhados no painel. */

export function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function hojeISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function statusPill(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", label: "Agendado" };
    case "confirmado": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Confirmado" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", label: "Cancelado" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: status };
  }
}

export function anamneseResumo(b: {
  anamnese_alergias?: string;
  anamnese_acido_remedio?: string;
  anamnese_gestacao?: string;
  anamnese_procedimento_anterior?: string;
  anamnese_observacoes?: string;
}): string {
  const partes = [
    b.anamnese_alergias && `Alergias: ${b.anamnese_alergias}`,
    b.anamnese_acido_remedio && `Ácido/remédio: ${b.anamnese_acido_remedio}`,
    b.anamnese_gestacao && `Gestação: ${b.anamnese_gestacao}`,
    b.anamnese_procedimento_anterior && `Anterior: ${b.anamnese_procedimento_anterior}`,
    b.anamnese_observacoes && b.anamnese_observacoes,
  ].filter(Boolean);
  return partes.join(" · ");
}

export type ScreenId =
  | "hoje"
  | "agenda"
  | "clientes"
  | "procedimentos"
  | "profissionais"
  | "pacotes"
  | "produtos"
  | "caixa"
  | "lembretes"
  | "mensagens"
  | "relatorios"
  | "acessos"
  | "plano"
  | "ajustes";

export const MAIN_NAV: Array<{ id: ScreenId; label: string }> = [
  { id: "hoje", label: "Hoje" },
  { id: "agenda", label: "Agenda" },
  { id: "clientes", label: "Clientes" },
  { id: "caixa", label: "Caixa" },
];

/** `recurso`: item do plano pago (a casca mostra a etiqueta quando não liberado). */
export const MAIS_NAV: Array<{
  id: ScreenId;
  label: string;
  hint: string;
  recurso?: "relatorios" | "equipe" | "produtos";
}> = [
  { id: "plano", label: "Seu plano", hint: "Atendimentos do mês e o que está liberado" },
  { id: "procedimentos", label: "Procedimentos", hint: "Catálogo e preços" },
  { id: "profissionais", label: "Profissionais", hint: "Equipe e comissões" },
  { id: "pacotes", label: "Pacotes", hint: "Sessões com validade" },
  { id: "produtos", label: "Produtos", hint: "Estoque e venda no balcão", recurso: "produtos" },
  { id: "relatorios", label: "Relatórios", hint: "Receita por período e procedimento", recurso: "relatorios" },
  { id: "lembretes", label: "Lembretes", hint: "Confirmações e WhatsApp" },
  { id: "mensagens", label: "Mensagens", hint: "Avisos para clientes" },
  { id: "acessos", label: "Acessos", hint: "Quem entra no painel", recurso: "equipe" },
  { id: "ajustes", label: "Ajustes", hint: "Nome, horários e sinal" },
];
