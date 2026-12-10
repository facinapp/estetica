/** Mensagens da dona — avisos manuais para as clientes, com link wa.me. */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { LoadState } from "./load-state";

interface Mensagem {
  id: number;
  titulo: string;
  mensagem: string;
  enviar_apos: string;
  status: string;
  envios: number;
  enviados: number;
}

interface Envio {
  id: number;
  cliente_id: number;
  cliente_name: string;
  cliente_phone: string;
  status: string;
  mensagem: string;
  whatsapp_link: string;
}

export function MessagesView() {
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [titulo, setTitulo] = useState("");
  const [texto, setTexto] = useState("");
  const [aberta, setAberta] = useState<null | { id: number; titulo: string; envios: Envio[] }>(null);
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [criando, setCriando] = useState(false);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const d = await api<{ mensagens: Mensagem[] }>("GET", "/api/mensagens");
      setMensagens(d.mensagens);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar as mensagens.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function criar() {
    setErro("");
    setOk("");
    setCriando(true);
    try {
      await api("POST", "/api/mensagens", { titulo, mensagem: texto });
      setTitulo("");
      setTexto("");
      setOk("Mensagem criada.");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCriando(false);
    }
  }

  async function abrir(id: number, tituloMsg: string) {
    try {
      const d = await api<{ envios: Envio[] }>("GET", `/api/mensagens/${id}`);
      setAberta({ id, titulo: tituloMsg, envios: d.envios });
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function marcarEnviado(mensagemId: number, envioId: number) {
    try {
      await api("POST", `/api/mensagens/${mensagemId}/envios/${envioId}/enviado`);
      await abrir(mensagemId, aberta?.titulo ?? "");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "8px 0 4px" }}>Mensagens</h1>
      <p style={{ color: "#57534C", margin: "0 0 16px" }}>
        Escreva com {"{nome}"} e envie no WhatsApp do celular. Um toque abre o wa.me.
      </p>
      {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", borderRadius: 12, padding: 12 }}>{ok}</p>}
      <LoadState carregando={carregando} erro={erro} onRetry={carregar} />

      {!carregando && !erro && (
        <>
          <div class="card" style={{ marginBottom: 16 }}>
            <label class="label">Título</label>
            <input
              class="field"
              placeholder="Ex.: Novidade da semana"
              value={titulo}
              onInput={(e) => setTitulo((e.target as HTMLInputElement).value)}
            />
            <div style={{ marginTop: 12 }}>
              <label class="label">Mensagem</label>
              <textarea
                class="field"
                style={{ height: 100, paddingTop: 12, resize: "vertical" }}
                value={texto}
                onInput={(e) => setTexto((e.target as HTMLTextAreaElement).value)}
                placeholder="Oi, {nome}! Tudo bem?"
              />
            </div>
            <button class="btn-primary" type="button" style={{ marginTop: 16 }} disabled={criando || !titulo || !texto} onClick={criar}>
              {criando ? "Criando..." : "Criar mensagem"}
            </button>
          </div>

          {mensagens.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma mensagem criada ainda.</p>}
          {mensagens.map((m) => (
            <button
              key={m.id}
              type="button"
              class="card"
              style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer" }}
              onClick={() => abrir(m.id, m.titulo)}
            >
              <p style={{ margin: 0, fontWeight: 600 }}>{m.titulo}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                {m.enviados ?? 0}/{m.envios ?? 0} enviadas
              </p>
            </button>
          ))}

          {aberta && (
            <div class="card" style={{ marginTop: 8 }}>
              <p style={{ margin: 0, fontWeight: 700 }}>{aberta.titulo}</p>
              {aberta.envios.length === 0 && <p style={{ color: "#57534C", fontSize: 14 }}>Nenhum envio nesta mensagem.</p>}
              {aberta.envios.map((e) => (
                <div key={e.id} style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #E7E2D7" }}>
                  <p style={{ margin: 0, fontWeight: 600 }}>{e.cliente_name}</p>
                  <p style={{ margin: "4px 0", color: "#4A4640", fontSize: 14 }}>{e.mensagem}</p>
                  <div style={{ display: "flex", gap: 8 }}>
                    <a href={e.whatsapp_link} target="_blank" rel="noreferrer" class="btn-primary" style={{ textDecoration: "none", height: 44, flex: 1 }}>
                      Enviar no WhatsApp
                    </a>
                    <button class="btn-secondary" type="button" style={{ height: 44, flex: 1 }} onClick={() => marcarEnviado(aberta.id, e.id)}>
                      Marcar enviado
                    </button>
                  </div>
                </div>
              ))}
              <button
                type="button"
                style={{ background: "none", border: "none", color: "#12663D", fontWeight: 600, padding: "16px 0 0", cursor: "pointer" }}
                onClick={() => setAberta(null)}
              >
                Fechar
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
