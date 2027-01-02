/**
 * Configuração interna do serviço, guardada no próprio banco: valores que ele mesmo cria
 * na primeira vez e que nunca saem em relatório, lista ou tela.
 *
 *   rastros_desde       dia (de Brasília) em que os contadores de saída e os instantes de
 *                       uso passaram a ser gravados. O relatório diz a partir de quando conta.
 *   segredo_dos_resumos chave do resumo dos e-mails exportados (ver retirada.ts).
 */

import type { Database } from "bun:sqlite";

export const temTabela = (banco: Database, nome: string): boolean =>
  banco.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome) !== null;

export function prepararInterno(banco: Database): void {
  banco.run("CREATE TABLE IF NOT EXISTS configuracao_interna (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)");
}

/** O valor guardado, ou `null` se não há (ou se o banco ainda não tem a tabela). */
export function valorInterno(banco: Database, chave: string): string | null {
  if (!temTabela(banco, "configuracao_interna")) return null;
  return banco.query<{ valor: string }, [string]>("SELECT valor FROM configuracao_interna WHERE chave = ?").get(chave)?.valor ?? null;
}

/**
 * Grava o valor só se a chave ainda não existe e devolve o que ficou guardado. Dois
 * processos que cheguem juntos (o serviço e o programa das listas) ficam com o mesmo.
 */
export function definirUmaVez(banco: Database, chave: string, valor: () => string): string {
  const atual = valorInterno(banco, chave);
  if (atual !== null) return atual;
  prepararInterno(banco);
  banco.run("INSERT OR IGNORE INTO configuracao_interna (chave, valor) VALUES (?, ?)", [chave, valor()]);
  return valorInterno(banco, chave)!;
}

/** Marca, uma vez só, o dia em que os rastros começaram a ser gravados neste banco. */
export function marcarInicioDosRastros(banco: Database, dia: string): string {
  return definirUmaVez(banco, "rastros_desde", () => dia);
}
