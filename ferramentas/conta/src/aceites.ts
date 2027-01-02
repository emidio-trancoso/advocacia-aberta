/**
 * Os dois aceites do cadastro: receber o boletim e ser procurado pela Apolus.
 *
 * Cada mudança vira uma linha nova, com a versão do texto que a pessoa leu. O estado
 * atual é a linha mais recente de cada finalidade; as anteriores ficam como prova de
 * quando ela aceitou e de quando voltou atrás.
 */

import type { Database } from "bun:sqlite";

export const FINALIDADES = ["boletim", "contato_apolus"] as const;
export type Finalidade = (typeof FINALIDADES)[number];

/** Muda junto com o texto dos aceites em paginas.ts. */
export const VERSAO_DO_TEXTO = "2027-01-02";

export function prepararAceites(banco: Database): void {
  banco.run(`CREATE TABLE IF NOT EXISTS aceite (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    finalidade TEXT NOT NULL,
    aceito INTEGER NOT NULL,
    versao_do_texto TEXT NOT NULL,
    em TEXT NOT NULL
  )`);
  banco.run("CREATE INDEX IF NOT EXISTS aceite_por_pessoa ON aceite (user_id, finalidade, id)");
}

export function estadoDosAceites(banco: Database, userId: string): Record<Finalidade, boolean> {
  const estado = { boletim: false, contato_apolus: false };
  const linhas = banco
    .query<{ finalidade: string; aceito: number }, [string]>(
      "SELECT finalidade, aceito FROM aceite WHERE id IN (SELECT MAX(id) FROM aceite WHERE user_id = ? GROUP BY finalidade)",
    )
    .all(userId);
  for (const linha of linhas) {
    if ((FINALIDADES as readonly string[]).includes(linha.finalidade)) estado[linha.finalidade as Finalidade] = linha.aceito === 1;
  }
  return estado;
}

/** Grava só o que mudou. */
export function registrarAceites(banco: Database, userId: string, novo: Record<Finalidade, boolean>, agora = new Date()): void {
  const atual = estadoDosAceites(banco, userId);
  const inserir = banco.prepare("INSERT INTO aceite (user_id, finalidade, aceito, versao_do_texto, em) VALUES (?, ?, ?, ?, ?)");
  for (const finalidade of FINALIDADES) {
    if (novo[finalidade] === atual[finalidade]) continue;
    inserir.run(userId, finalidade, novo[finalidade] ? 1 : 0, VERSAO_DO_TEXTO, agora.toISOString());
  }
}
