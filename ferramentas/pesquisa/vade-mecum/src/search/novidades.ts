/**
 * O que mudou em lei, no STJ e no STF, por data e por área do Direito.
 *
 * A área de cada registro vem de `base-juridica/areas.json`, que a rotina de hora em hora grava
 * (classificar_areas.py). O texto vem da própria base: o resumo da lei, o tema e o informativo.
 */

import { readFileSync, statSync } from "node:fs";
import { formatarDecisao, lerDecisoes } from "./adiamentos.js";
import {
  chaveDaNorma, diaDaLei, diasDaLei, falaDe, formatLei, inicioDeVigencia, leisNovas, lerPergunta, periodoNaPergunta,
  type PedidoDeLeis, type RegistroDeLeis, type ResumoDeLei,
} from "./novas_leis.js";
import { informativoPorId, SNAPSHOT_INFORMATIVO_STF } from "./informativo_stf.js";
import { conferidoEm } from "./conferencia.js";
import { diaEmBrasilia, hojeEmBrasilia, mudancasComData } from "./publicadas.js";
import { descreverEfeitoTema, descreverEfeitoTemaRG } from "./taxonomia.js";
import { buscarTemas, ehTemaDeRelevancia, SNAPSHOT_TEMAS_STJ } from "./temas.js";
import { buscarTemasRG, SNAPSHOT_TEMAS_RG_STF } from "./temas_rg_stf.js";
import { dataDoSnapshot, normalizeText } from "./utils.js";

export const FONTES = ["lei", "stj", "stf"] as const;
export type Fonte = (typeof FONTES)[number];

/** A mesma lista de areas.json, na ordem de lá; um teste confere as duas. */
export const AREAS = [
  "Administrativo", "Ambiental", "Civil", "Constitucional", "Consumidor", "Eleitoral", "Empresarial",
  "Família e infância", "Penal", "Previdenciário", "Processo civil", "Saúde", "Trabalho", "Tributário",
] as const;
export type Area = (typeof AREAS)[number];

interface Classificado { readonly fonte: Fonte; readonly data: string; readonly areas: Partial<Record<Area, string>> }
export interface RegistroDeAreas { readonly desde: string; readonly registros: Readonly<Record<string, Classificado>> }

/** Até aqui cada lei sai com o antes e o depois; acima, a lista vem com o resumo de cada uma. */
const COM_DETALHE = 5;
export const LIMITE_PADRAO = 20;

const ARQUIVO = new URL("../../../../../base-juridica/areas.json", import.meta.url).pathname;
let guardado: { quando: number; registro: RegistroDeAreas } | undefined;

/** `null` quando a instalação não traz o arquivo, como na imagem de container. */
export function lerAreas(arquivo = ARQUIVO): RegistroDeAreas | null {
  try {
    const quando = statSync(arquivo).mtimeMs;
    if (guardado?.quando !== quando) guardado = { quando, registro: JSON.parse(readFileSync(arquivo, "utf8")) };
  } catch {
    // Arquivo no meio da troca: segue valendo o último lido.
  }
  return guardado?.registro ?? null;
}

/** "Direito do Trabalho", "trabalhista" e "processual penal" chegam à área da lista. */
export function lerArea(valor: string): Area | null {
  const v = normalizeText(valor).replace(/\b(?:direito|d[aeo]s?)\b/g, " ").replace(/\s+/g, " ").trim();
  if (!v) return null;
  const exata = AREAS.find((a) => normalizeText(a) === v);
  if (exata) return exata;
  // Processual do trabalho e processual penal são da matéria, e não do processo civil.
  const raizes: Array<[RegExp, Area]> = [
    [/trabalh/, "Trabalho"], [/pena(?:l|is)|crimina/, "Penal"], [/process/, "Processo civil"], [/tribut/, "Tributário"],
    [/previden/, "Previdenciário"], [/administrat/, "Administrativo"], [/constituc/, "Constitucional"], [/ambient|agrari/, "Ambiental"],
    [/consumi/, "Consumidor"], [/eleitor/, "Eleitoral"], [/empresa|comercia|bancari|falencia/, "Empresarial"],
    [/famil|infanc|crianca/, "Família e infância"], [/saude/, "Saúde"], [/^civil|imobiliari/, "Civil"],
  ];
  return raizes.find(([raiz]) => raiz.test(v))?.[1] ?? null;
}

/** O id que areas.json dá à lei: "Lei nº 15.619, de 2026" é `lei-15619-de-2026`. */
export function idDaLei(norma: string): string {
  return norma.toLowerCase().replace("nº ", "").replaceAll(".", "").replace(/[^\p{L}\p{N}_]+/gu, "-").replace(/^-|-$/g, "");
}

