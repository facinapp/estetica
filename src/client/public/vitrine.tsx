/** Página pública de uma clínica — /p/<slug>. Um link por empresa. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Profissional } from "../api";
import { MarcaTopo, SeloFacin } from "./marca";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function Vitrine() {
  const slug = window.location.pathname.split("/p/")[1]?.split("/")[0] ?? "";
  const [nome, setNome] = useState("");
  const [marca, setMarca] = useState<boolean | null>(null);
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    if (!slug) {
      setErro("Clínica não encontrada.");
      setCarregando(false);
      return;
    }
    setErro("");
    setCarregando(true);
    const qs = `?tenant=${encodeURIComponent(slug)}`;
    try {
      const loja = await api<{ nome: string; tenant: string; marca_facin?: boolean }>("GET", `/api/public/loja${qs}`);
      setNome(loja.nome || slug);
      setMarca(loja.marca_facin !== false);
      const procs = await api<{ procedimentos: Procedimento[] }>("GET", `/api/public/procedimentos${qs}`);
      setProcedimentos(procs.procedimentos);
      const profs = await api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`);
      setProfissionais(profs.profissionais);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar a clínica.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, [slug]);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px" }}>
      <header style={{ padding: "24px 0 8px" }}>
        {marca !== false && <MarcaTopo marca={marca} style={{ margin: 0 }} />}
        <h1 style={{ margin: "12px 0 8px", fontSize: 32, lineHeight: 1.15, letterSpacing: "-0.02em" }}>
          {nome || (carregando ? "..." : "Clínica")}
        </h1>
        <p style={{ margin: 0, color: "#4A4640", fontSize: 17 }}>
          Escolha o procedimento, a profissional e o horário. Sem aplicativo, sem cadastro.
        </p>
      </header>

      <a href={`/agendar?tenant=${encodeURIComponent(slug)}`} class="btn-primary" style={{ textDecoration: "none", margin: "20px 0" }}>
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

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <SeloFacin marca={marca} />
        <p style={{ margin: "12px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
        </p>
      </footer>
    </div>
  );
}
