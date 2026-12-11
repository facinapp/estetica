/** Landing pública da estética — imagem real, dados do negócio, procedimentos. */
import { useEffect, useState } from "preact/hooks";
import { api, type Procedimento, type Profissional } from "../api";
import { formatBRL } from "../lib/format";
import { SeloFacin } from "./marca";

type HorarioDia = { aberto: boolean; inicio: string; fim: string };

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const HERO_IMG =
  "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?auto=format&fit=crop&w=1600&q=80";

export function Landing() {
  const params = new URLSearchParams(window.location.search);
  const tenantParam = params.get("tenant") ?? "";
  const qs = tenantParam ? `?tenant=${encodeURIComponent(tenantParam)}` : "";
  const agendarHref = tenantParam ? `/agendar?tenant=${encodeURIComponent(tenantParam)}` : "/agendar";

  const [nome, setNome] = useState("");
  const [marca, setMarca] = useState<boolean | null>(null);
  const [endereco, setEndereco] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [horarios, setHorarios] = useState<Record<string, HorarioDia>>({});
  const [procedimentos, setProcedimentos] = useState<Procedimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);

  async function carregar() {
    setErro("");
    setCarregando(true);
    try {
      const loja = await api<{
        nome: string;
        endereco?: string;
        whatsapp?: string;
        horarios?: Record<string, HorarioDia>;
        marca_facin?: boolean;
      }>("GET", `/api/public/loja${qs}`);
      setNome(loja.nome || "");
      setMarca(loja.marca_facin !== false);
      setEndereco(loja.endereco || "");
      setWhatsapp(loja.whatsapp || "");
      setHorarios(loja.horarios || {});
      const procs = await api<{ procedimentos: Procedimento[] }>("GET", `/api/public/procedimentos${qs}`);
      setProcedimentos(procs.procedimentos);
      const profs = await api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`);
      setProfissionais(profs.profissionais);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar a página.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  const abertos = DIAS.map((label, i) => {
    const h = horarios[String(i)];
    if (!h?.aberto) return null;
    return `${label} ${h.inicio}–${h.fim}`;
  }).filter(Boolean) as string[];

  return (
    <div class="landing">
      <section
        class="landing-hero"
        style={{
          backgroundImage: `linear-gradient(180deg, rgba(18,24,20,0.35) 0%, rgba(18,24,20,0.72) 100%), url(${HERO_IMG})`,
        }}
      >
        <div class="landing-hero-inner">
          <p class="landing-brand" style={{ visibility: marca === true ? "visible" : "hidden" }}>facin</p>
          <h1 class="landing-name">{nome || (carregando ? "…" : "Clínica")}</h1>
          <p class="landing-tagline">
            Escolha o procedimento, a profissional e o horário. Sem aplicativo, sem cadastro.
          </p>
          <a href={agendarHref} class="btn-primary landing-cta">Agendar procedimento</a>
        </div>
      </section>

      <div class="landing-body">
        {(endereco || abertos.length > 0 || whatsapp) && (
          <section class="landing-info">
            {endereco && (
              <div>
                <p class="label">Endereço</p>
                <p class="item-title" style={{ fontWeight: 500 }}>{endereco}</p>
              </div>
            )}
            {abertos.length > 0 && (
              <div style={{ marginTop: endereco ? 16 : 0 }}>
                <p class="label">Horários</p>
                <p class="item-meta" style={{ lineHeight: 1.55 }}>{abertos.join(" · ")}</p>
              </div>
            )}
            {whatsapp && (
              <div style={{ marginTop: 16 }}>
                <p class="label">WhatsApp</p>
                <p class="item-meta">{whatsapp}</p>
              </div>
            )}
          </section>
        )}

        {erro && (
          <div style={{ marginTop: 20 }}>
            <p class="banner-error">{erro}</p>
            <button type="button" class="btn-secondary" style={{ marginTop: 12 }} onClick={carregar}>Tentar de novo</button>
          </div>
        )}

        <h2 class="section-title">Procedimentos</h2>
        {!carregando && procedimentos.length === 0 && !erro && (
          <p class="muted">Nenhum procedimento cadastrado ainda.</p>
        )}
        {procedimentos.map((p) => (
          <div key={p.id} class="card" style={{ marginBottom: 12 }}>
            <div class="row-between" style={{ gap: 12 }}>
              <div>
                <p class="item-title">{p.name}</p>
                <p class="item-meta">{p.description}</p>
                <p class="item-meta" style={{ marginTop: 8 }}>{p.duration} min</p>
              </div>
              <p class="font-mono item-price" style={{ whiteSpace: "nowrap" }}>
                {formatBRL(p.price)}
              </p>
            </div>
          </div>
        ))}

        <h2 class="section-title">Profissionais</h2>
        {!carregando && profissionais.length === 0 && !erro && (
          <p class="muted">Nenhuma profissional cadastrada ainda.</p>
        )}
        {profissionais.map((prof) => (
          <div key={prof.id} class="card" style={{ marginBottom: 12 }}>
            <p class="item-title">{prof.name}</p>
            <p class="item-meta">{prof.title}</p>
          </div>
        ))}

        <div class="card landing-note">
          <p class="item-title">O preço já está na tela.</p>
          <p class="item-meta" style={{ marginTop: 6 }}>
            Cada procedimento mostra o valor e a duração. Você escolhe sabendo quanto tempo e quanto custa.
          </p>
        </div>

        <footer class="landing-footer">
          <SeloFacin marca={marca} />
          <p style={{ marginTop: 12 }}>
            <a href="/privacidade">Política de Privacidade</a>
            {" · "}
            <a href="/painel">Painel da dona</a>
          </p>
        </footer>
      </div>
    </div>
  );
}