export interface Pedido extends PedidoDeLeis { area?: Area; fonte?: Fonte }

interface Novidade {
  readonly id: string;
  readonly data: string;
  readonly fonte: Fonte;
  readonly areas: readonly Area[];
  readonly nome: string;
  readonly url: string;
  readonly lei?: ResumoDeLei;
  readonly texto?: string;
}

const linha = (texto: string | undefined) => (texto ?? "").replace(/\s+/g, " ").trim();
const cortar = (texto: string, ate: number) => texto.length > ate ? `${texto.slice(0, ate).replace(/\s+\S*$/, "")}…` : texto;

/** O tema ou o julgado, com o que a fonte publicou; `null` se a base carregada ainda não o tem. */
function doTribunal(id: string, { data, fonte }: Classificado): { nome: string; url: string; texto: string; procurar: string[] } | null {
  const [, numero] = /^st[jf]-tema-(\d+)$/.exec(id) ?? [];
  const quando = dataDoSnapshot(data);
  if (numero && fonte === "stj") {
    const tema = buscarTemas(numero)[0];
    if (!tema) return null;
    // "*Aguardando a publicação do acórdão" ocupa o campo da tese e não é tese.
    const tese = linha(tema.teseFirmada).replace(/^\*.*/, "");
    const relevancia = ehTemaDeRelevancia(tema);
    return {
      nome: `Tema ${numero} do STJ${relevancia ? " (relevância)" : " (repetitivo)"}, ${tema.dataJulgamento ? "julgado" : "afetado"} em ${quando}`,
      url: tema.links.paginaTema ?? "",
      procurar: [tema.questao, tese, ...tema.assuntos],
      texto: [
        tema.questao && `**Questão:** ${tese ? cortar(linha(tema.questao), 400) : linha(tema.questao)}`,
        tese ? `**Tese firmada:** ${tese}` : "**Tese:** ainda não publicada.",
        `**Situação:** ${tema.situacao}. ${descreverEfeitoTema(tema.situacao, tese, relevancia)}`,
      ].filter(Boolean).join("\n"),
    };
  }
  if (numero) {
    const tema = buscarTemasRG(numero)[0];
    if (!tema) return null;
    return {
      nome: `Tema ${numero} do STF (repercussão geral), tese fixada em ${quando}`,
      url: tema.links.paginaTema ?? "",
      procurar: [tema.titulo, tema.tese],
      texto: `**Questão:** ${cortar(linha(tema.titulo), 400)}\n**Tese firmada:** ${linha(tema.tese)}\n`
        + `**Situação:** ${tema.situacao}. ${descreverEfeitoTemaRG(tema.situacao, tema.tese)}`,
    };
  }
  const julgado = informativoPorId(id.toUpperCase().replaceAll("-", "_"));
  if (!julgado) return null;
  const tese = linha(julgado.teseJulgado);
  return {
    nome: `${julgado.classeProcesso} ${julgado.numeroProcesso}, julgado em ${quando} pelo STF (Informativo ${julgado.edicao})`,
    url: julgado.links.edicao ?? "",
    procurar: [julgado.titulo, tese, julgado.resumo, julgado.materia],
    texto: `**${linha(julgado.titulo)}**\n${tese ? `**Tese do julgado:** ${tese}` : linha(julgado.resumo)}\n`
      + `**Situação:** ${julgado.situacao}. Resumo do Informativo, que não vincula por si só; confira o inteiro teor.`,
  };
}

/** Sem data final, conta o que já aconteceu: vigência futura não é a novidade mais recente. */
const fimDoPeriodo = ({ ate }: Pedido, hoje: string) => ate ?? hoje;

