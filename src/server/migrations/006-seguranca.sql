-- Segurança antes da venda no thelinkpays (24/12/2026).
-- Em bancos novos, schema.sql já traz tudo. Em bancos existentes, aplicar
-- ANTES do deploy:
--   npx wrangler d1 execute db-estetica --remote --file=src/server/migrations/006-seguranca.sql
-- O erro "duplicate column name" num ALTER significa que ele já foi
-- aplicado; a tabela usa IF NOT EXISTS.
--
-- O que muda:
--  - Pix por clínica (antes vinha de FACIN_PIX_* do Worker, igual para
--    todas as clínicas). O tenant piloto `default` continua com o Pix do
--    Worker até cadastrar o próprio; as outras clínicas cadastram o delas
--    em Ajustes.
--  - Troca de endereço registrada (só uma vez, antes do plano pago).
--  - Tabela de tentativas para o limite de login, de cadastro e das rotas
--    públicas.
--  - Toda clínica com acesso (`owner_auth`) ou conta (`tenant_contas`)
--    ganha a linha em `tenants`: clínicas do piloto antigo (setup de PIN)
--    não tinham, e o endereço delas parecia livre para um cadastro novo.
--    Clínicas só com dados (sem acesso nem conta) ficam de fora de
--    propósito: o código antigo criava linhas para qualquer ?tenant=; olhe a
--    lista do roteiro e crie à mão as que forem de verdade.
--  - Endereços antigos guardados (`tenant_slugs_antigos`): depois da troca,
--    ninguém se cadastra no endereço velho.
--  - LGPD (dado de saúde, art. 11): consentimento da cliente com data/hora,
--    versão do termo e origem, na cliente e em cada agendamento público.
--    Nunca é preenchido pelo sistema: agendamentos antigos do painel tinham
--    termo_aceito=1 gravado pelo sistema, não pela cliente, e passam a 0.
--  - Agendamento guarda de qual pacote saiu o crédito, para devolver no
--    mesmo pacote ao cancelar.
ALTER TABLE configuracoes ADD COLUMN pix_chave TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE configuracoes ADD COLUMN pix_cidade TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN slug_trocado_em TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS tentativas_login (chave TEXT PRIMARY KEY, tentativas INTEGER NOT NULL DEFAULT 0, janela_inicio INTEGER NOT NULL DEFAULT 0, bloqueado_ate INTEGER NOT NULL DEFAULT 0);
ALTER TABLE agendamentos ADD COLUMN termo_aceito_em TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN termo_versao TEXT NOT NULL DEFAULT '';
ALTER TABLE agendamentos ADD COLUMN pacote_cliente_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE clientes ADD COLUMN consentimento_em TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN consentimento_versao TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN consentimento_origem TEXT NOT NULL DEFAULT '';
UPDATE agendamentos SET termo_aceito = 0 WHERE origem <> 'agendamento_publico';
CREATE TABLE IF NOT EXISTS tenant_slugs_antigos (slug TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT '', trocado_em TEXT DEFAULT (datetime('now')));
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) SELECT tenant_id, '', '' FROM owner_auth WHERE tenant_id NOT IN (SELECT tenant_id FROM tenants);
INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) SELECT DISTINCT tenant_id, '', '' FROM tenant_contas WHERE tenant_id <> 'default' AND tenant_id NOT IN (SELECT tenant_id FROM tenants);
