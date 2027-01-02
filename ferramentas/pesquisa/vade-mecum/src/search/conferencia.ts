/**
 * Quando cada família foi conferida na fonte oficial pela última vez.
 *
 * A data do arquivo diz quando o texto mudou; coleção que o tribunal não altera fica com data
 * antiga mesmo conferida hoje. Lê `base-juridica/verificacoes.json`, que a rotina de hora em hora
 * grava, e relê quando ele muda, sem reiniciar o serviço.
 */

import { readFileSync, statSync } from "node:fs";
import { diaEmBrasilia } from "./publicadas.js";
import { dataDoSnapshot } from "./utils.js";

const ARQUIVO = new URL("../../../../../base-juridica/verificacoes.json", import.meta.url).pathname;
type Conjuntos = Readonly<Record<string, { conferido_em?: string }>>;
let guardado: { quando: number; conjuntos: Conjuntos } | undefined;

function ler(): Conjuntos {
  try {
    const quando = statSync(ARQUIVO).mtimeMs;
    if (guardado?.quando !== quando) guardado = { quando, conjuntos: JSON.parse(readFileSync(ARQUIVO, "utf8")).conjuntos };
  } catch {
    // Arquivo no meio da troca: segue valendo o último lido.
  }
  return guardado?.conjuntos ?? {};
}

/** A data brasileira da última conferência; na legislação, a do conjunto conferido há mais tempo. */
export function conferidoEm(familia: string, conjuntos = ler()): string | null {
  const instantes = Object.entries(conjuntos)
    .filter(([chave]) => familia === "legislacao" ? chave.startsWith("legislacao") : chave === familia)
    .map(([, c]) => c.conferido_em);
  if (instantes.length === 0 || instantes.some((i) => !i)) return null;
  return dataDoSnapshot(diaEmBrasilia((instantes as string[]).sort()[0]));
}
