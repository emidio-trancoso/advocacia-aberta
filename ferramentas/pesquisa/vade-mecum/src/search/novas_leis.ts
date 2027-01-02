/**
 * As leis novas, por data de publicação: o que saiu, como era, como ficou e desde quando vale.
 *
 * Lê `base-juridica/resumos.json`, que a rotina de hora em hora grava com um resumo por lei que
 * mudou o acervo. O arquivo fica fora de `data/` e é relido quando muda, sem reiniciar o serviço.
 * O resumo é escrito por IA a partir do texto oficial, e a resposta diz isso.
 */

import { readFileSync, statSync } from "node:fs";
import { leiComNovoInicio, lerDecisoes } from "./adiamentos.js";
import { buscarArtigo, codigoDoArquivo, type CodigoCodigo } from "./legislacao.js";
import { diplomaNaPergunta } from "./pergunta.js";
import { mudancasComData, type MudancaPublicada } from "./publicadas.js";
import { dataDoSnapshot, normalizeText, tokenize } from "./utils.js";

export interface ResumoDeLei {
  readonly norma: string;
  readonly url: string;
  readonly publicada_em: string;
  readonly promovido_em: string;
  readonly vacatio_legis: string;
  readonly titulo: string;
  readonly resumo: string;
  readonly vigencia: string;
  readonly atencao: string;
  readonly areas: readonly string[];
  readonly comparacao: ReadonlyArray<{ tema: string; onde: string; era: string; ficou: string; vale_desde: string }>;
  readonly noticias: ReadonlyArray<{ titulo: string; veiculo: string; url: string; data: string }>;
  /** Arquivo do diploma e os artigos dele que a lei mudou. */
  readonly artigos: Readonly<Record<string, readonly string[]>>;
  /** O que um tribunal adiou nesta lei; as datas da comparação já são as novas. */
  readonly adiado?: string;
}

export interface RegistroDeLeis {
  readonly resumos: readonly ResumoDeLei[];
  readonly faltam: ReadonlyArray<{ norma: string; promovido_em: string; url: string }>;
}

const ARQUIVO = new URL("../../../../../base-juridica/resumos.json", import.meta.url).pathname;
let guardado: { quando: number; registro: RegistroDeLeis } | undefined;

/** `null` quando a instalação não traz o arquivo, como na imagem de container. */
export function lerRegistro(arquivo = ARQUIVO): RegistroDeLeis | null {
  try {
    const quando = statSync(arquivo).mtimeMs;
    if (guardado?.quando !== quando) guardado = { quando, registro: JSON.parse(readFileSync(arquivo, "utf8")) };
  } catch {
    // Arquivo no meio da troca: segue valendo o último lido.
  }
  return guardado ? { ...guardado.registro, resumos: guardado.registro.resumos.map(leiComNovoInicio) } : null;
}

