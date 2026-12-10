/**
 * Seed do piloto estética — dados de exemplo em PT-BR, sem dado real.
 *
 * Profissionais, procedimentos com duração própria, clientes com anamnese,
 * pacotes de sessões e cosméticos de balcão. O seed só insere quando a
 * tabela está vazia no D1 inteiro (piloto) ou quando o tenant novo não tem
 * profissionais (seedTenant, cadastro). Sample data must never fail a request.
 */
import { get, query, run } from "./db.ts";

/** [id, name, email, title, color, comissao_percent] */
const PROFISSIONAIS: ReadonlyArray<readonly [number, string, string, string, string, number]> = [
  [1, "Juliana Castro", "", "Esteticista", "#12663D", 30],
  [2, "Marina Oliveira", "", "Designer de sobrancelha", "#0D4F2F", 30],
  [3, "Fernanda Ribeiro", "", "Esteticista e sobrancelha", "#78440A", 25],
];

/** [id, name, description, duration, price, color, category] */
const PROCEDIMENTOS: ReadonlyArray<readonly [number, string, string, number, number, string, string]> = [
  [1, "Limpeza de pele", "Limpeza profunda com extração e máscara calmante.", 60, 120, "#12663D", "pele"],
  [2, "Design de sobrancelha", "Design com pinça e tesoura, alinhado ao rosto.", 30, 45, "#0D4F2F", "sobrancelha"],
  [3, "Sobrancelha com henna", "Design com coloração temporária de henna.", 45, 60, "#0D4F2F", "sobrancelha"],
  [4, "Micropigmentação", "Micropigmentação de sobrancelha fio a fio.", 120, 450, "#78440A", "sobrancelha"],
  [5, "Retoque de micropigmentação", "Retoque após a cicatrização da micropigmentação.", 60, 150, "#78440A", "sobrancelha"],
  [6, "Depilação de perna", "Depilação com cera quente das pernas.", 45, 60, "#57534C", "depilacao"],
  [7, "Depilação de axila", "Depilação com cera quente das axilas.", 20, 25, "#57534C", "depilacao"],
  [8, "Massagem relaxante", "Massagem corporal com óleos, ritmo lento.", 60, 140, "#12663D", "corpo"],
  [9, "Drenagem linfática", "Drenagem manual para reduzir retenção e inchaço.", 60, 130, "#12663D", "corpo"],
];

/** Quais procedimentos cada profissional faz (ids). */
const PROFISSIONAL_PROCS: ReadonlyArray<readonly [number, readonly number[]]> = [
  [1, [1, 6, 7, 8, 9]],
  [2, [2, 3, 4, 5]],
  [3, [1, 2, 3, 6, 7, 8, 9]],
];

/** [id, name, email, phone, alergias, acido, gestacao, anterior, obs] */
const CLIENTES: ReadonlyArray<readonly [number, string, string, string, string, string, string, string, string]> = [
  [1, "Ana Souza", "", "(81) 99911-2233", "Nenhuma conhecida", "Não", "Não", "Limpeza há 3 meses", "Pele oleosa na zona T"],
  [2, "Bruno Almeida", "", "(81) 98822-3344", "", "", "", "", ""],
  [3, "Carla Mendes", "", "(81) 97733-4455", "Alergia a níquel", "Usa ácido retinóico à noite", "Não", "Henna há 40 dias", "Quer manter formato atual"],
  [4, "Diego Ferreira", "", "(81) 96644-5566", "", "", "", "", ""],
];

/** [id, nome, sessoes_inclusas, preco, validade_dias, ativo] */
const PACOTES: ReadonlyArray<readonly [number, string, number, number, number, number]> = [
  [1, "Pacote 4 drenagens", 4, 480, 60, 1],
  [2, "Pacote 4 limpezas de pele", 4, 400, 60, 1],
  [3, "Pacote mensal de sobrancelha", 4, 160, 30, 1],
];

/** [id, name, brand, category, price, cost, stock] — cosméticos de uso em casa */
const PRODUTOS: ReadonlyArray<readonly [number, string, string, string, number, number, number]> = [
  [1, "Sérum vitamina C", "Casa", "rosto", 89.9, 35, 12],
  [2, "Protetor solar FPS 50", "Casa", "rosto", 69.9, 28, 18],
  [3, "Hidratante facial", "Casa", "rosto", 59.9, 22, 15],
  [4, "Óleo para massagem", "Casa", "corpo", 49.9, 18, 10],
  [5, "Máscara calmante", "Casa", "rosto", 39.9, 14, 8],
];

