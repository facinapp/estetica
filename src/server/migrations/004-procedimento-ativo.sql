-- Procedimentos podem ser desativados sem apagar o histórico.
-- Em bancos novos, schema.sql já traz a coluna. Em bancos existentes,
-- aplicar esta instrução. O erro "duplicate column name" significa que
-- ela já foi aplicada — pode ignorar.
ALTER TABLE procedimentos ADD COLUMN ativo INTEGER NOT NULL DEFAULT 1;
