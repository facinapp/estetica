/** Tela Seu plano: uso do mês, situação, o que está liberado e como ativar. */
import { useEffect, useState } from "preact/hooks";
import { getTenant } from "../api";
import type { ScreenId } from "../lib/format";
import {
  GRATIS_PARA_SEMPRE, RECURSOS_INFO, dataBR, dataVirada, nomeMes, recarregarPlano,
  resumoSituacao, tempoRestante, usePlano, type RecursoPago,
} from "../lib/plano";
import { AnelUso, SeloPlano, useAgora } from "./plano-ui";
import { Card, ErrorState, ScreenHeader, SkeletonList, TouchButton } from "./ui";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

const ORDEM_PAGO: RecursoPago[] = ["relatorios", "caixa_periodo", "equipe", "produtos", "sem_marca"];

function Check(props: { ativo: boolean }) {
  return (
    <span class={props.ativo ? "check check-ativo" : "check"} aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
        <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
  );
}

export function PlanoView(props: { nomeNegocio?: string; onIr: (tela: ScreenId) => void }) {
  const tlp = useThelinkpays();
  const estado = usePlano();
  const agora = useAgora(30_000);
  const [erro, setErro] = useState("");
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    recarregarPlano().then((e) => { if (!e) setErro("Não foi possível ler o plano da clínica."); });
  }, []);

  if (!estado && erro) {
    return <div><ScreenHeader title="Seu plano" /><ErrorState message={erro} onRetry={() => { setErro(""); recarregarPlano(); }} /></div>;
  }
  if (!estado) {
    return <div><ScreenHeader title="Seu plano" subtitle="Uso do mês e o que está liberado." /><SkeletonList rows={3} /></div>;
  }

  const r = resumoSituacao(estado, agora);
  const pago = estado.plano === "pago";
  const mes = nomeMes(estado.mes);
  const restanteCarencia = estado.carencia ? Math.max(0, new Date(estado.carencia.fim).getTime() - agora) : 0;
  const fracaoCarencia = estado.carencia
    ? 1 - restanteCarencia / (estado.carencia.horas * 3600_000)
    : 0;

  async function copiarPedido() {
    const tenant = getTenant() || "";
    const texto = `Olá, suporte facin. Quero ativar o plano pago da clínica ${props.nomeNegocio || tenant}`
      + `${tenant ? ` (estetica.facin.app/p/${tenant})` : ""}.`;
    try {
      await navigator.clipboard?.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      setCopiado(false);
    }
  }

  return (
    <div>
      <ScreenHeader title="Seu plano" subtitle={`Atendimentos de ${mes} e o que está liberado na clínica.`} />

      <section class={`plano-hero plano-hero-${r.tom}`}>
        <div class="plano-hero-topo">
          <SeloPlano plano={estado.plano} />
          <span class="plano-hero-mes">{mes}</span>
        </div>
        <div class="plano-hero-corpo">
          <AnelUso estado={estado} tamanho={112} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <p class="plano-hero-titulo">{r.titulo}</p>
            <p class="plano-hero-texto">{r.corpo}</p>
          </div>
        </div>

        {estado.situacao === "carencia" && estado.carencia && (
          <div class="plano-carencia">
            <div class="row-between">
              <span class="plano-carencia-rotulo">Carência de {estado.carencia.horas} horas</span>
              <span class="font-mono plano-carencia-tempo">{tempoRestante(restanteCarencia)}</span>
            </div>
            <div class="aviso-plano-trilho"><div class="aviso-plano-trilho-cheio" style={{ width: `${Math.round(fracaoCarencia * 100)}%` }} /></div>
            <p class="plano-carencia-nota">Até lá, tudo funciona como sempre, inclusive novos agendamentos.</p>
          </div>
        )}

        {estado.teto !== null && (
          <div class="plano-trilho-mes" aria-label={`${estado.uso} de ${estado.teto}`}>
            {Array.from({ length: estado.teto }, (_, i) => (
              <span key={i} class={i < estado.uso ? "plano-trilho-ponto plano-trilho-ponto-cheio" : "plano-trilho-ponto"} />
            ))}
          </div>
        )}
      </section>

      <h2 class="section-title">Como a contagem funciona</h2>
      <Card>
        <ol class="plano-regras">
          <li><strong>Conta quando o atendimento é concluído</strong>, uma vez por atendimento. Agendar, confirmar ou cancelar não conta.</li>
          <li><strong>Zera todo mês</strong>, na virada do dia 1º no horário de Brasília. A próxima é em {dataVirada(estado.proxima_virada)}.</li>
          {!pago && (
            <>
              <li><strong>Ao chegar em {estado.regras.teto_gratis}</strong>, a clínica segue funcionando normalmente por mais {estado.regras.carencia_horas} horas.</li>
              <li><strong>Depois disso, só novos agendamentos param</strong> até a virada do mês. Agenda já marcada, conclusão de atendimento, caixa, fichas e anamnese nunca travam.</li>
            </>
          )}
          {pago && <li><strong>No plano pago não existe teto.</strong> A contagem serve só para você acompanhar o crescimento da agenda.</li>}
        </ol>
      </Card>

      <h2 class="section-title">O que está liberado</h2>
      <div class="plano-colunas">
        <Card className={!pago ? "plano-coluna plano-coluna-atual" : "plano-coluna"}>
          <p class="plano-coluna-nome">Grátis para sempre</p>
          <ul class="plano-lista">
            {GRATIS_PARA_SEMPRE.map((t) => <li key={t}><Check ativo />{t}</li>)}
            <li><Check ativo />Até {estado.regras.teto_gratis} atendimentos concluídos por mês</li>
            <li><Check ativo />{estado.regras.usuarios_gratis} acesso ao painel</li>
          </ul>
          <p class="plano-nota-anamnese">A anamnese da cliente fica liberada em qualquer plano. É dado de segurança do atendimento.</p>
        </Card>
        <Card className={pago ? "plano-coluna plano-coluna-atual" : "plano-coluna"}>
          <p class="plano-coluna-nome">Plano pago</p>
          <ul class="plano-lista">
            <li><Check ativo={pago} />Atendimentos ilimitados</li>
            {ORDEM_PAGO.map((rec) => (
              <li key={rec}><Check ativo={estado.recursos[rec]} />{RECURSOS_INFO[rec].titulo}</li>
            ))}
            <li><Check ativo={pago && estado.addons.usuarios_extra > 0} />Acesso extra para cada esteticista, como adicional</li>
          </ul>
        </Card>
      </div>

      <h2 class="section-title">Acessos ao painel</h2>
      <Card asButton onClick={() => props.onIr("acessos")}>
        <div class="row-between">
          <div>
            <p class="item-title">{estado.usuarios.usados} de {estado.usuarios.limite} {estado.usuarios.limite === 1 ? "acesso" : "acessos"} em uso</p>
            <p class="item-meta">Quem entra no painel com e-mail e senha.</p>
          </div>
          <span class="link-btn">Abrir</span>
        </div>
      </Card>

      <AssinarThelinkpays estado={tlp} />
      {!tlp?.ligado && (<>
      <h2 class="section-title">{pago ? "Ativação" : "Como ativar o plano pago"}</h2>
      <Card>
        {pago && estado.ativacao ? (
          <>
            <p class="item-title">Ativado em {dataBR(estado.ativacao.ativado_em)}</p>
            <p class="item-meta">Ativação manual feita pelo suporte do facin.</p>
            {(estado.addons.usuarios_extra > 0 || estado.addons.unidades_extra > 0) && (
              <p class="item-meta" style={{ marginTop: 8 }}>
                Adicionais: {estado.addons.usuarios_extra} {estado.addons.usuarios_extra === 1 ? "acesso extra" : "acessos extras"}
                {estado.addons.unidades_extra > 0 ? ` · ${estado.addons.unidades_extra} ${estado.addons.unidades_extra === 1 ? "unidade extra" : "unidades extras"}` : ""}
              </p>
            )}
          </>
        ) : (
          <>
            <p class="item-meta" style={{ marginTop: 0 }}>
              O plano pago é ativado pelo suporte do facin, direto na conta da clínica. O app não faz nenhuma cobrança.
            </p>
            <p class="item-meta">Os valores ainda estão em definição e serão combinados com você antes de qualquer ativação.</p>
            <TouchButton variant="primary" style={{ marginTop: 16 }} onClick={copiarPedido}>
              {copiado ? "Pedido copiado" : "Copiar pedido para o suporte"}
            </TouchButton>
          </>
        )}
      </Card>
      </>)}
    </div>
  );
}