async function seedIfEmpty(
  table: string,
  cols: string[],
  rows: ReadonlyArray<readonly unknown[]>,
): Promise<void> {
  const row = await get<{ count: number }>(`SELECT COUNT(*) as count FROM ${table}`);
  if ((row?.count ?? 0) > 0) return;
  const placeholders = cols.map(() => "?").join(", ");
  for (const values of rows) {
    await run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`, [...values]);
  }
}

async function seedProfissionalProcedimentosDefault(tenant: string): Promise<void> {
  for (const [profId, procIds] of PROFISSIONAL_PROCS) {
    for (const procId of procIds) {
      await run(
        "INSERT OR IGNORE INTO profissional_procedimentos (tenant_id, profissional_id, procedimento_id) VALUES (?, ?, ?)",
        [tenant, profId, procId],
      );
    }
  }
}

export async function ensureSeeded(): Promise<void> {
  try {
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
    await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_prefix', 'AGD')");
    await seedIfEmpty("profissionais", ["id", "name", "email", "title", "color", "comissao_percent"], PROFISSIONAIS);
    await seedIfEmpty(
      "procedimentos",
      ["id", "name", "description", "duration", "price", "color", "category"],
      PROCEDIMENTOS,
    );
    await seedIfEmpty(
      "clientes",
      [
        "id", "name", "email", "phone",
        "anamnese_alergias", "anamnese_acido_remedio", "anamnese_gestacao",
        "anamnese_procedimento_anterior", "anamnese_observacoes",
      ],
      CLIENTES,
    );
    await seedIfEmpty("pacotes", ["id", "nome", "sessoes_inclusas", "preco", "validade_dias", "ativo"], PACOTES);
    await seedIfEmpty("produtos", ["id", "name", "brand", "category", "price", "cost", "stock"], PRODUTOS);
    const links = await get<{ count: number }>("SELECT COUNT(*) as count FROM profissional_procedimentos");
    if ((links?.count ?? 0) === 0) {
      await seedProfissionalProcedimentosDefault("default");
    }
  } catch {
    // Sample data must never fail a request; retry on the next one.
  }
}

/**
 * Seed de um tenant novo (cadastro): os mesmos profissionais, procedimentos
 * e pacotes de exemplo do piloto, com o tenant_id do novo tenant e ids
 * próprios (autoincremento). Idempotente: se o tenant já tem profissionais,
 * não faz nada.
 */
export async function seedTenant(tenant: string): Promise<void> {
  const existing = await get<{ count: number }>(
    "SELECT COUNT(*) as count FROM profissionais WHERE tenant_id = ?", [tenant],
  );
  if ((existing?.count ?? 0) > 0) return;

  const profIdBySeed = new Map<number, number>();
  for (const [seedId, name, email, title, color, comissao] of PROFISSIONAIS) {
    const res = await run(
      "INSERT INTO profissionais (tenant_id, name, email, title, color, comissao_percent) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, name, email, title, color, comissao],
    );
    profIdBySeed.set(seedId, Number(res.lastInsertRowid));
  }

  const procIdBySeed = new Map<number, number>();
  for (const [seedId, name, description, duration, price, color, category] of PROCEDIMENTOS) {
    const res = await run(
      "INSERT INTO procedimentos (tenant_id, name, description, duration, price, color, category) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, description, duration, price, color, category],
    );
    procIdBySeed.set(seedId, Number(res.lastInsertRowid));
  }

  for (const [seedProfId, procIds] of PROFISSIONAL_PROCS) {
    const profissionalId = profIdBySeed.get(seedProfId);
    if (!profissionalId) continue;
    for (const seedProcId of procIds) {
      const procedimentoId = procIdBySeed.get(seedProcId);
      if (!procedimentoId) continue;
      await run(
        "INSERT OR IGNORE INTO profissional_procedimentos (tenant_id, profissional_id, procedimento_id) VALUES (?, ?, ?)",
        [tenant, profissionalId, procedimentoId],
      );
    }
  }

  for (const [, nome, sessoes, preco, validadeDias, ativo] of PACOTES) {
    await run(
      "INSERT INTO pacotes (tenant_id, nome, sessoes_inclusas, preco, validade_dias, ativo) VALUES (?, ?, ?, ?, ?, ?)",
      [tenant, nome, sessoes, preco, validadeDias, ativo],
    );
  }
  for (const [, name, brand, category, price, cost, stock] of PRODUTOS) {
    await run(
      "INSERT INTO produtos (tenant_id, name, brand, category, price, cost, stock) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [tenant, name, brand, category, price, cost, stock],
    );
  }
  await run(
    "INSERT OR IGNORE INTO tenants (tenant_id, nome, whatsapp) VALUES (?, '', '')",
    [tenant],
  );
  const tenantRow = await get<{ nome: string; whatsapp: string }>(
    "SELECT nome, whatsapp FROM tenants WHERE tenant_id = ?",
    [tenant],
  );
  await run(
    `INSERT OR IGNORE INTO configuracoes (tenant_id, nome, whatsapp)
     VALUES (?, ?, ?)`,
    [tenant, tenantRow?.nome ?? "", tenantRow?.whatsapp ?? ""],
  );
}

export async function listProfissionais(tenant: string): Promise<unknown[]> {
  return query("SELECT * FROM profissionais WHERE tenant_id = ? ORDER BY name", [tenant]);
}
