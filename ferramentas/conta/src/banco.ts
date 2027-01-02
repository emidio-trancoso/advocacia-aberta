/** Como o serviço abre o banco. Fica à parte do servidor.ts para poder ser conferido em teste. */

import { Database } from "bun:sqlite";

/** Quanto uma escrita espera por outra conexão antes de desistir. */
export const ESPERA_DA_TRAVA_MS = 5000;

/**
 * O arquivo é escrito também por outros processos da máquina (a cópia, a exportação de
 * listas). Sem espera, login, token e aceite falhariam na hora com "database is locked"
 * sempre que um deles estivesse escrevendo; com ela, a escrita aguarda a vez.
 */
export function abrirBanco(caminho: string): Database {
  const banco = new Database(caminho, { create: true });
  banco.run(`PRAGMA busy_timeout = ${ESPERA_DA_TRAVA_MS}`);
  banco.run("PRAGMA journal_mode = WAL");
  banco.run("PRAGMA foreign_keys = ON");
  return banco;
}
