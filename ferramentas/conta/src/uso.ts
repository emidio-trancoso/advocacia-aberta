/**
 * Quanto cada pessoa usou a pesquisa: chamadas por dia, por ferramenta e por programa.
 *
 * É o que a página da conta mostra. O conector entrega as somas em lote (ver
 * remessa-de-uso.ts, no motor); aqui elas são somadas por dia. Não há hora de cada
 * busca nem o que foi pesquisado: essas duas coisas não chegam a este serviço.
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
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;
// Nome de ferramenta do catálogo do conector: minúsculas e sublinhado.
const FERRAMENTA = /^[a-z][a-z_]{1,39}$/;
const MAX_LINHAS_POR_LOTE = 50_000;

function linhaValida(linha: unknown): linha is LinhaDeUso {
  if (!linha || typeof linha !== "object") return false;
  const l = linha as Record<string, unknown>;
  return (
    typeof l.conta === "string" && l.conta.length > 0 && l.conta.length <= 64 &&
    typeof l.dia === "string" && DIA.test(l.dia) &&
    typeof l.ferramenta === "string" && FERRAMENTA.test(l.ferramenta) &&
    typeof l.programa === "string" && l.programa.length <= 60 &&
    typeof l.chamadas === "number" && Number.isInteger(l.chamadas) && l.chamadas > 0 && l.chamadas <= 1_000_000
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
export function somarUso(banco: Database, linhas: unknown): { entraram: number; desconhecidas: string[] } {
  const desconhecidas = new Set<string>();
  if (!Array.isArray(linhas) || linhas.length > MAX_LINHAS_POR_LOTE) return { entraram: 0, desconhecidas: [] };
  const existe = banco.prepare<{ n: number }, [string]>("SELECT 1 AS n FROM user WHERE id = ?");
  const somar = banco.prepare(
    `INSERT INTO uso (user_id, dia, ferramenta, programa, chamadas) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, dia, ferramenta, programa) DO UPDATE SET chamadas = chamadas + excluded.chamadas`,
  );
  let entraram = 0;
  banco.transaction(() => {
    for (const linha of linhas) {
      if (!linhaValida(linha)) continue;
      if (!existe.get(linha.conta)) {
        desconhecidas.add(linha.conta);
        continue;
      }
      somar.run(linha.conta, linha.dia, linha.ferramenta, linha.programa.trim() || "(sem identificação)", linha.chamadas);
      entraram += 1;
    }
  })();
  return { entraram, desconhecidas: [...desconhecidas] };
}

const diaDeBrasilia = (agora: Date): string =>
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
