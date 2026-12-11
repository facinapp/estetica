-- PLG: plano por clínica, uso mensal de atendimentos concluídos e a marca
-- de idempotência da contagem em cada agendamento.
-- Em bancos novos, schema.sql já traz tudo. Em bancos existentes, aplicar:
--   npx wrangler d1 execute db-estetica --remote --file=src/server/migrations/005-plg-plano-uso.sql
-- O erro "duplicate column name" no ALTER significa que ele já foi
-- aplicado; as tabelas usam IF NOT EXISTS.
-- A contagem começa do zero a partir desta migração: atendimentos
-- concluídos antes dela não entram no uso do mês.
CREATE TABLE IF NOT EXISTS tenant_plano (
  tenant_id TEXT PRIMARY KEY,
  plano TEXT NOT NULL DEFAULT 'gratis' CHECK (plano IN ('gratis', 'pago')),
  ativado_em TEXT NOT NULL DEFAULT '',
  origem TEXT NOT NULL DEFAULT 'manual',
  ativado_por TEXT NOT NULL DEFAULT '',
  observacao TEXT NOT NULL DEFAULT '',
  usuarios_extra INTEGER NOT NULL DEFAULT 0,
  unidades_extra INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS uso_mensal (
  tenant_id TEXT NOT NULL,
  mes TEXT NOT NULL,
  metrica TEXT NOT NULL DEFAULT 'atendimentos',
  total INTEGER NOT NULL DEFAULT 0,
  teto_atingido_em TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, mes, metrica)
);
ALTER TABLE agendamentos ADD COLUMN uso_mes TEXT NOT NULL DEFAULT '';
