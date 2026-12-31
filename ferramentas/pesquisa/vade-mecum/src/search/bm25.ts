/**
 * Ordenação por raridade da palavra (BM25) sobre o texto do dispositivo.
 *
 * Substitui a soma de pontos fixos da busca de legislação (BASE-060), que
 * tinha dois defeitos medidos: (a) palavra aparentada pelos quatro primeiros
 * caracteres — "contestação" casava com "contra", "contrato", "contas" — e
 * (b) empate decidido pela posição do artigo no diploma. Aqui:
 *
 *  - a palavra é reduzida ao radical por regra de sufixo ("contestação" e
 *    "contestar" → "contest"; "contrato" → "contrat"), e só radical igual casa;
 *  - palavra rara no diploma pesa mais que palavra comum ("prazo" aparece em
 *    centenas de artigos do CPC; "contestação", em dezenas);
 *  - repetir a palavra no artigo conta, com teto, e artigo longo não ganha só
 *    por ser longo;
 *  - o empate cai primeiro em quem casou mais palavras distintas, depois no
 *    dispositivo mais curto, e só por último na ordem do diploma.
 *
 * Sem dependência externa: o radical é uma redução leve, escrita para o
 * vocabulário de lei, e vale igual para o texto e para a consulta — o que
 * importa é a simetria, não a correção morfológica.
 */

import { STOPWORDS } from "./utils.js";

const SUFIXOS = [
  "amentos", "imentos", "amento", "imento",
  "adores", "adoras", "adora", "ador",
  "encias", "ancias", "encia", "ancia",
  "idades", "idade",
  "acao", "icao",
  "aveis", "iveis", "avel", "ivel",
  "arios", "arias", "ario", "aria",
  "antes", "ante",
  "adas", "ados", "idas", "idos", "ada", "ado", "ida", "ido",
  "ando", "endo", "indo",
  "ual", "al",
  "ar", "er", "ir",
] as const;

const RADICAL_MINIMO = 3;

// Plural que a regra geral erra, e "pais", que sem acento tanto é "país"
// quanto "pais" e não pode virar "pai".
const IRREGULARES: Readonly<Record<string, string>> = {
  meses: "mes",
  paises: "pais",
  pais: "pais",
  // "-eis" sem acento tanto é "papéis" (papel) quanto "úteis" (útil); a regra
  // geral fica com o primeiro, e "dias úteis" é pergunta de todo dia.
  uteis: "util",
};

function singular(p: string): string {
  // hasOwn: "constructor" também é palavra e não pode achar o que o objeto herda.
  if (Object.hasOwn(IRREGULARES, p)) return IRREGULARES[p];
  if (p.length <= 3 || !p.endsWith("s")) return p;
  if (p.endsWith("oes") || p.endsWith("aes")) return `${p.slice(0, -3)}ao`;
  if (p.endsWith("ns")) return `${p.slice(0, -2)}m`;
  if (p.endsWith("res") && p.length > 4) return p.slice(0, -2);
  if (p.endsWith("zes") && p.length > 4) return p.slice(0, -2);
  if (p.endsWith("ais") && p.length > 4) return `${p.slice(0, -3)}al`;
  if (p.endsWith("eis") && p.length > 5) return `${p.slice(0, -3)}el`;
  if (p.endsWith("is") && !p.endsWith("eis") && !p.endsWith("ais") && p.length > 4) {
    return `${p.slice(0, -2)}il`;
  }
  return p.slice(0, -1);
}

/** Radical de uma palavra já normalizada (minúscula, sem acento). */
export function radical(palavra: string): string {
  let r = palavra;
  // Número fica como está. Toda palavra perde o plural; só a que continua com
  // mais de quatro letras perde sufixo — cortar sufixo de palavra curta funde
  // palavras que nada têm a ver.
  if (!/\d/.test(r)) {
    r = singular(r);
    if (r.length > 4) {
      for (const sufixo of SUFIXOS) {
        if (r.endsWith(sufixo) && r.length - sufixo.length >= RADICAL_MINIMO) {
          r = r.slice(0, -sufixo.length);
          break;
        }
      }
      if (r.length > RADICAL_MINIMO && /[aeo]$/.test(r)) r = r.slice(0, -1);
    }
  }
  return r;
}

// Letras com acento do português entram na palavra; "º", "ª" e "§" separam.
const PALAVRA = /[a-z0-9_\u00e0-\u00f6\u00f8-\u00ff]+/g;

/**
 * Radicais de um texto, na ordem, sem palavra funcional.
 *
 * O acento sai uma vez por palavra distinta, não por ocorrência: o índice de
 * "todos" lê o acervo inteiro. `memo` é o dicionário dessa economia e pertence
 * a quem indexa — a consulta do usuário não passa um, para palavra inventada
 * não ficar guardada no servidor.
 */
export function radicais(texto: string, memo?: Map<string, string>): string[] {
  const saida: string[] = [];
  // NFC primeiro: "ã" escrito como "a" + til combinante não entra na classe
  // de PALAVRA e partiria a palavra em duas.
  for (const bruta of texto.normalize("NFC").toLowerCase().match(PALAVRA) ?? []) {
    let r = memo?.get(bruta);
    if (r === undefined) {
      const limpa = bruta.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      // Número curto fica: "15 dias", "5 anos" e "30 dias" são o próprio
      // assunto da pergunta de prazo.
      const curta = limpa.length <= 2 && !/^\d+$/.test(limpa);
      r = !curta && !STOPWORDS.has(limpa) ? radical(limpa) : "";
      memo?.set(bruta, r);
    }
    if (r !== "") saida.push(r);
  }
  return saida;
}

