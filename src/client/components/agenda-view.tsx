/** Tela Agenda — lista do dia, criar e editar status de agendamentos. */
import { useEffect, useState } from "preact/hooks";
import { api, type Agendamento, type Procedimento, type Profissional } from "../api";
import { anamneseResumo, formatBRL, hojeISO, statusPill, type ScreenId } from "../lib/format";
import { dataVirada, recarregarPlano, usePlano } from "../lib/plano";
import { DateInput, parseDateInput, formatDateInput } from "./date-input";
import { Banner, Card, EmptyState, ErrorState, RowActions, ScreenHeader, SkeletonList, TouchButton } from "./ui";

export function AgendaView(props: { onIr?: (tela: ScreenId) => void }) {
  const plano = usePlano();
  const podeCriar = plano?.pode_criar_atendimento !== false;
  const [data, setData] = useState(hojeISO());
  const [lista, setLista] = useState<Agendamento[]>([]);
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [criando, setCriando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [forma, setForma] = useState<Record<number, string>>({});
  const [novo, setNovo] = useState({
    nome: "", telefone: "", procedimento_id: 0, profissional_id: 0, data: hojeISO(), hora: "09:00",
  });

  async function carregar(d: string) {
    setErro("");
    setCarregando(true);
    try {
      const a = await api<{ agendamentos: Agendamento[] }>("GET", `/api/owner/agendamentos?data=${d}`);
      setLista(a.agendamentos);
      const procs = await api<{ procedimentos: Procedimento[] }>("GET", "/api/owner/procedimentos");
      setProcedimentos(procs.procedimentos.filter((p) => (p.ativo ?? 1) === 1));
      const profs = await api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais");
      setProfissionais(profs.profissionais);
    } catch (e) {
      setErro((e as Error).message);
      setLista([]);
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  async function criar() {
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      const r = await api<{ identifier: string }>("POST", "/api/owner/agendamentos", {
        nome: novo.nome,
        telefone: novo.telefone,
        procedimento_id: novo.procedimento_id,
        profissional_id: novo.profissional_id,
        data: novo.data,
        hora: novo.hora,
      });
      setOk(`Agendamento ${r.identifier} criado.`);
      setNovo({ nome: "", telefone: "", procedimento_id: 0, profissional_id: 0, data, hora: "09:00" });
      setCriando(false);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  async function mudarStatus(id: number, status: string) {
    setErro("");
    setOk("");
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const f = forma[id];
        if (!f) { setErro("Escolha a forma de pagamento para concluir."); return; }
        body.forma_pagamento = f;
      }
      await api("PATCH", `/api/owner/agendamentos/${id}/status`, body);
      if (status === "concluido") recarregarPlano();
      setOk(status === "cancelado" ? "Agendamento cancelado." : status === "confirmado" ? "Agendamento confirmado." : "Atendimento concluído.");
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (carregando && lista.length === 0 && !erro) {
    return (
      <div>
        <ScreenHeader title="Agenda" subtitle="Horários do dia e novos atendimentos." />
        <SkeletonList rows={4} />
      </div>
    );
  }

  if (erro && lista.length === 0 && !carregando) {
    return (
      <div>
        <ScreenHeader title="Agenda" />
        <ErrorState message={erro} onRetry={() => carregar(data)} />
      </div>
    );
  }

  return (
    <div>
      <ScreenHeader
        title="Agenda"
        subtitle="Crie e acompanhe os horários do dia."
        action={!criando && podeCriar && (
          <TouchButton
            variant="primary"
            style={{ width: "auto", padding: "0 16px" }}
            onClick={() => { setCriando(true); setNovo((n) => ({ ...n, data })); }}
          >
            Novo
          </TouchButton>
        )}
      />
      <div style={{ marginBottom: 16 }}>
        <DateInput
          value={formatDateInput(data)}
          onChange={(v) => {
            const iso = parseDateInput(v);
            if (iso) {
              setData(iso);
              setNovo((n) => ({ ...n, data: iso }));
            }
          }}
        />
      </div>
      {erro && <Banner kind="error">{erro}</Banner>}
      {ok && <Banner kind="ok">{ok}</Banner>}

      {!podeCriar && plano && (
        <Card muted style={{ marginBottom: 16 }}>
          <p class="item-title">Novos agendamentos voltam em {dataVirada(plano.proxima_virada)}</p>
          <p class="item-meta">
            O plano grátis chegou a {plano.teto} atendimentos concluídos neste mês. Os horários já marcados seguem aqui para confirmar, concluir ou remarcar.
          </p>
          {props.onIr && (
            <button type="button" class="link-btn" style={{ marginTop: 8 }} onClick={() => props.onIr?.("plano")}>Ver o plano da clínica</button>
          )}
        </Card>
      )}

      {criando && podeCriar && (
        <Card style={{ marginBottom: 16 }}>
          <p class="item-title" style={{ marginBottom: 12 }}>Novo agendamento</p>
          <label class="label">Nome da cliente</label>
          <input class="field" placeholder="Nome completo" value={novo.nome} onInput={(e) => setNovo({ ...novo, nome: (e.target as HTMLInputElement).value })} />
          <div style={{ marginTop: 12 }}>
            <label class="label">Telefone com DDD</label>
            <input class="field" inputMode="tel" placeholder="(00) 00000-0000" value={novo.telefone} onInput={(e) => setNovo({ ...novo, telefone: (e.target as HTMLInputElement).value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Procedimento</label>
            <select class="field" value={novo.procedimento_id} onChange={(e) => setNovo({ ...novo, procedimento_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha</option>
              {procedimentos.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div style={{ marginTop: 12 }}>
            <label class="label">Profissional</label>
            <select class="field" value={novo.profissional_id} onChange={(e) => setNovo({ ...novo, profissional_id: Number((e.target as HTMLSelectElement).value) })}>
              <option value={0}>Escolha</option>
              {profissionais.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div class="field-row" style={{ marginTop: 12 }}>
            <div style={{ flex: 1 }}>
              <label class="label">Data (AAAA-MM-DD)</label>
              <input class="field" value={novo.data} onInput={(e) => setNovo({ ...novo, data: (e.target as HTMLInputElement).value })} />
            </div>
            <div style={{ flex: 1 }}>
              <label class="label">Hora (HH:MM)</label>
              <input class="field" value={novo.hora} onInput={(e) => setNovo({ ...novo, hora: (e.target as HTMLInputElement).value })} />
            </div>
          </div>
          <RowActions>
            <TouchButton
              variant="primary"
              style={{ flex: 1 }}
              disabled={salvando || !novo.nome || !novo.telefone || !novo.procedimento_id || !novo.profissional_id}
              onClick={criar}
            >
              {salvando ? "Criando..." : "Criar agendamento"}
            </TouchButton>
            <TouchButton style={{ flex: 1 }} onClick={() => setCriando(false)}>Cancelar</TouchButton>
          </RowActions>
        </Card>
      )}

      {lista.length === 0 && !criando && (
        <EmptyState
          title="Agenda livre neste dia"
          body="Crie um horário na mão ou espere a cliente marcar pela página pública."
          actionLabel={podeCriar ? "Criar agendamento" : undefined}
          onAction={podeCriar ? () => setCriando(true) : undefined}
        />
      )}

      {lista.map((b) => {
        const pill = statusPill(b.status);
        const anamnese = anamneseResumo(b);
        return (
          <Card key={b.id} style={{ marginBottom: 12 }}>
            <div class="row-between">
              <p class="item-title">{b.cliente_name}</p>
              <span class="pill" style={{ background: pill.bg, color: pill.color }}>{pill.label}</span>
            </div>
            <p class="item-meta">{b.procedimento_name} com {b.profissional_name}</p>
            <p class="font-mono item-meta">
              {b.start_time} às {b.end_time} · {formatBRL(b.total)}
            </p>
            <p class="item-meta">Código {b.identifier} · {b.cliente_phone}</p>
            {anamnese && <p class="banner-ok" style={{ marginTop: 8, fontSize: 13 }}>Anamnese · {anamnese}</p>}
            <RowActions>
              {b.status === "agendado" && (
                <TouchButton style={{ flex: 1 }} onClick={() => mudarStatus(b.id, "confirmado")}>Confirmar</TouchButton>
              )}
              {b.status === "confirmado" && (
                <>
                  <select
                    class="field"
                    style={{ height: 48, flex: 1 }}
                    value={forma[b.id] ?? ""}
                    onChange={(e) => setForma({ ...forma, [b.id]: (e.target as HTMLSelectElement).value })}
                  >
                    <option value="">Pagamento...</option>
                    <option value="pix">Pix</option>
                    <option value="dinheiro">Dinheiro</option>
                    <option value="cartao">Cartão</option>
                  </select>
                  <TouchButton variant="primary" style={{ flex: 1 }} onClick={() => mudarStatus(b.id, "concluido")}>Concluir</TouchButton>
                </>
              )}
              {(b.status === "agendado" || b.status === "confirmado") && (
                <TouchButton style={{ flex: 1 }} onClick={() => mudarStatus(b.id, "cancelado")}>Cancelar</TouchButton>
              )}
            </RowActions>
          </Card>
        );
      })}
    </div>
  );
}
