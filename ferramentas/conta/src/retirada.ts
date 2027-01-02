/**
 * Retirada de quem apagou a conta de uma lista que já tinha saído.
 *
 * Uma lista exportada (exportar.ts) fica com quem a recebeu. Se a pessoa apaga a conta, o
 * e-mail sai do banco na hora, e sem mais nada não haveria como saber depois que ela tem
 * de sair da lista. O que fica guardado para isso, sem e-mail:
 *
 * - `exportacao_resumo`: para cada e-mail exportado, um resumo com chave (HMAC-SHA-256),
 *   a lista e a data da exportação mais recente. O resumo não se desfaz em e-mail, e sem
 *   a chave ninguém consegue conferir se um e-mail está ali.
 * - `retirada_pendente`: quando a pessoa apaga a conta e o resumo do e-mail dela consta de
 *   alguma exportação, fica o resumo, a lista e o instante. As linhas dela em
 *   `exportacao_resumo` saem nessa hora.
 *
 * A chave é sorteada uma vez e fica em `configuracao_interna` (interno.ts). Nunca sai do
 * banco: não vai para lista, relatório nem registro.
 *
 * As duas tabelas têm prazo: a limpeza diária (limpeza.ts) tira o que tem mais de 180 dias.
 */

import type { Database } from "bun:sqlite";
import { createHmac, randomBytes } from "node:crypto";
import { definirUmaVez, prepararInterno, temTabela, valorInterno } from "./interno";

/** Por quanto tempo ficam o resumo de um e-mail exportado e a retirada pendente. */
export const GUARDA_DA_RETIRADA_DIAS = 180;
export const GUARDA_DA_RETIRADA_MS = GUARDA_DA_RETIRADA_DIAS * 86_400_000;

const CHAVE = "segredo_dos_resumos";

export function prepararRetirada(banco: Database): void {
  prepararInterno(banco);
  banco.run(`CREATE TABLE IF NOT EXISTS exportacao_resumo (
    resumo TEXT NOT NULL,
    lista TEXT NOT NULL,
    quando INTEGER NOT NULL,
    PRIMARY KEY (resumo, lista)
  )`);
  banco.run(`CREATE TABLE IF NOT EXISTS retirada_pendente (
    resumo TEXT NOT NULL,
    lista TEXT NOT NULL,
    quando INTEGER NOT NULL,
    PRIMARY KEY (resumo, lista)
  )`);
}

/** A chave dos resumos. Com `criar`, sorteia uma se ainda não há; sem, devolve `null`. */
export function segredoDosResumos(banco: Database, criar = false): Buffer | null {
  const valor = criar ? definirUmaVez(banco, CHAVE, () => randomBytes(32).toString("hex")) : valorInterno(banco, CHAVE);
  return valor === null ? null : Buffer.from(valor, "hex");
}

/** O resumo de um e-mail: o mesmo para "Ana@Exemplo.test " e "ana@exemplo.test". */
export const resumoDoEmail = (segredo: Buffer, email: string): string =>
  createHmac("sha256", segredo).update(email.trim().toLowerCase()).digest("hex");

/** Anota os e-mails que saíram numa lista: só o resumo de cada um, a lista e a data. */
export function anotarExportados(banco: Database, lista: string, emails: readonly string[], agora: number): void {
  if (emails.length === 0) return;
  prepararRetirada(banco);
  const segredo = segredoDosResumos(banco, true)!;
  const anotar = banco.prepare(
    `INSERT INTO exportacao_resumo (resumo, lista, quando) VALUES (?, ?, ?)
     ON CONFLICT (resumo, lista) DO UPDATE SET quando = MAX(quando, excluded.quando)`,
  );
  for (const email of emails) anotar.run(resumoDoEmail(segredo, email), lista, agora);
}

/**
 * Chamado por apagar.ts, dentro da transação que apaga a conta e antes de o e-mail sair:
 * se o e-mail consta de alguma exportação, deixa uma retirada pendente por lista e tira
 * os resumos da exportação. Devolve em quantas listas a pessoa estava.
 */
export function anotarRetiradaDeQuemApagou(banco: Database, email: string, agora: number): number {
  if (!temTabela(banco, "exportacao_resumo") || !temTabela(banco, "retirada_pendente")) return 0;
  const segredo = segredoDosResumos(banco);
  if (!segredo) return 0;
  const resumo = resumoDoEmail(segredo, email);
  const listas = banco.query<{ lista: string }, [string]>("SELECT lista FROM exportacao_resumo WHERE resumo = ?").all(resumo);
  for (const { lista } of listas) {
    banco.run("INSERT OR REPLACE INTO retirada_pendente (resumo, lista, quando) VALUES (?, ?, ?)", [resumo, lista, agora]);
  }
  banco.run("DELETE FROM exportacao_resumo WHERE resumo = ?", [resumo]);
  return listas.length;
}

/** As retiradas pendentes de uma lista: resumo do e-mail → instante em que a conta foi apagada. */
export function retiradasPendentes(banco: Database, lista: string): Map<string, number> {
  if (!temTabela(banco, "retirada_pendente")) return new Map();
  const linhas = banco.query<{ resumo: string; quando: number }, [string]>("SELECT resumo, quando FROM retirada_pendente WHERE lista = ?").all(lista);
  return new Map(linhas.map((l) => [l.resumo, l.quando]));
}

/**
 * Tira o que passou do prazo. Banco que ainda não tem as tabelas: nada a tirar. As linhas
 * são contadas antes de sair, como no resto da limpeza (limpeza.ts).
 */
export function limparRetiradas(banco: Database, agora: number): { resumos: number; retiradas: number } {
  const limite = agora - GUARDA_DA_RETIRADA_MS;
  const tirar = (tabela: "exportacao_resumo" | "retirada_pendente"): number => {
    if (!temTabela(banco, tabela)) return 0;
    const n = banco.query<{ n: number }, [number]>(`SELECT COUNT(*) AS n FROM ${tabela} WHERE quando < ?`).get(limite)?.n ?? 0;
    if (n > 0) banco.run(`DELETE FROM ${tabela} WHERE quando < ?`, [limite]);
    return n;
  };
  return { resumos: tirar("exportacao_resumo"), retiradas: tirar("retirada_pendente") };
}