/** "2026-07-30" ou "30/07/2026"; só o mês ("2026-07", "07/2026") vira o primeiro ou o último dia. */
export function lerData(valor: string, fimDoMes = false): string | null {
  const v = valor.trim();
  const [, a, m, d] = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/.exec(v) ?? [];
  const [, d2, m2, a2] = /^(?:(\d{1,2})[/.])?(\d{1,2})[/.](\d{4})$/.exec(v) ?? [];
  const ano = Number(a ?? a2);
  const mes = Number(m ?? m2);
  if (!ano || !mes || mes > 12) return null;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const dia = Number(d ?? d2 ?? (fimDoMes ? ultimo : 1));
  if (dia < 1 || dia > ultimo) return null;
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

export const diaDaLei = (lei: { publicada_em?: string; promovido_em: string }) => lei.publicada_em || lei.promovido_em.slice(0, 10);

/** As datas em que a lei mudou alguma coisa: a publicação e, se for depois, cada início de vigência. */
export function diasDaLei(lei: ResumoDeLei): string[] {
  const publicada = diaDaLei(lei);
  if (ENCERRADA.test(lei.vigencia)) return [publicada];
  const porArtigo = artigosComData(lei).map((m) => m.vale_desde);
  return [publicada, ...new Set([...lei.comparacao.map((c) => c.vale_desde), ...porArtigo].filter((d) => d > publicada))];
}

const ENCERRADA = /encerrada|sem vigência|perdeu a (?:eficácia|vigência)/i;

/** "Lei Complementar 227/2026" e "Lei Complementar nº 227, de 2026" são a mesma lei. */
export const chaveDaNorma = (norma: string) => norma.toLowerCase().replace(/nº |\./g, "").replace(/,? de (?=\d{4}$)/, "/");

let datadas: { decisoes: unknown; porNorma: Map<string, MudancaPublicada[]> } | undefined;
function artigosComData(lei: ResumoDeLei): readonly MudancaPublicada[] {
  const decisoes = lerDecisoes();
  if (datadas?.decisoes !== decisoes) datadas = { decisoes, porNorma: Map.groupBy(mudancasComData(), (m) => chaveDaNorma(m.norma)) };
  return datadas.porNorma.get(chaveDaNorma(lei.norma)) ?? [];
}

/** O que começa a valer dentro do período, com o assunto de cada mudança. */
export function inicioDeVigencia(lei: ResumoDeLei, de: string, ate: string, hoje: string): string {
  const publicada = diaDaLei(lei);
  return diasDaLei(lei).filter((d) => d > publicada && d >= de && d <= ate).sort().map((dia) => {
    const temas = lei.comparacao.filter((c) => c.vale_desde === dia).map((c) => c.tema);
    const artigos = artigosComData(lei).filter((m) => m.vale_desde === dia).map((m) => `${m.codigo} art. ${m.artigo}`);
    return `**${dia > hoje ? "Passa" : "Passou"} a valer em ${dataDoSnapshot(dia)}:** ${(temas.length > 0 ? temas : [...new Set(artigos)]).join("; ")}.`;
  }).join("\n");
}

/** Palavras de quem pergunta por novidade, que não dizem o assunto. */
const DA_PERGUNTA = new Set(
  ("lei leis nova novas novo novos novidade novidades mudou mudaram mudanca mudancas muda alterou alteracao alteracoes "
    + "saiu sairam decidiu decidiram julgou julgaram direito area stj stf tribunal tribunais supremo publicada publicadas ultima ultimas ultimo ultimos recente recentes hoje ontem semana mes ano dia "
    + "sao quero saber ver mostre liste tudo algo alguma coisa coisas esta este nesta neste passada passado foi foram houve tem teve quando desde ate atualizada atualizadas atualizacao entrou entraram vigor vigencia valer valendo vale valem passou passaram comecou comecaram medida provisoria complementar emenda "
    + "janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro").split(" "),
);

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** "30 de julho", "dezembro", "março de 2026": sem o ano, é a data mais recente que já passou. */
export function periodoNaPergunta(query: string, hoje: string): { de: string; ate: string } | null {
  const q = normalizeText(query);
  const dias = (n: number) => new Date(Date.parse(`${hoje}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  if (/\bhoje\b/.test(q)) return { de: hoje, ate: hoje };
  if (/\bontem\b/.test(q)) return { de: dias(1), ate: dias(1) };
  if (/\b[nd]?es[st]a semana\b/.test(q)) return { de: dias(6), ate: hoje };
  if (/\b[nd]?es[st]e mes\b/.test(q)) return { de: `${hoje.slice(0, 7)}-01`, ate: hoje };
  const achado = new RegExp(`(?:\\b(\\d{1,2})o? de )?\\b(${MESES.join("|")})\\b(?: (?:de )?(\\d{4}))?`).exec(q);
  if (!achado) return null;
  const mes = String(MESES.indexOf(achado[2]) + 1).padStart(2, "0");
  const doMes = `${achado[1] ? `-${achado[1]}` : ""}`;
  const montar = (ano: number) => ({ de: lerData(`${ano}-${mes}${doMes}`), ate: lerData(`${ano}-${mes}${doMes}`, true) });
  const anoAtual = Number(hoje.slice(0, 4));
  let { de, ate } = montar(Number(achado[3] ?? anoAtual));
  if (!achado[3] && de && de > hoje) ({ de, ate } = montar(anoAtual - 1));
  return de && ate ? { de, ate } : null;
}

export interface PedidoDeLeis { de?: string; ate?: string; query?: string; codigo?: CodigoCodigo | "todos" }

export interface Leitura {
  /** Números de lei citados na pergunta que são de leis do registro. */
  readonly normas: ReadonlySet<ResumoDeLei>;
  readonly codigo: CodigoCodigo | "todos";
  readonly palavras: readonly string[];
}

/** O que a pergunta pede: uma lei nova pelo número, as que mudaram um diploma, ou um assunto. */
export function lerPergunta(registro: RegistroDeLeis, { query = "", codigo = "todos" }: PedidoDeLeis): Leitura {
  // "Lei 15.479" e "MP 1.355" são a própria lei nova; o ano ("de 2026", "/2026") não é número dela.
  const numeros = [...query.replace(/(?:\/|\bde\s+)20\d\d\b/g, " ").matchAll(/\b\d{1,3}\.\d{3}\b|\b\d{2,5}\b/g)]
    .map((n) => n[0].replace(".", ""));
  const normas = new Set(registro.resumos.filter((lei) =>
    numeros.includes(/nº ([\d.]+)/.exec(lei.norma)?.[1].replace(/\./g, "") ?? "")));
  if (normas.size > 0) return { normas, codigo, palavras: [] };
  const nomeado = codigo === "todos" ? diplomaNaPergunta(query) : null;
  return {
    normas,
    codigo: nomeado?.codigo ?? codigo,
    // "Entrou na base" é pergunta por novidade; "base de cálculo" é assunto.
    palavras: tokenize((nomeado?.resto ?? query).replace(/\b[nd]a base\b(?! de)/gi, " ")).filter((p) => !DA_PERGUNTA.has(p) && !/^\d+$/.test(p)),
  };
}

/** "trabalhista" e "trabalho", "processual" e "processo": as sete primeiras letras bastam. */
export function falaDe(palavras: readonly string[], textos: readonly string[]): boolean {
  if (palavras.length === 0) return true;
  const conteudo = normalizeText(textos.join(" "));
  return palavras.every((p) => conteudo.includes(p.length > 7 ? p.slice(0, 7) : p.replace(/(?<=...)s$/, "")));
}

export function leisNovas(registro: RegistroDeLeis, pedido: PedidoDeLeis): ResumoDeLei[] {
  const { de = "", ate = "9999" } = pedido;
  const { normas, codigo, palavras } = lerPergunta(registro, pedido);
  return (normas.size > 0 ? [...normas] : registro.resumos)
    .filter((lei) => diasDaLei(lei).some((dia) => dia >= de && dia <= ate))
    .filter((lei) => codigo === "todos" || Object.keys(lei.artigos).some((a) => codigoDoArquivo(a) === codigo))
    .filter((lei) => falaDe(palavras, [lei.norma, lei.titulo, lei.resumo, lei.atencao, ...lei.areas,
      ...lei.comparacao.flatMap((c) => [c.tema, c.onde, c.era, c.ficou])]))
    .toSorted((a, b) => diaDaLei(b).localeCompare(diaDaLei(a)));
}

/** O que ainda não começou a valer, pela data de cada mudança comparada com o dia da consulta. */
export function aindaNaoVale(lei: ResumoDeLei, hoje: string): string {
  if (ENCERRADA.test(lei.vigencia)) return "";
  const datas = lei.comparacao.map((c) => c.vale_desde);
  const futuras = [...new Set(datas.filter((d) => d > hoje))].sort();
  if (futuras.length === 0) return "";
  const quando = futuras.map(dataDoSnapshot).join(", ");
  // A comparação traz só as mudanças principais. Que a lei inteira espera, quem diz é a vigência.
  const inteira = datas.every((d) => d > hoje) && /^(?:Vale a partir|Passa a valer)/.test(lei.vigencia);
  return inteira ? `**Ainda não vale. Começa em ${quando}.** ` : `**Há mudança que ainda não vale: começa em ${quando}.** `;
}

function artigosMudados(lei: ResumoDeLei): string {
  const linhas = Object.entries(lei.artigos).flatMap(([arquivo, artigos]) => {
    const codigo = codigoDoArquivo(arquivo);
    if (!codigo) return [];
    return `${codigo}: ${artigos.map((n) => {
      const url = buscarArtigo(codigo, n)?.url;
      return url ? `[art. ${n}](${url})` : `art. ${n}`;
    }).join(", ")}`;
  });
  return linhas.length > 0 ? `**Artigos do acervo que ela muda:** ${linhas.join("; ")}\n` : "";
}

export function formatLei(lei: ResumoDeLei, hoje: string, detalhe: boolean, inicio = ""): string {
  const publicada = lei.publicada_em ? `publicada em ${dataDoSnapshot(lei.publicada_em)}` : "data de publicação não informada";
  const partes = [
    `### [${lei.norma}](${lei.url}), ${publicada}\n**${lei.titulo}**\n${inicio ? `\n${inicio}\n` : ""}`,
    `${lei.resumo}\n`,
    ...(lei.adiado ? [`${lei.adiado}\n`] : []),
    `**Vigência:** ${aindaNaoVale(lei, hoje)}${lei.vigencia}${lei.vacatio_legis ? ` Vacatio legis: ${lei.vacatio_legis}.` : ""}\n`,
  ];
  if (!detalhe) return partes.join("\n");
  if (lei.comparacao.length > 0) {
    partes.push(`**Como era e como ficou**\n\n${lei.comparacao.map((c) =>
      `- **${c.tema}** (${c.onde}${c.vale_desde ? `; ${c.vale_desde > hoje ? "só vale a partir de" : "vale desde"} ${dataDoSnapshot(c.vale_desde)}` : ""})\n  - Era: ${c.era}\n  - Ficou: ${c.ficou}`).join("\n")}\n`);
  }
  if (lei.atencao) partes.push(`**Atenção:** ${lei.atencao}\n`);
  const artigos = artigosMudados(lei);
  if (artigos) partes.push(artigos);
  if (lei.noticias.length > 0) {
    partes.push(`**Notícias:** ${lei.noticias.map((n) => `[${n.titulo}](${n.url}) (${n.veiculo})`).join("; ")}\n`);
  }
  return partes.join("\n");
}
