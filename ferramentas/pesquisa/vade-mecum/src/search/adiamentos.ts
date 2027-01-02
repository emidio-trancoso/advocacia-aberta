/**
 * Decisão de tribunal que muda a data em que uma lei começa a valer.
 *
 * O Planalto e o resumo trazem a data escrita na lei. Quando o STF a adia, a data é corrigida
 * aqui, na leitura, e novidades, comparação e consulta por artigo passam a dizer a mesma coisa.
 * Lê `base-juridica/decisoes_vigencia.json`, escrito à mão a partir da peça oficial, e relê
 * quando ele muda, sem reiniciar o serviço.
 */

import { readFileSync, statSync } from "node:fs";
import { dataDoSnapshot } from "./utils.js";

export interface Decisao {
  readonly processo: string;
  readonly decidida_em: string;
  readonly suspensao: { readonly de: string; readonly ate: string };
  readonly novo_inicio: string;
  readonly area: string;
  readonly titulo: string;
  readonly resumo: string;
  readonly situacao: string;
  /** Palavras com que se pergunta pela decisão e que o resumo não traz. */
  readonly assuntos: string;
  readonly fontes: ReadonlyArray<{ nome: string; url: string }>;
  readonly aviso_inicio: string;
  /** A lei adiada, como `leis_publicadas.json` a nomeia, e o código dela no acervo. */
  readonly norma: string;
  readonly diploma: string;
  readonly artigos_adiados: Readonly<Record<string, readonly string[]>>;
  /** Diplomas em que a mudança feita pela lei adiada também espera o novo início. */
  readonly mudancas_adiadas_em: readonly string[];
  /** "1 a 5-A" é intervalo; "40-A" é artigo só. */
  readonly revogacoes_suspensas: Readonly<Record<string, { pela: string; artigos: readonly string[] }>>;
  /** Lei nova com data que a decisão muda e que a comparação não traz. */
  readonly leis: Readonly<Record<string, string>>;
}

const ARQUIVO = new URL("../../../../../base-juridica/decisoes_vigencia.json", import.meta.url).pathname;
let guardado: { quando: number; decisoes: readonly Decisao[] } | undefined;
const NENHUMA: readonly Decisao[] = [];

export function lerDecisoes(): readonly Decisao[] {
  try {
    const quando = statSync(ARQUIVO).mtimeMs;
    if (guardado?.quando !== quando) guardado = { quando, decisoes: JSON.parse(readFileSync(ARQUIVO, "utf8")).decisoes };
  } catch {
    // Instalação sem o arquivo, ou arquivo no meio da troca: segue valendo o último lido.
  }
  return guardado?.decisoes ?? NENHUMA;
}

const suspende = (d: Decisao, dia: string) => dia >= d.suspensao.de && dia <= d.suspensao.ate;
const link = (d: Decisao) => `[decisão na ${d.processo}](${d.fontes[0].url})`;

/** A mudança que a decisão adia sai com o novo início e com a decisão que o fixou. */
export function comNovoInicio<M extends { codigo: string; norma: string; vale_desde: string }>(m: M): M & { adiada?: string } {
  const d = lerDecisoes().find((x) => suspende(x, m.vale_desde)
    && (m.codigo === x.diploma || (m.norma === x.norma && x.mudancas_adiadas_em.includes(m.codigo))));
  return d ? { ...m, vale_desde: d.novo_inicio, adiada: `A data da lei era ${dataDoSnapshot(m.vale_desde)}; o STF a adiou (${link(d)}).` } : m;
}

/** "LC 214" e "Lei Complementar nº 214, de 2025"; o resumo escreve das duas formas. */
function falaDoDiploma(onde: string, { norma }: Decisao): boolean {
  const numero = /([\d.]+)\//.exec(norma)?.[1].replaceAll(".", "\\.");
  return new RegExp(`(?:LC|Complementar)\\s+(?:nº\\s*)?${numero}(?!\\d)`, "i").test(onde);
}

type Comparada = { readonly tema: string; readonly onde: string; readonly vale_desde: string };

/** A lei nova com as datas corrigidas e o aviso do que o tribunal adiou nela. */
export function leiComNovoInicio<C extends Comparada, L extends { norma: string; comparacao: readonly C[] }>(lei: L): L & { adiado?: string } {
  let comparacao = lei.comparacao;
  const avisos: string[] = [];
  for (const d of lerDecisoes()) {
    const atinge = (c: C) => suspende(d, c.vale_desde) && falaDoDiploma(c.onde, d);
    const temas = comparacao.filter(atinge).map((c) => c.tema);
    const oQue = temas.length > 0 ? `só começa em ${dataDoSnapshot(d.novo_inicio)}: ${temas.join("; ")}` : d.leis[lei.norma];
    if (!oQue) continue;
    avisos.push(`**Adiado pelo STF:** ${oQue} (${link(d)}).`);
    comparacao = comparacao.map((c) => atinge(c) ? { ...c, vale_desde: d.novo_inicio } : c);
  }
  return avisos.length > 0 ? { ...lei, comparacao, adiado: avisos.join(" ") } : lei;
}

/** "5-A" vem depois de "5" e antes de "6". */
function ordem(artigo: string): [number, string] {
  const [, numero, letra = ""] = /^(\d+)(?:-([A-Z]+))?/.exec(artigo.replaceAll(".", "")) ?? [];
  return [Number(numero), letra];
}
const antesOuIgual = ([a, x]: [number, string], [b, y]: [number, string]) => a < b || (a === b && x <= y);

export function noIntervalo(artigo: string, intervalo: string): boolean {
  const [de, ate] = intervalo.split(" a ");
  if (!ate) return artigo === de;
  // "arts. 1º a 16" leva o 2-A, que está no meio, e não o 16-A, que vem depois.
  return antesOuIgual(ordem(de), ordem(artigo)) && antesOuIgual(ordem(artigo), ordem(ate));
}

/** A linha que vai no alto do artigo enquanto a suspensão dura. */
export function avisoDoArtigo(codigo: string, artigo: string, mudadoPor: readonly string[], hoje: string): string {
  return lerDecisoes().filter((d) => hoje >= d.decidida_em && hoje <= d.suspensao.ate).map((d) => {
    const ate = dataDoSnapshot(d.suspensao.ate);
    const revogacao = d.revogacoes_suspensas[codigo];
    if (revogacao?.artigos.some((i) => noIntervalo(artigo, i))) {
      return `**Segue valendo até ${ate}:** o STF suspendeu a revogação que atingiria este artigo, no todo ou em parte, em ${dataDoSnapshot(d.suspensao.de)} (${revogacao.pela}; ${link(d)}).\n`;
    }
    if (codigo === d.diploma || d.artigos_adiados[codigo]?.includes(artigo)) {
      return `**Adiado pelo STF:** ${d.aviso_inicio} (${link(d)}).\n`;
    }
    if (mudadoPor.includes(d.norma)) {
      return `**STF:** estão suspensas até ${ate} as normas que mudam a tributação a partir de ${dataDoSnapshot(d.suspensao.de)} (${link(d)}).\n`;
    }
    return "";
  }).join("");
}

export const formatarDecisao = (d: Decisao): string =>
  `**${d.titulo}.**\n${d.resumo} ${d.situacao}\n**Fontes:** ${d.fontes.map((f) => `[${f.nome}](${f.url})`).join("; ")}.`;