export function novidades(leis: RegistroDeLeis, classificados: RegistroDeAreas, pedido: Pedido, hoje = hojeEmBrasilia()): Novidade[] {
  const { de = "", ate = "9999", area, fonte } = pedido;
  const fim = fimDoPeriodo(pedido, hoje);
  const areasDe = (id: string) => AREAS.filter((a) => classificados.registros[id]?.areas[a]);
  const daArea = (n: Novidade) => !area || n.areas.includes(area);
  const saida: Novidade[] = [];
  if (!fonte || fonte === "lei") {
    for (const lei of leisNovas(leis, pedido)) {
      const id = idDaLei(lei.norma);
      const publicada = diaDaLei(lei);
      // A data da novidade é a última coisa que aconteceu com a lei no período: sair ou começar a valer.
      const data = diasDaLei(lei).filter((d) => d >= de && (d <= fim || (d === publicada && d <= ate))).sort().at(-1);
      if (!data) continue;
      saida.push({ id, data, fonte: "lei", areas: areasDe(id), nome: lei.norma, url: lei.url, lei });
    }
  }
  // Quem nomeia a lei nova ou o diploma mudado pergunta por lei; tribunal não entra na resposta.
  const pergunta = lerPergunta(leis, pedido);
  if (fonte !== "lei" && pergunta.normas.size === 0 && pergunta.codigo === "todos") {
    for (const [id, c] of Object.entries(classificados.registros)) {
      if (c.fonte === "lei" || (fonte && c.fonte !== fonte) || c.data < de || c.data > ate || (area && !c.areas[area])) continue;
      const achado = doTribunal(id, c);
      if (achado && falaDe(pergunta.palavras, achado.procurar)) saida.push({ id, data: c.data, fonte: c.fonte, areas: areasDe(id), ...achado });
    }
  }
  return saida.filter(daArea).toSorted((a, b) => b.data.localeCompare(a.data) || (b.lei?.promovido_em ?? "").localeCompare(a.lei?.promovido_em ?? ""));
}

interface Lote {
  readonly promovido_em: string;
  readonly conjunto: string;
  readonly nome: string;
  readonly itens: ReadonlyArray<{ tipo: string; rotulo: string }>;
}
const LOTES = new URL("../../../../../base-juridica/novidades.json", import.meta.url).pathname;
let lotesGuardados: { quando: number; lotes: readonly Lote[] } | undefined;

/** O histórico do que entrou na base; vazio quando a instalação não o traz. */
function lerLotes(): readonly Lote[] {
  try {
    const quando = statSync(LOTES).mtimeMs;
    if (lotesGuardados?.quando !== quando) lotesGuardados = { quando, lotes: JSON.parse(readFileSync(LOTES, "utf8")).lotes };
  } catch {
    // Arquivo no meio da troca: segue valendo o último lido.
  }
  return lotesGuardados?.lotes ?? [];
}

const MAXIMO_POR_LISTA = 15;
const listar = (itens: readonly string[]) =>
  itens.slice(0, MAXIMO_POR_LISTA).join("; ") + (itens.length > MAXIMO_POR_LISTA ? `; e mais ${itens.length - MAXIMO_POR_LISTA}` : "");

/** O que entrou na base no período, pelo dia da inclusão: as leis e, sem outro filtro, os tribunais. */
function entrouNaBase(leis: RegistroDeLeis, classificados: RegistroDeAreas, pedido: Pedido, soLei: boolean, hoje: string): string {
  const { de = "", ate = hoje, area, fonte } = pedido;
  const dentro = (instante: string) => { const dia = diaEmBrasilia(instante); return dia >= de && dia <= ate; };
  const linhas: string[] = [];
  if (!fonte || fonte === "lei") {
    const novas = leisNovas(leis, { ...pedido, de: undefined, ate: undefined })
      .filter((l) => dentro(l.promovido_em) && (!area || classificados.registros[idDaLei(l.norma)]?.areas[area]))
      .map((l) => `[${l.norma}](${l.url})`);
    if (novas.length > 0) linhas.push(`- Leis: ${listar(novas)}`);
  }
  if (!soLei && !area && !lerPergunta(leis, pedido).palavras.length) {
    for (const lote of lerLotes()) {
      const de_ = /^legislacao/.test(lote.conjunto) ? "lei" : /stf|vinculante/.test(lote.conjunto) ? "stf" : "stj";
      if (de_ === "lei" || (fonte && fonte !== de_) || !dentro(lote.promovido_em)) continue;
      const incluidos = lote.itens.filter((i) => i.tipo === "incluido").map((i) => i.rotulo);
      if (incluidos.length > 0) linhas.push(`- ${lote.nome}: ${listar(incluidos)}`);
    }
  }
  return linhas.length > 0 ? `**Entrou na base neste período:**\n${linhas.join("\n")}` : "";
}

/** Artigo que começa a valer no período por lei anterior ao registro, como a LC 214/2025. */
function outrasVigencias(leis: RegistroDeLeis, pedido: Pedido, hoje: string): string {
  const { de = "", ate = hoje, codigo = "todos" } = pedido;
  const comResumo = new Set(leis.resumos.map((l) => chaveDaNorma(l.norma)));
  const achadas = mudancasComData().filter((m) => m.vale_desde >= de && m.vale_desde <= ate
    && (codigo === "todos" || m.codigo === codigo) && !comResumo.has(chaveDaNorma(m.norma)));
  const linhas = [...Map.groupBy(achadas, (m) => `${m.norma}|${m.vale_desde}`).values()].map((ms) =>
    `- [${ms[0].norma}](${ms[0].url}), em ${dataDoSnapshot(ms[0].vale_desde)}: ${listar([...new Set(ms.map((m) => `${m.codigo} art. ${m.artigo}`))])}`);
  return linhas.length > 0 ? `**Com início marcado para este período, por lei mais antiga:**\n${linhas.join("\n")}` : "";
}