/** Radicais distintos da consulta. */
export function radicaisDaConsulta(consulta: string): string[] {
  return [...new Set(radicais(consulta))];
}

export interface DocumentoBM25 {
  readonly id: string;
  readonly texto: string;
  /** Palavras-chave curadas do dispositivo; contam como texto de peso menor. */
  readonly rotulos?: readonly string[];
}

export interface AcertoBM25 {
  readonly id: string;
  readonly score: number;
  readonly casadas: number;
}

// Regulagem medida em 31/12/2026 contra o gabarito rejulgado (97 consultas de
// legislação). O resultado é um platô: variar K1 de 0,8 a 2, o peso do caput
// de 0,5 a 4 e o do rótulo de 1 a 4 move o nDCG@5 entre 0,82 e 0,85. Ficam os
// valores do meio, e não o melhor da grade — décimo ganho em 97 casos é ruído.
/** Quanto repetir a palavra continua somando (saturação do BM25). */
export const K1 = 1.2;
// Sem desconto por tamanho (o "b" do BM25 fica em zero): artigo de definição
// é longo (art. 3º do Código Florestal, art. 124 da Lei 9.279) e não pode
// perder por isso para o artigo curto que só menciona o assunto. O tamanho
// entra só no desempate.
/** Peso das palavras-chave curadas do dispositivo. */
export const PESO_ROTULO = 2;
/**
 * O começo do dispositivo diz do que ele trata ("A petição inicial indicará",
 * "A compensação efetua-se"). A primeira palavra vale 1 + PESO_CAPUT e o
 * acréscimo cai em linha reta até sumir na palavra de número TERMOS_DO_CAPUT.
 */
export const TERMOS_DO_CAPUT = 25;
export const PESO_CAPUT = 2;
/** Fração mínima das palavras da consulta que o dispositivo precisa ter. */
export const PISO_DE_COBERTURA = 0.4;

export class IndiceBM25 {
  private readonly ids: string[] = [];
  private readonly tamanhos: number[] = [];
  /**
   * termo → dispositivos e frequência ponderada (texto, caput e rótulo), em
   * vetores paralelos: com um Map por termo, o índice de "todos" passava de
   * 300 MB.
   */
  private readonly postings = new Map<
    string,
    { docs: Int32Array; pesos: Float32Array }
  >();

  constructor(documentos: readonly DocumentoBM25[]) {
    const memo = new Map<string, string>();
    const bruto = new Map<string, { docs: number[]; pesos: number[] }>();
    documentos.forEach((doc, posicao) => {
      const termos = radicais(doc.texto, memo);
      this.ids.push(doc.id);
      this.tamanhos.push(termos.length);
      const doDocumento = new Map<string, number>();
      termos.forEach((termo, i) => {
        const peso =
          i < TERMOS_DO_CAPUT ? 1 + PESO_CAPUT * (1 - i / TERMOS_DO_CAPUT) : 1;
        doDocumento.set(termo, (doDocumento.get(termo) ?? 0) + peso);
      });
      for (const rotulo of doc.rotulos ?? []) {
        for (const termo of radicais(rotulo, memo)) {
          doDocumento.set(termo, (doDocumento.get(termo) ?? 0) + PESO_ROTULO);
        }
      }
      for (const [termo, peso] of doDocumento) {
        let lista = bruto.get(termo);
        if (!lista) {
          lista = { docs: [], pesos: [] };
          bruto.set(termo, lista);
        }
        lista.docs.push(posicao);
        lista.pesos.push(peso);
      }
    });
    for (const [termo, lista] of bruto) {
      this.postings.set(termo, {
        docs: Int32Array.from(lista.docs),
        pesos: Float32Array.from(lista.pesos),
      });
      bruto.delete(termo);
    }
  }

  buscar(consulta: string, limite: number): AcertoBM25[] {
    const termos = radicaisDaConsulta(consulta);
    if (termos.length === 0) return [];
    const total = this.ids.length;
    const pontos = new Map<number, { score: number; casadas: number }>();
    for (const termo of termos) {
      const lista = this.postings.get(termo);
      if (!lista) continue;
      const n = lista.docs.length;
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      for (let i = 0; i < n; i++) {
        const posicao = lista.docs[i];
        const tf = lista.pesos[i];
        const atual = pontos.get(posicao) ?? { score: 0, casadas: 0 };
        atual.score += (idf * tf * (K1 + 1)) / (tf + K1);
        atual.casadas += 1;
        pontos.set(posicao, atual);
      }
    }
    const piso = Math.max(1, Math.ceil(termos.length * PISO_DE_COBERTURA));
    return [...pontos.entries()]
      .filter(([, p]) => p.casadas >= piso)
      .sort(
        ([posA, a], [posB, b]) =>
          b.score - a.score ||
          b.casadas - a.casadas ||
          this.tamanhos[posA] - this.tamanhos[posB] ||
          posA - posB,
      )
      .slice(0, limite)
      .map(([posicao, p]) => ({
        id: this.ids[posicao],
        score: p.score,
        casadas: p.casadas,
      }));
  }
}
