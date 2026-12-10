/** Landing da estética — vitrine pública + entrada do agendamento. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Profissional } from "../api";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function Landing() {
  const [nome, setNome] = useState("");
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const loja = await api<{ nome: string }>("GET", "/api/public/loja");
      setNome(loja.nome || "Estética Piloto");
      const procs = await api<{ procedimentos: Procedimento[] }>("GET", "/api/public/procedimentos");
      setProcedimentos(procs.procedimentos);
      const profs = await api<{ profissionais: Profissional[] }>("GET", "/api/public/profissionais");
      setProfissionais(profs.profissionais);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar a página.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      <header style={{ padding: "24px 0 8px" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 28, color: "#12663D", letterSpacing: "-0.02em" }}>facin</p>
        <h1 style={{ margin: "12px 0 8px", fontSize: 32, lineHeight: 1.15, letterSpacing: "-0.02em" }}>
          {nome || (carregando ? "..." : "Clínica")}
        </h1>
        <p style={{ margin: 0, color: "#4A4640", fontSize: 17 }}>
          Escolha o procedimento, a profissional e o horário. Sem aplicativo, sem cadastro.
        </p>
      </header>

      <a href="/agendar" class="btn-primary" style={{ textDecoration: "none", margin: "20px 0" }}>
        Agendar procedimento
      </a>

      {erro && (
        <div>
          <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
            {erro}
          </p>
          <button class="btn-secondary" type="button" onClick={carregar}>Tentar de novo</button>
        </div>
      )}
      {carregando && !erro && <p style={{ color: "#57534C" }}>Carregando...</p>}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Procedimentos</h2>
      {!carregando && !erro && procedimentos.length === 0 && <p style={{ color: "#57534C" }}>Nenhum procedimento cadastrado ainda.</p>}
      {procedimentos.map((p) => (
        <div key={p.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{p.name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{p.description}</p>
              <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>
                {p.duration} min
              </p>
            </div>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>
              {formatBRL(p.price)}
            </p>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 20, margin: "28px 0 12px" }}>Profissionais</h2>
      {profissionais.map((prof) => (
        <div key={prof.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{prof.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{prof.title}</p>
        </div>
      ))}

      <div class="card" style={{ marginTop: 28, background: "#E3F1EA", border: "none" }}>
        <p style={{ margin: 0, fontWeight: 600 }}>O preço já está na tela.</p>
        <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 15 }}>
          Cada procedimento mostra o valor e a duração. Você escolhe sabendo quanto tempo e quanto custa.
        </p>
      </div>

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <p style={{ margin: 0 }}>estetica.facin.app é a plataforma de agendamento e gestão para clínicas de estética e sobrancelha.</p>
        <p style={{ margin: "8px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
          {" · "}
          <a href="/painel" style={{ color: "#12663D" }}>Painel da dona</a>
        </p>
      </footer>
    </div>
  );
}