/** A decisão que mudou a data de uma lei vem antes da lista: sem ela, a data da lei engana. */
function decisoesDeVigencia(pedido: Pedido, palavras: readonly string[], hoje: string): string {
  const { de, ate = hoje, area, fonte, codigo = "todos" } = pedido;
  return lerDecisoes().filter((d) => hoje >= d.decidida_em
    && fonte !== "stj" && (!area || area === d.area) && (codigo === "todos" || codigo === d.diploma)
    && falaDe(palavras, [d.processo, d.titulo, d.resumo, d.assuntos])
    // Quem pergunta pelo assunto sem dizer a data recebe a decisão em qualquer dia.
    && ((palavras.length > 0 && !de && !pedido.ate) || ((de ?? hoje) <= d.novo_inicio && ate >= d.decidida_em)))
    .map(formatarDecisao).join("\n\n");
}

function formatar(n: Novidade, hoje: string, detalhe: boolean, inicio: string): string {
  const areas = n.areas.length > 0 ? n.areas.join(", ") : "sem área definida";
  if (n.lei) return `${formatLei(n.lei, hoje, detalhe, inicio).trimEnd()}\n\n**Área:** ${areas}\n`;
  return `### [${n.nome}](${n.url})\n${n.texto}\n**Área:** ${areas}\n`;
}

const NA_FONTE: Record<Fonte, string> = { lei: "na lei federal", stj: "no STJ", stf: "no STF" };

