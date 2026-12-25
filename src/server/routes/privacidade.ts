// Política de Privacidade pública do facin.app — GET /privacidade.

export const PRIVACIDADE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Política de Privacidade</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #F4F1EA;
    color: #181715;
    font-family: Outfit, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.6;
  }
  main { max-width: 40rem; margin: 0 auto; padding: 2.5rem 1.25rem 3rem; }
  .marca {
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #12663D;
    margin: 0;
  }
  h1 { font-size: 1.75rem; line-height: 1.25; letter-spacing: -0.02em; margin: 1.5rem 0 0.5rem; }
  h2 { font-size: 1.125rem; margin: 2rem 0 0.5rem; color: #12663D; }
  p, li { margin: 0.5rem 0; }
  ul { padding-left: 1.25rem; }
  a { color: #12663D; }
  .voltar { display: inline-block; margin-top: 2.5rem; font-weight: 600; text-decoration: none; }
  footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid #D4CEC2; color: #57534C; font-size: 0.875rem; }
</style>
</head>
<body>
<main>
  <p class="marca">facin.app</p>
  <h1>Política de Privacidade</h1>
  <p>estetica.facin.app é a plataforma de agendamento e gestão para clínicas de estética e sobrancelha.</p>

  <h2>Quem é quem (LGPD)</h2>
  <ul>
    <li><strong>Controladora:</strong> a clínica onde você agenda. É ela quem decide quais dados da cliente guardar e para quê, quem preenche a anamnese e quem responde pelos seus dados.</li>
    <li><strong>Operadora:</strong> o facin.app, que fornece o sistema e trata os dados só em nome da clínica e conforme as instruções dela. Não usamos os dados das clientes para nenhuma finalidade própria.</li>
  </ul>

  <h2>Dados que coletamos</h2>
  <ul>
    <li><strong>Da cliente</strong>, que agenda um procedimento: nome, telefone, e-mail (se informado), agendamentos, procedimentos escolhidos, observações do atendimento, produtos usados, pacotes comprados e a anamnese preenchida pela profissional (alergias, uso de ácido ou remédio, gestação, procedimento anterior e observações). Anamnese e procedimento são dados pessoais sensíveis de saúde (LGPD, art. 5º, II, e art. 11).</li>
    <li><strong>Do consentimento:</strong> quando a cliente marca o termo na agenda online, guardamos a data, a hora e a versão do termo. O termo nunca vem marcado. A clínica só guarda a anamnese depois de registrar o consentimento da cliente, com data e hora; o sistema não marca o consentimento sozinho.</li>
    <li><strong>Da dona da clínica:</strong> quando ela entra com a conta Google, nome e e-mail da conta Google; quando cria a conta com e-mail e senha, o e-mail informado.</li>
  </ul>

  <h2>Para que usamos os dados</h2>
  <p>Usamos os dados para o agendamento, a ficha da cliente, o histórico de procedimentos, a anamnese consultada no atendimento e os lembretes. A base legal para os dados de saúde é o consentimento da cliente (LGPD, art. 11, I) e a proteção da saúde dela no procedimento (art. 11, II, "f"); para o agendamento, a execução do serviço que ela pediu (art. 7º, V).</p>

  <h2>Quem vê os dados</h2>
  <p>Só a clínica, depois de entrar com a conta ou o PIN dela. A agenda online mostra apenas data, hora, procedimento, profissional e situação de um agendamento, e só para quem informa o código do agendamento e o telefone. Nunca mostra anamnese, observações ou dados de outras clientes.</p>

  <h2>Compartilhamento</h2>
  <p>Não vendemos os dados nem os compartilhamos para outras finalidades. Usamos só o necessário para o sistema funcionar: a hospedagem na Cloudflare e o login via Google da dona. Os lembretes são abertos pela própria clínica no WhatsApp dela; o facin não envia mensagens sozinho. A assinatura do plano pago da clínica é cobrada pelo thelinkpays, que recebe só o identificador da clínica, nunca dados das clientes.</p>

  <h2>Seus direitos como titular</h2>
  <p>Você pode pedir à clínica a confirmação do tratamento, acesso, cópia (a clínica exporta todos os seus dados num arquivo), correção ou exclusão dos seus dados, inclusive da anamnese, das observações e do histórico de agendamentos, e revogar o consentimento (LGPD, art. 18). Quando a clínica exclui uma cliente, o sistema apaga o cadastro, a anamnese, os agendamentos com as observações, os pacotes e as mensagens dela na mesma hora. A clínica pode precisar guardar algum registro por obrigação legal; nesse caso, ela informa.</p>

  <h2>Contato da titular</h2>
  <p>Fale primeiro com a clínica onde você agendou (telefone e endereço estão na página de agendamento dela). Se não tiver resposta, ou para falar com a operadora, escreva para <a href="mailto:usefacin@gmail.com">usefacin@gmail.com</a>, que encaminhamos à clínica responsável.</p>

  <p><a class="voltar" href="/">← Voltar para o agendamento</a></p>
  <footer>estetica.facin.app. Agendamento e gestão para clínicas de estética e sobrancelha.</footer>
</main>
</body>
</html>`;

export function registerPrivacidadeRoute(app: {
  get: (path: string, handler: (c: { html: (body: string) => Response }) => Response) => void;
}): void {
  app.get("/privacidade", (c) => c.html(PRIVACIDADE_HTML));
}
