/**
 * Identificadores de agendamento — `AGD-N-XXXXXX` (AGD-123-K7Q2MX).
 *
 * O sufixo tem 6 letras/números aleatórios (30 bits, crypto.getRandomValues,
 * sem 0/O/1/I para não confundir ao ditar). Antes era só `AGD-N`, sequencial
 * e global: quem sabia o telefone da cliente agendava uma vez, via o próprio
 * número e achava o dela em poucas tentativas. As rotas públicas aceitam só o
 * formato novo (`codigoPublicoValido`); os códigos antigos continuam no
 * painel da dona.
 *
 * O número vem de um contador ÚNICO do D1 (`_meta.booking_counter`),
 * incrementado numa instrução só (UPDATE ... RETURNING), sem corrida entre
 * dois pedidos. Antes era SELECT e depois gravação: dois agendamentos ao
 * mesmo tempo pegavam o mesmo número e um deles falhava com erro 500.
 *
 * Na primeira chamada de cada isolate, o contador é alinhado ao maior número
 * já usado, para nunca repetir um identificador emitido antes.
 */
import { get, run } from "../db.ts";

let alinhado = false;

async function alinharContador(): Promise<void> {
  await run("INSERT OR IGNORE INTO _meta (key, value) VALUES ('booking_counter', '0')");
  const maior = await get<{ n: number | null }>(
    "SELECT MAX(CAST(SUBSTR(identifier, INSTR(identifier, '-') + 1) AS INTEGER)) as n FROM agendamentos",
  );
  const n = Number(maior?.n ?? 0);
  if (Number.isFinite(n) && n > 0) {
    await run(
      "UPDATE _meta SET value = CAST(? AS TEXT) WHERE key = 'booking_counter' AND CAST(value AS INTEGER) < ?",
      [n, n],
    );
  }
  alinhado = true;
}

/** Próximo identificador de agendamento (único no D1 inteiro). */
export async function nextBookingIdentifier(): Promise<string> {
  if (!alinhado) await alinharContador();
  const incrementar = () => get<{ value: string }>(
    "UPDATE _meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'booking_counter' RETURNING value",
  );
  let row = await incrementar();
  if (!row) {
    // Banco sem a linha do contador (ex.: D1 recém-criado): cria, alinha e tenta de novo.
    await alinharContador();
    row = await incrementar();
  }
  const next = parseInt(row?.value ?? "", 10);
  if (!Number.isFinite(next)) throw new Error("Contador de agendamentos indisponível.");
  const prefix = await get<{ value: string }>("SELECT value FROM _meta WHERE key = 'booking_prefix'");
  return `${prefix?.value || "AGD"}-${next}-${sufixoAleatorio()}`;
}

/** 32 símbolos: 2-9 e A-Z sem I e O (5 bits cada). */
const ALFABETO = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const TAMANHO_SUFIXO = 6;

export function sufixoAleatorio(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TAMANHO_SUFIXO));
  let out = "";
  for (const b of bytes) out += ALFABETO[b & 31];
  return out;
}

/** O código está no formato novo (com sufixo aleatório)? Os antigos `AGD-N` não. */
export function codigoPublicoValido(codigo: string): boolean {
  return /^[A-Za-z0-9]{1,12}-\d{1,12}-[2-9A-HJ-NP-Z]{6}$/.test(codigo);
}
