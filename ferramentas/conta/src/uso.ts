/**
 * Quanto cada pessoa usou a pesquisa: chamadas por dia, por ferramenta e por programa.
 *
 * É o que a página da conta mostra. O conector entrega as somas em lote (ver
 * remessa-de-uso.ts, no motor); aqui elas são somadas por dia. Não há hora de cada
 * busca nem o que foi pesquisado: essas duas coisas não chegam a este serviço.
 *
 * Além das somas por dia, fica por conta o instante em que chegou o primeiro lote com uso
 * dela e o instante do último (`uso_instante`). É a hora em que o conector entregou o
 * lote, poucos minutos depois da consulta, não a hora de cada consulta. Serve ao relatório
 * das contas (tempo entre criar a conta e a primeira consulta) e sai junto com a conta.
 */

import type { Database } from "bun:sqlite";

export interface LinhaDeUso {
  readonly conta: string;
  readonly dia: string;
  readonly ferramenta: string;
  readonly programa: string;
  readonly chamadas: number;
}

export interface ResumoDoUso {
  readonly total: number;
  readonly dias: number;
  /** Primeiro e último dia com uso, "AAAA-MM-DD" no dia de Brasília. */
  readonly desde: string | null;
  readonly ultimoDia: string | null;
  readonly ultimos30: number;
  readonly porFerramenta: readonly { readonly nome: string; readonly chamadas: number }[];
}

export function prepararUso(banco: Database): void {
  banco.run(`CREATE TABLE IF NOT EXISTS uso (
    user_id TEXT NOT NULL,
    dia TEXT NOT NULL,
    ferramenta TEXT NOT NULL,
    programa TEXT NOT NULL,
    chamadas INTEGER NOT NULL,
    PRIMARY KEY (user_id, dia, ferramenta, programa)
  )`);
  // Lotes já somados, pelo identificador que o conector manda. Um lote repetido (a resposta
  // se perdeu e o conector tentou de novo) é reconhecido aqui e não soma outra vez.
  banco.run("CREATE TABLE IF NOT EXISTS uso_lote (id TEXT PRIMARY KEY, quando INTEGER NOT NULL)");
  // `primeiro` fica vazio na conta que já tinha uso somado quando este registro começou:
  // a hora da primeira consulta dela não foi guardada, e não se inventa.
  banco.run("CREATE TABLE IF NOT EXISTS uso_instante (user_id TEXT PRIMARY KEY, primeiro INTEGER, ultimo INTEGER NOT NULL)");
}

/** Por quanto tempo o identificador de um lote é lembrado. O conector repete em minutos. */
const GUARDA_DO_LOTE_MS = 7 * 24 * 60 * 60 * 1000;