export function responderNovidades(
  leis: RegistroDeLeis,
  classificados: RegistroDeAreas,
  pedidoFeito: Pedido,
  limite = LIMITE_PADRAO,
  hoje = hojeEmBrasilia(),
): string {
  const semDatas = !pedidoFeito.de && !pedidoFeito.ate;
  const pedido = { ...pedidoFeito, ...(semDatas ? periodoNaPergunta(pedidoFeito.query ?? "", hoje) : {}) };
  const { de, ate, area, fonte } = pedido;
  const pergunta = lerPergunta(leis, pedido);
  const soLei = fonte === "lei" || pergunta.normas.size > 0 || pergunta.codigo !== "todos";
  const achadas = novidades(leis, classificados, pedido, hoje);
  const mostradas = achadas.slice(0, limite);
  const periodo = de && ate
    ? de === ate ? `em ${dataDoSnapshot(de)}` : `de ${dataDoSnapshot(de)} a ${dataDoSnapshot(ate)}`
    : de ? `desde ${dataDoSnapshot(de)}` : ate ? `até ${dataDoSnapshot(ate)}` : "";
  const filtro = [area, pedido.codigo && pedido.codigo !== "todos" ? pedido.codigo : "", pedido.query ? `"${pedido.query}"` : ""]
    .filter(Boolean).join(", ");
  const onde = soLei ? NA_FONTE.lei : fonte ? NA_FONTE[fonte] : "na lei federal, no STJ e no STF";
  const recorte = `${filtro ? ` para ${filtro}` : ""} ${onde}${periodo ? `, ${periodo}` : ""}`;
  const dentro = (data: string) => data >= (de ?? "") && data <= (ate ?? "9999");

  // A lei que já mudou o acervo e ainda espera resumo aparece pelo nome: ela existe.
  const esperando = leis.faltam.filter((f) => !filtro && (!fonte || fonte === "lei") && dentro(f.promovido_em.slice(0, 10)));
  const semArea = area
    ? Object.values(classificados.registros).filter((c) =>
      dentro(c.data) && Object.keys(c.areas).length === 0 && (soLei ? c.fonte === "lei" : !fonte || c.fonte === fonte)).length
    : 0;
  const quando = (chave: string, snapshot: string) => {
    const conferido = conferidoEm(chave);
    return conferido ? `conferido no tribunal em ${conferido}` : `base de ${snapshot}`;
  };
  const cobertura = [
    soLei || !fonte ? "leis federais que mudaram os diplomas deste acervo" : "",
    !soLei && fonte !== "stf" ? `temas repetitivos e de relevância do STJ (${quando("temas_repetitivos_stj", SNAPSHOT_TEMAS_STJ)})` : "",
    !soLei && fonte !== "stj" ? `Informativo e teses de repercussão geral do STF (${[...new Set([quando("informativo_stf", SNAPSHOT_INFORMATIVO_STF), quando("temas_rg_stf", SNAPSHOT_TEMAS_RG_STF)])].join("; ")})` : "",
  ].filter(Boolean).join("; ");
  const rodape = [
    esperando.length > 0
      ? `**Já no acervo, ainda sem resumo:** ${esperando.map((f) => `[${f.norma}](${f.url})`).join("; ")}.` : "",
    `> Hoje é ${dataDoSnapshot(hoje)}. O registro começa em ${dataDoSnapshot(classificados.desde)} e cobre: ${cobertura}. O que está fora disso pode ter mudado sem aparecer aqui.`,
    mostradas.some((n) => n.lei)
      ? "> Resumo, comparação e vigência das leis foram escritos por IA a partir do texto do Planalto; confira na lei, pelo link, antes de citar." : "",
    area ? `> A área é classificação deste projeto, salvo o ramo que o Informativo do STF publica.${semArea > 0
      ? ` ${semArea === 1 ? "Um registro do período está sem área e ficou" : `${semArea} registros do período estão sem área e ficaram`} fora deste filtro.` : ""}` : "",
  ].filter(Boolean).join("\n\n");

  const comPeriodo = Boolean(de || ate);
  const decisoes = pergunta.normas.size === 0
    ? decisoesDeVigencia({ ...pedido, codigo: pergunta.codigo }, pergunta.palavras, hoje) : "";
  const semAssunto = !area && !pergunta.palavras.length && pergunta.normas.size === 0;
  const extras = comPeriodo ? [
    (!fonte || fonte === "lei") && semAssunto ? outrasVigencias(leis, pedido, hoje) : "",
    entrouNaBase(leis, classificados, pedido, soLei, hoje),
  ].filter(Boolean).join("\n\n") : "";
  const fecho = [extras, rodape].filter(Boolean).join("\n\n");

  if (achadas.length === 0) {
    const anterior = de ? novidades(leis, classificados, { ...pedido, de: undefined, ate: de }, hoje).find((n) => n.data < de) : undefined;
    const antes = anterior ? `A mais recente antes disso: [${anterior.nome}](${anterior.url})${anterior.lei ? `, de ${dataDoSnapshot(anterior.data)}: ${anterior.lei.titulo}` : ""}.\n\n` : "";
    return `${decisoes ? `${decisoes}\n\n---\n\n` : ""}Nenhuma ${decisoes ? "outra " : ""}${extras ? "lei ou decisão com data" : "novidade registrada"}${recorte}.\n\n${antes}${fecho}`;
  }
  const quantasLeis = mostradas.filter((n) => n.lei).length;
  const detalhe = quantasLeis <= COM_DETALHE && mostradas.length <= COM_DETALHE * 2;
  const total = `${achadas.length} ${achadas.length === 1 ? "novidade" : "novidades"}${recorte}${achadas.length > 1 ? ", da mais nova para a mais antiga" : ""}.`;
  const noPeriodo = (dia: string) => dia >= (de ?? "") && dia <= fimDoPeriodo(pedido, hoje);
  const dasLeis = achadas.flatMap((n) => n.lei ? [n.lei] : []);
  const publicadas = dasLeis.filter((l) => noPeriodo(diaDaLei(l))).length;
  const valendo = dasLeis.filter((l) => diasDaLei(l).slice(1).some(noPeriodo)).length;
  const separadas = comPeriodo && dasLeis.length > 0
    ? ` Leis publicadas no período: ${publicadas}. Leis com mudança que começa a valer no período: ${valendo}.` : "";
  const resto = achadas.length > mostradas.length
    ? ` Aqui estão ${mostradas.length}; para ver as demais, aumente \`limit\` ou use \`ate\` com ${dataDoSnapshot(mostradas.at(-1)!.data)}.` : "";
  const como = detalhe || quantasLeis === 0 ? "" : " Para ver como era e como ficou uma lei, pergunte pelo número dela.";
  return `${total}${separadas}${resto}${como}\n\n${decisoes ? `${decisoes}\n\n---\n\n` : ""}${mostradas.map((n) => formatar(n, hoje, detalhe, n.lei ? inicioDeVigencia(n.lei, comPeriodo ? de ?? "" : n.data, fimDoPeriodo(pedido, hoje), hoje) : "")).join("\n---\n\n")}\n---\n\n${fecho}`;
}
