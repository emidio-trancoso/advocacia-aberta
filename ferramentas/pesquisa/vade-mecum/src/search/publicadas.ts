/**
 * O que já foi publicado e ainda não vale, ou vale e ainda não está no texto compilado.
 *
 * O Planalto só mostra a mudança quando a consolida. Entre a publicação e a entrada em vigor,
 * quem consulta o artigo precisa saber até quando ele fica como está e o que entra depois.
 * `ferramentas/manutencao/leis_publicadas.py` lê cada lei no dia em que sai e grava, por artigo,
 * o texto novo e a cláusula de vigência ao pé da letra. Aqui a data é comparada com o dia da
 * consulta, então o aviso muda sozinho quando a lei passa a valer.
 *
 * Cláusula que dá mais de uma data para o mesmo artigo não vira data: aparece como a lei a escreve.
 */

import { createRequire } from "module";
import { comNovoInicio } from "./adiamentos.js";
import { dataDoSnapshot, tokenize } from "./utils.js";

const require = createRequire(import.meta.url);

export interface MudancaPublicada {
  readonly codigo: string;
  readonly artigo: string;
  readonly tipo: "redacao" | "revogacao";
  readonly norma: string;
  readonly url: string;
  readonly publicada_em: string;
  readonly prazo: string;
  readonly vale_desde: string;
  readonly clausula: string;
  readonly texto: string;
  /** Leis que já mexeram neste texto novo antes de ele começar a valer. */
  readonly ajustada_por?: readonly string[];
  /** Presente quando um tribunal adiou a data da lei; `vale_desde` já é a nova. */
  readonly adiada?: string;
}

// Cláusula maior que isto só aparece quando é ela que responde pela data.
const CLAUSULA_CURTA = 300;

let porArtigo: Map<string, MudancaPublicada[]> | undefined;

function indice(): Map<string, MudancaPublicada[]> {
  if (porArtigo) return porArtigo;
  porArtigo = new Map();
  let dados: { alteracoes: MudancaPublicada[] };
  try {
    dados = require("../../data/leis_publicadas.json");
  } catch {
    return porArtigo; // sem o arquivo, o artigo sai como sempre saiu
  }
  for (const mudanca of dados.alteracoes) {
    const chave = `${mudanca.codigo} ${mudanca.artigo}`;
    porArtigo.set(chave, [...(porArtigo.get(chave) ?? []), mudanca]);
  }
  return porArtigo;
}