const DIA = /^\d{4}-\d{2}-\d{2}$/;
/** Dia que existe no calendário: "2027-02-30" tem o formato e não é um dia. */
const diaExiste = (dia: string): boolean => {
  if (!DIA.test(dia)) return false;
  const data = new Date(`${dia}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === dia;
};
/** Teto de chamadas numa linha. Uma conta não faz mais que isto num dia, numa ferramenta. */
const MAX_CHAMADAS_POR_LINHA = 20_000;
const MAX_PROGRAMA = 60;
// Nome de ferramenta do catálogo do conector: minúsculas e sublinhado.
const FERRAMENTA = /^[a-z][a-z_]{1,39}$/;
export const MAX_LINHAS_POR_LOTE = 50_000;

function linhaValida(linha: unknown): linha is LinhaDeUso {
  if (!linha || typeof linha !== "object") return false;
  const l = linha as Record<string, unknown>;
  return (
    typeof l.conta === "string" && l.conta.length > 0 && l.conta.length <= 64 &&
    typeof l.dia === "string" && diaExiste(l.dia) &&
    typeof l.ferramenta === "string" && FERRAMENTA.test(l.ferramenta) &&
    typeof l.programa === "string" &&
    typeof l.chamadas === "number" && Number.isInteger(l.chamadas) && l.chamadas > 0 && l.chamadas <= MAX_CHAMADAS_POR_LINHA
  );
}

/**
 * Soma um lote. Linha malformada e linha de conta que não existe são ignoradas: quem
 * apagou a conta não volta a ter uso guardado por causa de um token que ainda valia.
 * Devolve quantas linhas entraram.
 */
export function registrarUso(banco: Database, linhas: unknown): number {
  return somarUso(banco, linhas).entraram;
}

/** O mesmo, dizendo também quais contas do lote não existem: o conector para de aceitar o token delas. */
export function somarUso(
  banco: Database,
  linhas: unknown,
  lote?: string,
  agora: number = Date.now(),
): { entraram: number; desconhecidas: string[]; recusadas: number; repetido: boolean } {
  const desconhecidas = new Set<string>();
  if (!Array.isArray(linhas) || linhas.length > MAX_LINHAS_POR_LOTE) {
    return { entraram: 0, desconhecidas: [], recusadas: Array.isArray(linhas) ? linhas.length : 0, repetido: false };
  }
  const idDoLote = typeof lote === "string" && /^[A-Za-z0-9-]{8,64}$/.test(lote) ? lote : null;
  let recusadas = 0;
  let repetido = false;
  const existe = banco.prepare<{ n: number }, [string]>("SELECT 1 AS n FROM user WHERE id = ?");
  const somar = banco.prepare(
    `INSERT INTO uso (user_id, dia, ferramenta, programa, chamadas) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, dia, ferramenta, programa) DO UPDATE SET chamadas = chamadas + excluded.chamadas`,
  );
  // Na primeira linha de cada conta neste lote, antes de somar: se ela já tinha uso e não
  // tinha instante, o primeiro fica vazio; senão, é agora. O último é sempre o mais recente.
  const marcar = banco.prepare(
    `INSERT INTO uso_instante (user_id, primeiro, ultimo)
     VALUES (?1, CASE WHEN EXISTS (SELECT 1 FROM uso WHERE user_id = ?1) THEN NULL ELSE ?2 END, ?2)
     ON CONFLICT (user_id) DO UPDATE SET ultimo = MAX(ultimo, excluded.ultimo)`,
  );
  const marcadas = new Set<string>();
  let entraram = 0;
  banco.transaction(() => {
    // Lote sem linhas é só a pergunta do conector pelas contas apagadas: não deixa marca.
    if (idDoLote && linhas.length > 0) {
      banco.run("DELETE FROM uso_lote WHERE quando < ?", [agora - GUARDA_DO_LOTE_MS]);
      // A marca do lote e a soma entram na mesma transação: ou as duas, ou nenhuma.
      const novo = banco.run("INSERT OR IGNORE INTO uso_lote (id, quando) VALUES (?, ?)", [idDoLote, agora]);
      if (novo.changes === 0) repetido = true;
    }
    for (const linha of linhas) {
      if (!linhaValida(linha)) {
        recusadas += 1;
        continue;
      }
      if (!existe.get(linha.conta)) {
        desconhecidas.add(linha.conta);
        continue;
      }
      // Lote repetido: as contas que não existem ainda são devolvidas, mas nada é somado.
      if (repetido) continue;
      if (!marcadas.has(linha.conta)) {
        marcadas.add(linha.conta);
        marcar.run(linha.conta, agora);
      }
      somar.run(linha.conta, linha.dia, linha.ferramenta, linha.programa.trim().slice(0, MAX_PROGRAMA) || "(sem identificação)", linha.chamadas);
      entraram += 1;
    }
  })();
  return { entraram, desconhecidas: [...desconhecidas], recusadas, repetido };
}

export const diaDeBrasilia = (agora: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);

/** Trinta dias contando hoje: o dia de hoje e os 29 anteriores. */
function inicioDosUltimos30(agora: Date): string {
  const [ano, mes, dia] = diaDeBrasilia(agora).split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, dia - 29)).toISOString().slice(0, 10);
}

export function resumoDoUso(banco: Database, userId: string, agora = new Date()): ResumoDoUso {
  const geral = banco
    .query<{ total: number | null; dias: number; desde: string | null; ultimo: string | null }, [string]>(
      "SELECT SUM(chamadas) AS total, COUNT(DISTINCT dia) AS dias, MIN(dia) AS desde, MAX(dia) AS ultimo FROM uso WHERE user_id = ?",
    )
    .get(userId);
  const recentes = banco
    .query<{ total: number | null }, [string, string]>("SELECT SUM(chamadas) AS total FROM uso WHERE user_id = ? AND dia >= ?")
    .get(userId, inicioDosUltimos30(agora));
  const porFerramenta = banco
    .query<{ nome: string; chamadas: number }, [string]>(
      "SELECT ferramenta AS nome, SUM(chamadas) AS chamadas FROM uso WHERE user_id = ? GROUP BY ferramenta ORDER BY chamadas DESC, ferramenta",
    )
    .all(userId);
  return {
    total: geral?.total ?? 0,
    dias: geral?.dias ?? 0,
    desde: geral?.desde ?? null,
    ultimoDia: geral?.ultimo ?? null,
    ultimos30: recentes?.total ?? 0,
    porFerramenta,
  };
}
