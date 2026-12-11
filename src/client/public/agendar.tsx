/** Agenda pública em 3 passos: procedimento, horário, seus dados. */
import { useEffect, useState } from "preact/hooks";
import { MarcaTopo, SeloFacin, useMarcaPublica } from "./marca";
import { api, type Procedimento, type Profissional, type Agendamento } from "../api";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatPhone(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function formatDate(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 8);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

function parseDateBR(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatISODateBR(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

interface Slot {
  hora: string;
  profissionais: { id: number; name: string }[];
}

export function Agendar() {
  const params = new URLSearchParams(window.location.search);
  const tenantParam = params.get("tenant") ?? "";
  const [passo, setPasso] = useState(1);
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [procedimentoId, setProcedimentoId] = useState(0);
  const [profissionalId, setProfissionalId] = useState(0);
  const [data, setData] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [hora, setHora] = useState("");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [observacoes, setObservacoes] = useState("");
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [sucesso, setSucesso] = useState<null | {
    identifier: string; credito_origem: string;
    total: number; sinal_valor: number; pix_payload: string; booking: Agendamento | null;
  }>(null);
  const [meus, setMeus] = useState<Agendamento[] | null>(null);
  const [telefoneConsulta, setTelefoneConsulta] = useState("");
  const [cancelando, setCancelando] = useState("");

  const qs = tenantParam ? `?tenant=${encodeURIComponent(tenantParam)}` : "";
  const loja = useMarcaPublica(qs);

  useEffect(() => {
    setCarregando(true);
    api<{ procedimentos: Procedimento[] }>("GET", `/api/public/procedimentos${qs}`)
      .then((d) => { setProcedimentos(d.procedimentos); setErro(""); })
      .catch((e) => setErro(e.message || "Não foi possível carregar os procedimentos."))
      .finally(() => setCarregando(false));
  }, []);

  async function carregarProfissionais(procId: number) {
    try {
      const d = await api<{ profissionais: Profissional[] }>(
        "GET",
        `/api/public/profissionais?procedimento_id=${procId}${tenantParam ? `&tenant=${encodeURIComponent(tenantParam)}` : ""}`,
      );
      setProfissionais(d.profissionais);
    } catch {
      setProfissionais([]);
    }
  }

  async function buscarHorarios(procId: number, profissional: number, dataBR: string) {
    const iso = parseDateBR(dataBR);
    if (!iso) return;
    setCarregando(true);
    setErro("");
    try {
      const d = await api<{ horarios: Slot[] }>(
        "GET",
        `/api/public/disponibilidade?procedimento_id=${procId}&profissional_id=${profissional}&data=${iso}${tenantParam ? `&tenant=${encodeURIComponent(tenantParam)}` : ""}`,
      );
      setSlots(d.horarios);
    } catch (e) {
      setErro((e as Error).message);
      setSlots([]);
    } finally {
      setCarregando(false);
    }
  }

  function escolherProcedimento(id: number) {
    setProcedimentoId(id);
    setProfissionalId(0);
    setHora("");
    setSlots([]);
    setPasso(2);
    carregarProfissionais(id);
  }

  async function confirmar() {
    setErro("");
    setCarregando(true);
    try {
      const iso = parseDateBR(data);
      if (!iso) throw new Error("Data inválida.");
      const d = await api<{
        identifier: string; credito_origem: string;
        total: number; sinal_valor: number; pix_payload: string; booking: Agendamento | null;
      }>("POST", `/api/public/agendamentos${qs}`, {
        nome, telefone, email: email || undefined,
        procedimento_id: procedimentoId, profissional_id: profissionalId,
        data: iso, hora, observacoes, termo_aceito: termo,
      });
      setSucesso(d);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  const procedimento = procedimentos.find((a) => a.id === procedimentoId);
  const profissional = profissionais.find((p) => p.id === profissionalId);

  async function buscarMeus(tel?: string) {
    const phone = tel || telefoneConsulta;
    setTelefoneConsulta(phone);
    setErro("");
    setCarregando(true);
    try {
      const d = await api<{ agendamentos: Agendamento[] }>(
        "GET",
        `/api/public/meus-agendamentos?telefone=${encodeURIComponent(phone)}${tenantParam ? `&tenant=${encodeURIComponent(tenantParam)}` : ""}`,
      );
      setMeus(d.agendamentos);
    } catch (e) {
      setErro((e as Error).message);
      setMeus([]);
    } finally {
      setCarregando(false);
    }
  }

  async function cancelarPublico(identifier: string, telefoneOverride?: string) {
    const phone = telefoneOverride || telefoneConsulta || sucesso?.booking?.cliente_phone || telefone;
    setTelefoneConsulta(phone);
    setErro("");
    setCancelando(identifier);
    try {
      await api("POST", `/api/public/agendamentos/${encodeURIComponent(identifier)}/cancelar${qs}`, {
        telefone: phone,
      });
      if (meus) await buscarMeus(phone);
      else if (sucesso) {
        setSucesso({ ...sucesso, booking: sucesso.booking ? { ...sucesso.booking, status: "cancelado" } : null });
      }
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCancelando("");
    }
  }

  if (meus !== null) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
        <MarcaTopo marca={loja.marca} nome={loja.nome} style={{ margin: "24px 0 8px" }} />
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Seus agendamentos</h1>
        {erro && (
          <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
            {erro}
          </p>
        )}
        {carregando && <p style={{ color: "#57534C" }}>Carregando...</p>}
        {!carregando && meus.length === 0 && <p style={{ color: "#57534C" }}>Nenhum agendamento neste telefone.</p>}
        {meus.map((b) => (
          <div key={b.id} class="card" style={{ marginBottom: 12 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{b.procedimento_name}</p>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              {formatISODateBR(b.scheduled_date)} às {b.start_time} · {b.profissional_name}
            </p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 13 }}>
              Código {b.identifier} · {b.status}
            </p>
            {(b.status === "agendado" || b.status === "confirmado") && (
              <button
                class="btn-secondary"
                type="button"
                style={{ marginTop: 12, height: 44 }}
                disabled={cancelando === b.identifier}
                onClick={() => cancelarPublico(b.identifier)}
              >
                {cancelando === b.identifier ? "Cancelando..." : "Cancelar agendamento"}
              </button>
            )}
          </div>
        ))}
        <button class="btn-secondary" type="button" style={{ marginTop: 12 }} onClick={() => setMeus(null)}>
          Voltar
        </button>
      </div>
    );
  }

  if (sucesso) {
    const tel = sucesso.booking?.cliente_phone || telefone;
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
        <MarcaTopo marca={loja.marca} nome={loja.nome} style={{ margin: "24px 0 8px" }} />
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Horário reservado</h1>
        <p style={{ color: "#4A4640", fontSize: 17 }}>
          Seu atendimento está marcado. A clínica confirma por WhatsApp.
        </p>
        {erro && (
          <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
            {erro}
          </p>
        )}
        <div class="card" style={{ marginTop: 20 }}>
          <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>Seu código</p>
          <p class="font-mono" style={{ margin: "4px 0 0", fontSize: 24, fontWeight: 700 }}>{sucesso.identifier}</p>
          {sucesso.booking && (
            <p style={{ margin: "12px 0 0", color: "#4A4640" }}>
              {sucesso.booking.procedimento_name} com {sucesso.booking.profissional_name}, {formatISODateBR(sucesso.booking.scheduled_date)} às {sucesso.booking.start_time}
            </p>
          )}
          <p style={{ margin: "8px 0 0", color: "#4A4640" }}>
            {sucesso.credito_origem === "pacote" && "Pago com o seu pacote de sessões."}
            {sucesso.credito_origem === "avulso" && `Total: ${formatBRL(sucesso.total)}. Pague na clínica.`}
          </p>
          {sucesso.booking?.status === "cancelado" && (
            <p style={{ margin: "8px 0 0", color: "#8B1D1D" }}>Este agendamento foi cancelado.</p>
          )}
        </div>
        {sucesso.pix_payload && (
          <div class="card" style={{ marginTop: 12 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>Sinal via Pix: {formatBRL(sucesso.sinal_valor)}</p>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              Copie o código e pague no aplicativo do seu banco.
            </p>
            <p class="font-mono" style={{ margin: "12px 0 0", fontSize: 12, wordBreak: "break-all", color: "#57534C" }}>
              {sucesso.pix_payload}
            </p>
            <button
              class="btn-secondary"
              type="button"
              style={{ marginTop: 12 }}
              onClick={() => navigator.clipboard?.writeText(sucesso.pix_payload)}
            >
              Copiar código Pix
            </button>
          </div>
        )}
        {sucesso.booking?.status !== "cancelado" && (
          <button
            class="btn-secondary"
            type="button"
            style={{ marginTop: 12 }}
            disabled={!!cancelando}
            onClick={() => cancelarPublico(sucesso.identifier, tel)}
          >
            {cancelando ? "Cancelando..." : "Cancelar este agendamento"}
          </button>
        )}
        <button
          class="btn-secondary"
          type="button"
          style={{ marginTop: 12 }}
          onClick={() => buscarMeus(tel)}
        >
          Ver meus agendamentos
        </button>
        <a href={`/agendar${qs}`} class="btn-primary" style={{ textDecoration: "none", marginTop: 20 }}>
          Agendar outro procedimento
        </a>
        <p style={{ marginTop: 16, textAlign: "center" }}>
          <a href={tenantParam ? `/p/${encodeURIComponent(tenantParam)}` : "/"} style={{ color: "#12663D" }}>
            Voltar para a página da clínica
          </a>
        </p>
        <div style={{ marginTop: 24, textAlign: "center" }}>
          <SeloFacin marca={loja.marca} />
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      <MarcaTopo marca={loja.marca} nome={loja.nome} style={{ margin: "24px 0 4px" }} />
      <h1 style={{ fontSize: 28, margin: "0 0 4px" }}>Agende seu procedimento</h1>
      <p style={{ color: "#57534C", margin: "0 0 20px" }}>
        {passo === 1 && "1 Procedimento"}
        {passo === 2 && "2 Horário"}
        {passo === 3 && "3 Seus dados"}
      </p>

      {erro && (
        <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
          {erro}
        </p>
      )}

      {passo === 1 && (
        <div>
          <p style={{ color: "#4A4640" }}>Qual procedimento você quer fazer?</p>
          {carregando && <p style={{ color: "#57534C" }}>Carregando...</p>}
          {!carregando && !erro && procedimentos.length === 0 && (
            <p style={{ color: "#57534C" }}>Nenhum procedimento disponível.</p>
          )}
          {!carregando && erro && (
            <button class="btn-secondary" type="button" onClick={() => {
              setCarregando(true);
              api<{ procedimentos: Procedimento[] }>("GET", `/api/public/procedimentos${qs}`)
                .then((d) => { setProcedimentos(d.procedimentos); setErro(""); })
                .catch((e) => setErro(e.message || "Não foi possível carregar os procedimentos."))
                .finally(() => setCarregando(false));
            }}>
              Tentar de novo
            </button>
          )}
          {procedimentos.map((a) => (
            <button
              key={a.id}
              class="card"
              style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
              onClick={() => escolherProcedimento(a.id)}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{a.name}</p>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.description}</p>
                  <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>
                    {a.duration} min
                  </p>
                </div>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>{formatBRL(a.price)}</p>
              </div>
            </button>
          ))}
        </div>
      )}

      {passo === 2 && procedimento && (
        <div>
          <div class="card" style={{ marginBottom: 16 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{procedimento.name}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {procedimento.duration} min · {formatBRL(procedimento.price)}
            </p>
            <button
              style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "8px 0 0", cursor: "pointer" }}
              onClick={() => setPasso(1)}
            >
              Trocar de procedimento
            </button>
          </div>

          <label class="label" htmlFor="profissional">Profissional</label>
          <select
            id="profissional"
            class="field"
            value={profissionalId}
            onChange={(e) => {
              const id = Number((e.target as HTMLSelectElement).value);
              setProfissionalId(id);
              setHora("");
              if (data) buscarHorarios(procedimentoId, id, data);
            }}
          >
            <option value={0}>Qualquer profissional</option>
            {profissionais.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {p.title}</option>
            ))}
          </select>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="data">Data</label>
            <input
              id="data"
              class="field"
              inputMode="numeric"
              placeholder="DD/MM/AAAA"
              value={data}
              onInput={(e) => {
                const v = formatDate((e.target as HTMLInputElement).value);
                setData(v);
                setHora("");
                if (v.length === 10) buscarHorarios(procedimentoId, profissionalId, v);
              }}
            />
          </div>

          {carregando && <p style={{ color: "#57534C" }}>Buscando horários...</p>}
          {slots.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <p class="label">Horários livres</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {slots.map((s) => (
                  <button
                    key={s.hora}
                    class="font-mono"
                    style={{
                      height: 52, minWidth: 88, borderRadius: 12, cursor: "pointer",
                      border: hora === s.hora ? "2px solid #12663D" : "1px solid #B5AEA0",
                      background: hora === s.hora ? "#E3F1EA" : "#FAF8F4",
                      fontWeight: 600, fontSize: 15,
                    }}
                    onClick={() => setHora(s.hora)}
                  >
                    {s.hora}
                  </button>
                ))}
              </div>
            </div>
          )}
          {data.length === 10 && !carregando && slots.length === 0 && (
            <p style={{ color: "#57534C" }}>Sem horário livre neste dia. Tente outra data.</p>
          )}

          <button
            class="btn-primary"
            style={{ marginTop: 20 }}
            disabled={!hora}
            onClick={() => setPasso(3)}
          >
            Continuar
          </button>
        </div>
      )}

      {passo === 3 && procedimento && (
        <div>
          <div class="card" style={{ marginBottom: 16 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{procedimento.name}{profissional ? ` com ${profissional.name}` : ""}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
              {formatISODateBR(parseDateBR(data) ?? "")} às {hora} · {formatBRL(procedimento.price)}
            </p>
            <button
              style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "8px 0 0", cursor: "pointer" }}
              onClick={() => setPasso(2)}
            >
              Trocar o horário
            </button>
          </div>

          <label class="label" htmlFor="nome">Seu nome</label>
          <input
            id="nome"
            class="field"
            placeholder="Nome completo"
            value={nome}
            onInput={(e) => setNome((e.target as HTMLInputElement).value)}
          />

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="telefone">Telefone com DDD</label>
            <input
              id="telefone"
              class="field"
              inputMode="tel"
              placeholder="(00) 00000-0000"
              value={telefone}
              onInput={(e) => setTelefone(formatPhone((e.target as HTMLInputElement).value))}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="email">E-mail (opcional)</label>
            <input
              id="email"
              class="field"
              inputMode="email"
              placeholder="seu@email.com"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label class="label" htmlFor="obs">Observações (opcional)</label>
            <input
              id="obs"
              class="field"
              placeholder="Alergia, gestação ou pedido especial?"
              value={observacoes}
              onInput={(e) => setObservacoes((e.target as HTMLInputElement).value)}
            />
          </div>

          <label style={{ display: "flex", gap: 10, marginTop: 20, alignItems: "flex-start", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={termo}
              onChange={(e) => setTermo((e.target as HTMLInputElement).checked)}
              style={{ width: 20, height: 20, marginTop: 2, accentColor: "#12663D" }}
            />
            <span style={{ fontSize: 14, color: "#4A4640" }}>
              Li e aceito o termo de responsabilidade: informo à profissional qualquer alergia,
              uso de ácido ou remédio na pele e gestação antes do atendimento.
            </span>
          </label>

          <button class="btn-primary" style={{ marginTop: 20 }} disabled={carregando || !termo} onClick={confirmar}>
            {carregando ? "Confirmando..." : "Confirmar agendamento"}
          </button>
        </div>
      )}

      <p style={{ marginTop: 24, textAlign: "center", color: "#57534C", fontSize: 14 }}>
        <a href={tenantParam ? `/p/${encodeURIComponent(tenantParam)}` : "/"} style={{ color: "#12663D" }}>
          Voltar para a página da clínica
        </a>
      </p>
    </div>
  );
}
