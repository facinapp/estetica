/** Configurações da clínica — horários, antecedência, lembretes, sinal e Pix. */
import { useEffect, useState } from "preact/hooks";
import { api, getTenant, setToken, getToken } from "../api";
import { Banner, Card, ErrorState, ScreenHeader, SkeletonList, TouchButton } from "./ui";

interface DiaHorario {
  aberto: boolean;
  inicio: string;
  fim: string;
}

interface Settings {
  nome: string;
  whatsapp: string;
  endereco: string;
  antecedencia_minima_min: number;
  intervalo_min: number;
  horarios: Record<string, DiaHorario>;
  lembrete_janelas: number[];
  retorno_dias: number;
  sinal_tipo: string;
  sinal_valor: number;
  pix_chave: string;
  pix_nome: string;
  pix_cidade: string;
  dias_semana: string[];
}

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function SettingsView() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [slug, setSlug] = useState(getTenant() ?? "");
  const [slugEdit, setSlugEdit] = useState(getTenant() ?? "");
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);

  async function carregar() {
    setErro("");
    setOk("");
    setCarregando(true);
    setSettings(null);
    try {
      const data = await api<Settings>("GET", "/api/settings");
      setSettings(data);
      const atual = getTenant() ?? "";
      setSlug(atual);
      setSlugEdit(atual);
    } catch (e) {
      setErro((e as Error).message || "Não foi possível carregar os ajustes.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => { carregar(); }, []);

  async function salvar() {
    if (!settings) return;
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      await api("PUT", "/api/settings", settings);
      if (slugEdit && slugEdit !== slug) {
        const r = await api<{ tenant: string; token?: string }>("POST", "/api/auth/slug", { slug: slugEdit });
        setToken(r.token || getToken(), r.tenant);
        setSlug(r.tenant);
        setSlugEdit(r.tenant);
      }
      setOk("Configurações salvas.");
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  if (carregando || (erro && !settings)) {
    return (
      <div>
        <ScreenHeader title="Ajustes" subtitle="Nome, horários e sinal da clínica." />
        {carregando ? <SkeletonList rows={5} /> : <ErrorState message={erro} onRetry={carregar} />}
      </div>
    );
  }

  if (!settings) return null;

  return (
    <div>
      <ScreenHeader title="Ajustes" subtitle="Nome, horários e sinal da clínica." />
      {erro && <Banner kind="error">{erro}</Banner>}
      {ok && <Banner kind="ok">{ok}</Banner>}

      <h2 class="section-title" style={{ marginTop: 0 }}>A clínica</h2>
      <Card style={{ marginBottom: 16 }}>
        <label class="label" htmlFor="cfg-nome">Nome da clínica</label>
        <input id="cfg-nome" class="field" value={settings.nome} onInput={(e) => setSettings({ ...settings, nome: (e.target as HTMLInputElement).value })} />
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-wa">WhatsApp da clínica</label>
          <input id="cfg-wa" class="field" inputMode="tel" placeholder="(00) 00000-0000" value={settings.whatsapp} onInput={(e) => setSettings({ ...settings, whatsapp: (e.target as HTMLInputElement).value })} />
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-end">Endereço</label>
          <input id="cfg-end" class="field" placeholder="Rua, número, bairro" value={settings.endereco} onInput={(e) => setSettings({ ...settings, endereco: (e.target as HTMLInputElement).value })} />
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-slug">Endereço público (slug)</label>
          <input id="cfg-slug" class="field" value={slugEdit} onInput={(e) => setSlugEdit((e.target as HTMLInputElement).value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))} />
          <p class="item-meta" style={{ marginTop: 6 }}>Página pública: /p/{slugEdit || slug || "..."}</p>
        </div>
      </Card>

      <h2 class="section-title">Horários</h2>
      {DIAS.map((dia, i) => {
        const h = settings.horarios[String(i)] ?? { aberto: false, inicio: "07:00", fim: "21:00" };
        return (
          <Card key={dia} style={{ marginBottom: 8 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", minHeight: 48 }}>
              <input
                type="checkbox"
                checked={h.aberto}
                onChange={(e) => {
                  const aberto = (e.target as HTMLInputElement).checked;
                  setSettings({
                    ...settings,
                    horarios: { ...settings.horarios, [String(i)]: { ...h, aberto } },
                  });
                }}
                style={{ width: 20, height: 20, accentColor: "#12663D" }}
              />
              <span style={{ fontWeight: 600 }}>{dia}</span>
            </label>
            {h.aberto && (
              <div class="field-row" style={{ marginTop: 10 }}>
                <input
                  class="field"
                  style={{ flex: 1 }}
                  value={h.inicio}
                  onInput={(e) => setSettings({
                    ...settings,
                    horarios: { ...settings.horarios, [String(i)]: { ...h, inicio: (e.target as HTMLInputElement).value } },
                  })}
                />
                <input
                  class="field"
                  style={{ flex: 1 }}
                  value={h.fim}
                  onInput={(e) => setSettings({
                    ...settings,
                    horarios: { ...settings.horarios, [String(i)]: { ...h, fim: (e.target as HTMLInputElement).value } },
                  })}
                />
              </div>
            )}
          </Card>
        );
      })}

      <h2 class="section-title">Agendamento</h2>
      <Card style={{ marginBottom: 16 }}>
        <label class="label" htmlFor="cfg-ant">Antecedência mínima (min)</label>
        <input
          id="cfg-ant"
          class="field"
          type="number"
          value={settings.antecedencia_minima_min}
          onInput={(e) => setSettings({ ...settings, antecedencia_minima_min: Number((e.target as HTMLInputElement).value) })}
        />
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-int">Intervalo entre horários (min)</label>
          <input
            id="cfg-int"
            class="field"
            type="number"
            value={settings.intervalo_min}
            onInput={(e) => setSettings({ ...settings, intervalo_min: Number((e.target as HTMLInputElement).value) })}
          />
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-ret">Dias sem visita para "Hora de voltar"</label>
          <input
            id="cfg-ret"
            class="field"
            type="number"
            value={settings.retorno_dias}
            onInput={(e) => setSettings({ ...settings, retorno_dias: Number((e.target as HTMLInputElement).value) })}
          />
        </div>
      </Card>

      <h2 class="section-title">Lembretes</h2>
      <Card style={{ marginBottom: 16 }}>
        <label class="label" htmlFor="cfg-jan">Janelas em minutos antes (ex.: 1440,120)</label>
        <input
          id="cfg-jan"
          class="field"
          value={settings.lembrete_janelas.join(",")}
          onInput={(e) => {
            const parts = (e.target as HTMLInputElement).value.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
            setSettings({ ...settings, lembrete_janelas: parts });
          }}
        />
      </Card>

      <h2 class="section-title">Sinal</h2>
      <Card style={{ marginBottom: 16 }}>
        <label class="label" htmlFor="cfg-sinal">Tipo de sinal</label>
        <select
          id="cfg-sinal"
          class="field"
          value={settings.sinal_tipo}
          onChange={(e) => setSettings({ ...settings, sinal_tipo: (e.target as HTMLSelectElement).value })}
        >
          <option value="nenhum">Nenhum</option>
          <option value="fixo">Valor fixo (R$)</option>
          <option value="percentual">Percentual do total</option>
        </select>
        {settings.sinal_tipo !== "nenhum" && (
          <div style={{ marginTop: 12 }}>
            <label class="label" htmlFor="cfg-sinal-v">
              {settings.sinal_tipo === "fixo" ? "Valor do sinal (R$)" : "Percentual (%)"}
            </label>
            <input
              id="cfg-sinal-v"
              class="field"
              type="number"
              value={settings.sinal_valor}
              onInput={(e) => setSettings({ ...settings, sinal_valor: Number((e.target as HTMLInputElement).value) })}
            />
          </div>
        )}
      </Card>

      <h2 class="section-title">Pix da clínica</h2>
      <Card style={{ marginBottom: 16 }}>
        <p class="item-meta" style={{ marginTop: 0 }}>O sinal cai nesta chave. Sem chave, a agenda não mostra Pix.</p>
        <label class="label" htmlFor="cfg-pix-chave">Chave Pix (CPF/CNPJ só números, celular com +55, e-mail ou chave aleatória)</label>
        <input
          id="cfg-pix-chave" class="field" autoComplete="off" maxLength={77}
          value={settings.pix_chave ?? ""}
          onInput={(e) => setSettings({ ...settings, pix_chave: (e.target as HTMLInputElement).value })}
        />
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-pix-nome">Nome de quem recebe</label>
          <input
            id="cfg-pix-nome" class="field" maxLength={25}
            value={settings.pix_nome ?? ""}
            onInput={(e) => setSettings({ ...settings, pix_nome: (e.target as HTMLInputElement).value })}
          />
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-pix-cidade">Cidade</label>
          <input
            id="cfg-pix-cidade" class="field" maxLength={15}
            value={settings.pix_cidade ?? ""}
            onInput={(e) => setSettings({ ...settings, pix_cidade: (e.target as HTMLInputElement).value })}
          />
        </div>
      </Card>

      <TouchButton variant="primary" disabled={salvando} onClick={salvar}>
        {salvando ? "Salvando..." : "Salvar configurações"}
      </TouchButton>

      <PinDaClinica />
    </div>
  );
}

/**
 * Criar ou trocar o PIN do painel: PIN novo de 6 a 8 dígitos e a senha da
 * conta da dona (clínica sem conta: o PIN atual). Os outros acessos saem e
 * entram de novo; quem trocou continua logada com o token novo.
 */
function PinDaClinica() {
  const [pinNovo, setPinNovo] = useState("");
  const [senha, setSenha] = useState("");
  const [pinAtual, setPinAtual] = useState("");
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function trocar() {
    setErro("");
    setOk("");
    setSalvando(true);
    try {
      const r = await api<{ token?: string }>("POST", "/api/owner/pin", { pin_novo: pinNovo, senha, pin_atual: pinAtual });
      if (r.token) setToken(r.token, getTenant() ?? undefined);
      setPinNovo(""); setSenha(""); setPinAtual("");
      setOk("PIN salvo. Os outros acessos entram de novo.");
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  const so = (v: string) => v.replace(/\D/g, "").slice(0, 8);
  return (
    <div style={{ marginTop: 24 }}>
      <h2 class="section-title">PIN do painel</h2>
      <Card style={{ marginBottom: 16 }}>
        {erro && <Banner kind="error">{erro}</Banner>}
        {ok && <Banner kind="ok">{ok}</Banner>}
        <p class="item-meta" style={{ marginTop: 0 }}>
          Crie ou troque o PIN de entrada rápida. Só a dona: pede a senha da conta dela.
        </p>
        <label class="label" htmlFor="cfg-pin-novo">PIN novo (6 a 8 dígitos)</label>
        <input
          id="cfg-pin-novo" class="field" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8}
          value={pinNovo} onInput={(e) => setPinNovo(so((e.target as HTMLInputElement).value))}
        />
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-pin-senha">Senha da conta da dona</label>
          <input
            id="cfg-pin-senha" class="field" type="password" autoComplete="current-password"
            value={senha} onInput={(e) => setSenha((e.target as HTMLInputElement).value)}
          />
        </div>
        <div style={{ marginTop: 12 }}>
          <label class="label" htmlFor="cfg-pin-atual">Ou o PIN atual (clínica sem conta)</label>
          <input
            id="cfg-pin-atual" class="field" type="password" inputMode="numeric" autoComplete="off" maxLength={8}
            value={pinAtual} onInput={(e) => setPinAtual(so((e.target as HTMLInputElement).value))}
          />
        </div>
        <TouchButton variant="primary" style={{ marginTop: 12 }} disabled={salvando || pinNovo.length < 6 || (!senha && !pinAtual)} onClick={trocar}>
          {salvando ? "Salvando..." : "Salvar PIN"}
        </TouchButton>
      </Card>
    </div>
  );
}
