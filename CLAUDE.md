# facin.app · estetica

Agenda, anamnese, pacotes e caixa para clínicas de estética. Um dos 20 apps da facin, vendido por assinatura no thelinkpays. **App de saúde:** guarda anamnese (alergias, remédios, gestação) das clientes. Worker `facin-estetica`, D1 `db-estetica`. O `wrangler.toml` não declara rota nem domínio: o endereço de produção não se confere por este repositório.

## Comandos

```bash
npm ci
npm test         # node --test com SQLite em memória; 80 testes em ~2 s
npm run build    # vite build, gera dist/
```

Não existe lint nem typecheck: `npx tsc --noEmit` falha no código atual (222 erros: imports com `.ts` e erros de tipo reais), então não serve de verificação. A prova de que uma mudança funciona é `npm test` e `npm run build` passando. O CI (`.github/workflows/ci.yml`) roda só `npm ci` e `npm test` em todo PR; o build não é coberto, rode à mão.

## Mapa

O código vivo é o Worker: `wrangler.toml` aponta `main` para `src/server/index.ts` e serve `dist/`; o `package.json` só tem hono, preact e tailwind; `npm test` só executa `src/**/*.test.ts`.

- `src/server/index.ts`: monta o app Hono e a guarda de `/api/*`. Sem login só passam a lista `ABERTO`, o prefixo `/api/public/` e `/api/suporte/` (que tem guarda própria por `FACIN_SUPORTE_TOKEN`).
- `src/server/routes/`: uma rota por área (`public`, `owner`, `auth`, `plano`, `settings`, `suporte`, `thelinkpays`...).
- `src/server/lib/`: regras de negócio. `tenancy.ts` resolve a clínica do pedido, `auth.ts` valida o dono, `bookings.ts` e `create-booking.ts` são a agenda, `plano*.ts` e `thelinkpays*.ts` cuidam do plano e dos limites.
- `src/server/schema.sql`: o schema inteiro. Os testes sobem este arquivo num SQLite em memória (`makeTestDb()` em `test-db.ts`).
- `src/server/migrations/`: SQL numerado para bancos que já existem, aplicado à mão com `wrangler d1 execute db-estetica --remote --file=...`.
- `src/client/`: painel em Preact e Tailwind 4. `src/client/public/` são as telas sem login (landing, vitrine, agendar).
- `src/shared/`: código usado pelos dois lados.

**Código morto, não mexa nem use como referência:** sobra do molde "Studio OS" (Express). `src/app.js`, `src/server.js`, `src/routes/`, `src/services/`, `src/db/`, `src/lib/*.js`, `views/`, `test/`, `scripts/`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `SPEC.md` e quase todo o `README.md` (só a última seção fala deste app). Express e better-sqlite3 não estão no `package.json` nem no lockfile. Exceção: `public/` (htmx, pico, `sw.js`, manifest do Studio OS) é copiada pelo Vite para `dist/` e portanto vai ao ar.

## Regras que não podem quebrar

1. **Toda query filtra `tenant_id`.** Cada clínica é um tenant dentro do mesmo D1. Um id que chega no corpo ou na URL (`cliente_id`, `profissional_id`, `procedimento_id`...) é conferido contra o tenant antes de usar, e todo JOIN repete o filtro.
   Estado atual: o remarcar público grava o `profissional_id` do corpo sem conferir o tenant (`routes/public.ts:305`); os JOINs de `BOOKING_SELECT` (`lib/bookings.ts:83-85`, `:184`) não repetem `tenant_id`; com JWT do Access o tenant vem de `?tenant=` ou `x-facin-tenant` (`lib/auth.ts:212`, `:240`); o contador `AGD-N` é global, não por clínica (`lib/identifiers.ts:16`).
2. **Sem credencial válida, `/api/*` responde 401.** Não existe modo aberto. Rota nova nasce protegida; só entra em `ABERTO` ou em `/api/public/` com motivo escrito no PR.
   Estado atual: ainda existe modo piloto: sem Access configurado e sem PIN, o pedido sem token entra como dono (`lib/auth.ts:217-223`, `:245-248`). `/api/owner/setup` está em `ABERTO` (`index.ts:48`) e cria o PIN de qualquer tenant sem PIN (`routes/owner.ts:43`). `/api/auth/google` aceita o id_token sem verificar assinatura (`routes/auth.ts:33`, `:122`). PIN e senha usam um SHA-256 salgado (`lib/owner-crypto.ts:48`) e não há limite de tentativas.
3. **Rota pública não devolve dado pessoal só com o telefone** e não dispara chamada ao thelinkpays.
4. **Nenhuma rota pública devolve dado clínico** (anamnese, observações do atendimento).
   Estado atual (regras 3 e 4): `/api/public/meus-agendamentos` (`routes/public.ts:257`) e a resposta de `POST /api/public/agendamentos` (`:244`) usam `BOOKING_SELECT`, que inclui os campos `anamnese_*` da cliente (`lib/bookings.ts:79-80`); basta o telefone.
5. **O consentimento da cliente nunca é marcado sozinho.** `termo_aceito` só vale quando a própria cliente marcou.
   Estado atual: o agendamento criado pelo painel grava `termoAceito: true` fixo (`routes/owner.ts:166`). Na tela pública a caixa nasce desmarcada.
6. **O plano só muda pelo thelinkpays ou pelo suporte** (`PUT /api/suporte/plano/:tenant`). O dono não se promove sozinho.
7. **Segredos nunca entram no git**: `THELINKPAYS_SECRET`, `FACIN_JWT_SECRET`, `FACIN_SUPORTE_TOKEN`, `FACIN_OWNER_PIN` e PINs são secrets do Worker. `wrangler.toml` só leva vars públicas.

Mudança que encosta em auth, tenancy, cobrança, rota pública ou anamnese vem com teste que prova a regra (por exemplo, a clínica B tentando ler a clínica A e recebendo 404 ou 401). Não escreva código novo que dependa do modo piloto.

## Testes

Não há `makeClient`. Cada arquivo de teste tem um `setup()` local que chama `makeTestDb()` e `createApp()` e devolve `req(path, init, headers)`; o banco vai em `env.DB`. Tenant e token vão nos headers (`x-facin-tenant`, `authorization`). `ativarPlanoPagoTeste(db, tenant)` liga o plano pago no banco de teste. Os testes ficam em `src/**/*.test.ts`.

## Entrega

- Branch padrão: `main`. O README diz que **cada merge nela publica pelo Workers Builds** (configuração da Cloudflare, não conferível daqui). Por isso o trabalho termina em PR aberto com CI verde; merge e deploy são do Tales.
- Nunca rodar `wrangler deploy`, `wrangler d1 execute --remote` nem `wrangler secret` sem pedido explícito.
- Mudança de schema: `schema.sql` sozinho não altera o D1 de produção, que já tem dados. Inclua a migração em `src/server/migrations/` e diga no PR qual comando o Tales precisa rodar.
- Faça o que foi pedido. Não corrija, otimize nem estenda nada fora do pedido, a menos que o pedido não funcione sem isso; o que encontrar pelo caminho vai como nota no PR.
- Antes de dizer que terminou, rode `npm test` e `npm run build` e relate o resultado real.

## Os outros 19 apps

Os repositórios `facinapp/*` nasceram do mesmo molde e repetem `lib/auth.ts`, `lib/tenancy.ts`, `lib/owner-crypto.ts` e a camada do thelinkpays. Uma correção nesses arquivos quase sempre vale para os outros, então avise no PR quando for o caso em vez de corrigir só aqui em silêncio.