/** O dia de hoje em Brasília, onde a lei passa a valer. */
export function hojeEmBrasilia(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

export function mudancasPublicadas(codigo: string, artigo: string): readonly MudancaPublicada[] {
  return (indice().get(`${codigo} ${artigo}`) ?? []).map(comNovoInicio);
}

/** O dia, em Brasília, de um instante gravado em UTC. */
export function diaEmBrasilia(instante: string): string {
  return new Date(instante).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

/** Todas as mudanças por artigo que têm data certa para começar a valer. */
export function mudancasComData(): MudancaPublicada[] {
  return [...indice().values()].flat().filter((m) => m.vale_desde).map(comNovoInicio);
}

/** Artigos que só existem na lei já publicada e respondem às palavras da consulta. */
export function artigosSoPublicados(
  query: string,
  codigos: readonly string[],
  existe: (codigo: string, artigo: string) => boolean,
): Array<{ codigo: string; artigo: string }> {
  const palavras = tokenize(query);
  if (palavras.length === 0) return [];
  const minimo = Math.ceil(palavras.length * 0.6);
  const achados: Array<{ codigo: string; artigo: string; casadas: number }> = [];
  for (const mudancas of indice().values()) {
    const { codigo, artigo } = mudancas[0];
    if (!codigos.includes(codigo) || existe(codigo, artigo)) continue;
    const texto = new Set(mudancas.flatMap((m) => (m.tipo === "redacao" ? tokenize(m.texto) : [])));
    const casadas = palavras.filter((palavra) => texto.has(palavra)).length;
    if (casadas >= minimo) achados.push({ codigo, artigo, casadas });
  }
  return achados.sort((a, b) => b.casadas - a.casadas).map(({ codigo, artigo }) => ({ codigo, artigo }));
}

function vespera(data: string): string {
  const dia = new Date(`${data}T12:00:00Z`);
  dia.setUTCDate(dia.getUTCDate() - 1);
  return dataDoSnapshot(dia.toISOString());
}

function citar(texto: string): string {
  return texto
    .split("\n")
    .map((linha) => (linha ? `> ${linha}` : ">"))
    .join("\n");
}

/** "(Redação dada pela Lei Complementar nº 214, de 2025)" cita a LC 214; "art. 214" não. */
function cita(texto: string, norma: string): boolean {
  const [, especie, numero] = /^(.+) ([\d.]+)\//.exec(norma) ?? [];
  if (!numero) return false;
  return new RegExp(`${especie}\\s+n?[º°o.]*\\s*${numero.replaceAll(".", "\\.")}(?!\\d)`).test(texto);
}

/** `primeira`: só a mudança mais próxima diz até quando o artigo fica como está. */
function descrever(
  mudanca: MudancaPublicada,
  textoAtual: string,
  hoje: string,
  primeira: boolean,
): string {
  const ajustes = mudanca.ajustada_por?.length
    ? `, com ajustes da ${mudanca.ajustada_por.join(" e da ")}`
    : "";
  const lei = `[${mudanca.norma}](${mudanca.url}), publicada em ${dataDoSnapshot(mudanca.publicada_em)}${ajustes}`;
  const desde = mudanca.vale_desde ? dataDoSnapshot(mudanca.vale_desde) : "";
  const revoga = mudanca.tipo === "revogacao";
  const futura = mudanca.vale_desde > hoje;
  const jaNoTexto = cita(textoAtual, mudanca.norma);

  let aviso: string;
  if (!desde) {
    aviso = `**${revoga ? "Revogação" : "Mudança"} já publicada, pela ${lei}.** Desde quando vale, neste artigo, depende da cláusula abaixo.`;
  } else if (futura) {
    const prazo = mudanca.prazo ? `, com prazo de ${mudanca.prazo} para começar a valer` : "";
    const oQue = revoga ? "este artigo ou trechos dele ficam revogados" : "entra o texto novo";
    aviso = textoAtual && !primeira
      ? `**A partir de ${desde}, também: ${oQue}**, pela ${lei}${prazo}.`
      : textoAtual
      ? `**Vale como está até ${vespera(mudanca.vale_desde)}. A partir de ${desde}, ${oQue}**, pela ${lei}${prazo}.`
      : `**Ainda não vale. Entra em vigor em ${desde}**, pela ${lei}${prazo}.`;
    if (jaNoTexto) aviso += " O texto compilado acima já cita essa lei e pode trazer trechos que ainda não valem.";
  } else {
    aviso = `**Já mudou em ${desde}**, pela ${lei}. O texto compilado do Planalto ainda não traz a mudança.`;
  }

  if (mudanca.adiada) aviso += ` ${mudanca.adiada}`;

  const partes = [aviso];
  if (!desde || mudanca.clausula.length <= CLAUSULA_CURTA) {
    partes.push(`Quando vale, nas palavras da lei: "${mudanca.clausula}"`);
  }
  if (revoga) {
    partes.push(`O que a lei revoga:\n\n${citar(mudanca.texto)}`);
  } else {
    const legenda = mudanca.texto.includes("[...]") ? " ([...] é o trecho em que a lei não mexe)" : "";
    partes.push(`Texto novo${legenda}:\n\n${citar(mudanca.texto)}`);
  }
  return partes.join("\n\n");
}

/** A linha que vai no alto da resposta, antes do texto do artigo. */
export function resumirMudancas(mudancas: readonly MudancaPublicada[], hoje: string): string {
  if (mudancas.length === 0) return "";
  const futuras = mudancas.map((m) => m.vale_desde).filter((data) => data > hoje).sort();
  const jaMudou = mudancas.some((m) => m.vale_desde && m.vale_desde <= hoje);
  const quando = jaMudou
    ? "este artigo já mudou e o texto abaixo é o anterior"
    : futuras.length > 0
      ? `este artigo muda em ${dataDoSnapshot(futuras[0])}`
      : "há mudança já publicada para este artigo";
  const onde = mudancas.some((m) => m.tipo === "redacao")
    ? "O texto novo está depois do atual."
    : "O que a lei revoga está depois do texto atual.";
  return `**Atenção:** ${quando}. ${onde}\n`;
}

export function formatarMudancas(
  mudancas: readonly MudancaPublicada[],
  textoAtual: string,
  hoje: string,
): string {
  if (mudancas.length === 0) return "";
  const titulo = textoAtual ? "### O que muda neste artigo\n\n" : "";
  // Sem data vai para o fim: não dá para dizer se vem antes ou depois das outras.
  const emOrdem = [...mudancas].sort((a, b) => (a.vale_desde || "9").localeCompare(b.vale_desde || "9"));
  const primeira = emOrdem.find((m) => m.vale_desde > hoje);
  return `${titulo}${emOrdem.map((m) => descrever(m, textoAtual, hoje, m === primeira)).join("\n\n")}\n`;
}
