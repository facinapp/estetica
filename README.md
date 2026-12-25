# facin.app — estética

Agendamento e gestão para clínicas de estética: agenda pública, painel da
dona, anamnese, pacotes, produtos, caixa, lembretes e plano pago pelo
thelinkpays.

## Stack

Hono no Cloudflare Workers + D1 + Preact + Tailwind 4 + Vite + TypeScript.
O Worker é `src/server/index.ts` (`wrangler.toml`); o painel e a agenda
pública são `src/client/`, servidos de `dist/`.

## Comandos

```sh
npm ci
npm test
npm run build
```

## Banco

`src/server/schema.sql` cria um banco novo. Bancos que já existem recebem as
migrações de `src/server/migrations/`, na ordem, com
`npx wrangler d1 execute db-estetica --remote --file=<arquivo>`.

## Licença

MIT

## Plano pago pelo thelinkpays

O plano pago deste app é vendido como assinatura no [thelinkpays](https://thelinkpays.com).
O app conta o uso no plano grátis e, quando o dono quer mais, o botão
"Assinar o plano pago" abre o checkout no thelinkpays. Ao voltar, o app
confere o plano e libera o pago.

- `THELINKPAYS_URL` fica em `wrangler.toml` (`[vars]`).
- `THELINKPAYS_SECRET` (chave `tlp_sk_…`) é segredo do Worker: no painel da
  Cloudflare, em Settings › Variables and secrets, tipo Secret. A chave sai do
  Studio do thelinkpays, em Apps, e aparece uma vez só.
- Sem a chave, o plano pago só é ativado pelo suporte (`PUT /api/suporte/plano/:tenant`
  com `Authorization: Bearer <FACIN_SUPORTE_TOKEN>`).
- Publicação: cada merge no branch principal publica pelo Workers Builds.

## Segurança

O que o app garante, para que uma clínica que se cadastra nunca alcance os dados de outra:

- **Painel só com token da própria clínica.** Toda rota da dona exige o token assinado com o segredo da clínica (`owner_auth.jwt_secret`) e com a clínica do pedido no token. Não existe modo piloto aberto, Cloudflare Access nem PIN/segredo global (`FACIN_OWNER_PIN`, `FACIN_JWT_SECRET`, `CF_ACCESS_*` foram removidos).
- **PIN.** `/api/owner/setup` sem login só cria o primeiro PIN do piloto (`default`) numa instalação nova. Uma clínica cadastrada cria o PIN já logada na conta. Nenhum PIN existente é sobrescrito.
- **Login com Google** confere o ID token no Google (`aud`, `iss`, `exp`, e-mail verificado). Sem `GOOGLE_CLIENT_ID`, a rota responde 503.
- **Login com Google só pela conta ligada ao Google** (`google_sub`). E-mail já cadastrado com senha não entra pelo Google (409): o cadastro não confirma o e-mail.
- **Limite de tentativas** (`core/limite.ts`, `tentar`: conta antes de conferir, numa instrução só, então rajada em paralelo não passa; cada bloqueio seguido dobra): PIN e senha bloqueiam depois de 5 tentativas por clínica/e-mail ou 20 por IP em 15 minutos; cadastro (e-mail ou Google), 5 tentativas por IP por hora, inclusive "e-mail já tem conta". Agendar pela agenda pública: 10 por hora por IP e clínica; consultar, cancelar e remarcar: 10 em 15 min por IP. PIN e senha usam PBKDF2 (o hash antigo é refeito no próximo login certo).
- **Plano pago** só vem do thelinkpays ou do suporte; a dona não marca o pago pelo painel.
- **Isolamento**: todo id que chega no pedido é conferido na clínica do pedido, e todo JOIN entre tabelas de clínica compara o `tenant_id`.
- **Dado de saúde nunca sai por rota aberta.** Não existe lista de agendamentos pelo telefone. Consultar, cancelar e remarcar pedem o código do agendamento E o telefone, e devolvem só data, hora, procedimento, profissional e status. Anamnese, observações, nome e telefone da cliente ficam só no painel. Clínica que não existe responde 404.
- **Pacote só no painel.** A agenda pública nunca gasta crédito de pacote (quem sabe o telefone não usa o pacote da cliente); no painel, o débito confere o saldo na mesma instrução e o cancelamento devolve no pacote certo.
- **LGPD (dado de saúde, art. 11).** O termo da agenda é gravado com data/hora e versão; o painel nunca marca o termo pela cliente. A anamnese só é gravada com o consentimento da cliente registrado (data/hora, versão e origem). Na ficha, a dona baixa todos os dados da cliente em JSON e exclui a cliente com agendamentos, observações, pacotes, lembretes e mensagens. `/privacidade`: clínica controladora, facin operadora.
- **Pix por clínica**: cada clínica cadastra a própria chave em Ajustes. `FACIN_PIX_*` e `FACIN_SHOP_NAME` do Worker só valem para o piloto `default`.
- **Código do agendamento** (`AGD-N`) vem de um contador único e atômico, sem repetir.
- **Troca de endereço** uma vez só, antes do plano pago, levando todas as tabelas da clínica. Um endereço está em uso se QUALQUER tabela da clínica tem linha para ele (inclusive clínica antiga sem linha em `tenants`): 409, nunca apaga nada. O endereço antigo fica guardado e não volta a ficar livre.
- **Equipe:** remover um acesso troca o segredo da clínica e derruba a sessão de quem saiu.

Bancos que já existem precisam da migração `src/server/migrations/006-seguranca.sql` antes do deploy:

```sh
npx wrangler d1 execute db-estetica --remote --file=src/server/migrations/006-seguranca.sql
```

O núcleo comum (`src/server/core/`) é igual nos apps facin; não edite aqui (veja `src/server/core/README.md`).
