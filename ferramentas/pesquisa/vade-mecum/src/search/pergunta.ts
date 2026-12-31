/**
 * Lê a pergunta antes da busca de legislação: que artigos ela cita e de qual diploma.
 *
 * Sem isto, "CPC art. 913" sem o parâmetro `codigo` virava busca por palavras e trazia artigos
 * de outras leis, e "art. 1.003", com o ponto de milhar, era lido como art. 1º.
 */
import {
  buscarLegislacao,
  listarLegislacaoDisponivel,
  type Artigo,
  type CodigoCodigo,
} from "./legislacao.js";

const NUMERO = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+)(?:\s?[º°]|o(?![\w]))?(?:-?[A-Za-z]{1,2}(?:-[A-Za-z])?)?(?![\w])`;
const UM = new RegExp(String.raw`\bart(?:igo)?\b\.?\s*(${NUMERO})`, "gi");
const VARIOS = new RegExp(String.raw`\b(?:arts|artigos)\b\.?\s*(${NUMERO}(?:\s*(?:,\s*e\b|,|\be\b|\bou\b)\s*${NUMERO})*)`, "gi");
const SOZINHO = new RegExp(String.raw`^${NUMERO}$`);

/** "1.003" → "1003"; "22A" e "6ºA" → "22-A" e "6-A"; "5o" → "5". */
const limpo = (numero: string) =>
  numero.replace(/[.\sº°]/g, "").replace(/^(\d+)o$/i, "$1").toUpperCase().replace(/^(\d+)(?=[A-Z])/, "$1-");

/** Os artigos citados com rótulo, na ordem: "art. 1.003", "arts. 186 e 927". */
export function artigosCitados(pergunta: string): string[] {
  const achados = [...pergunta.matchAll(VARIOS), ...pergunta.matchAll(UM)]
    .sort((a, b) => a.index - b.index)
    .flatMap((m) => m[1].match(new RegExp(NUMERO, "g")) ?? []);
  return [...new Set(achados.map(limpo))];
}

// ── O diploma nomeado na pergunta ──────────────────────────────────────────

/** Como se escreve no foro o que o rótulo da base escreve de outro jeito. */
const APELIDOS: Partial<Record<CodigoCodigo, string[]>> = {
  CF: ["constituicao federal", "constituicao da republica", "constituicao(?! (?:estadual|d[aeo]))", "crfb"],
  CPC: ["ncpc", "novo cpc", "novo codigo de processo civil"],
  CDC: ["codigo do consumidor"],
  EI: ["estatuto do idoso"],
  EOAB: ["estatuto da oab", "estatuto da advocacia"],
  LGPD: ["lei geral de protecao de dados"],
  LLC: ["(?:nova )?lei de licitacoes"],
  LREF: ["lei de falencias?", "lei de recuperacao judicial"],
  LSA: ["lei das sociedades anonimas", "lei das sociedades por acoes"],
  LIA: ["lei de improbidade"],
  LEP: ["lei de execucoes penais"],
  LD: ["lei antidrogas"],
  LC123: ["lei do simples(?: nacional)?"],
  L8245: ["lei de locacoes", "lei de locacao"],
  MCI: ["marco civil"],
};

/** Sigla de duas letras se confunde com palavra ("et", "ce"); só estas valem em minúscula. */
const EM_MINUSCULA: readonly CodigoCodigo[] = ["CC", "CP", "CF"];

const ESPECIES: Record<string, string> = {
  lei: "lei", l: "lei", "lei complementar": "lc", lc: "lc",
  "decreto lei": "dl", dl: "dl", decreto: "d", d: "d",
};
const NORMA = /(?<![a-z0-9])(lei complementar|decreto lei|decreto|lei|lc|dl|l|d)(?: federal)?(?: (?:n|no|nr|numero))? ?(\d+)a?(?: a(?=\/))?(?![a-z0-9])/g;
const ANO = /^(?:\/| de )(\d{4})(?!\d)|^\/(\d{2})(?!\d)/;

const simples = (texto: string) =>
  texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/(\d)\.(?=\d{3}(?!\d))/g, "$1").replace(/[^a-z0-9/]+/g, " ").trim();

interface Diploma { codigo: CodigoCodigo; ano: string; norma: string; nomes: RegExp }

let diplomas: Diploma[] | null = null;

function lerDiplomas(): Diploma[] {
  diplomas ??= listarLegislacaoDisponivel().map(({ codigo, rotulo }) => {
    const norma = rotulo.match(/\((Lei Complementar|Decreto-Lei|Decreto|Lei) ([\d.]+)(?:-A)?\/(\d{4})\)$/);
    const nome = norma ? rotulo.slice(0, norma.index) : rotulo;
    const nomes = [...(APELIDOS[codigo] ?? [])];
    if (!/\d/.test(codigo) && (codigo.length > 2 || EM_MINUSCULA.includes(codigo))) nomes.push(codigo.toLowerCase());
    for (const parte of nome.split(/ [–—] |[()]/).map((p) => simples(p).replace(/ de \d{4}$/, "")).filter(Boolean)) {
      if (/^(codigo|estatuto|consolidacao|ato das|marco) /.test(parte)) nomes.push(parte);
      // "Inquilinato", na base, é "lei do inquilinato" na boca de quem pergunta.
      else nomes.push(`lei (?:d[aeo]s? )?${parte.replace(/^lei (?:d[aeo]s? )?/, "")}`);
    }
    return {
      codigo,
      ano: norma?.[3] ?? rotulo.match(/ de (\d{4})$/)?.[1] ?? "",
      norma: norma ? `${ESPECIES[simples(norma[1])]} ${norma[2].replace(/\./g, "")}` : codigo === "CLT" ? "dl 5452" : "",
      nomes: new RegExp(`(?<![a-z0-9])(?:${nomes.sort((a, b) => b.length - a.length).join("|")})(?![a-z0-9])`, "g"),
    };
  });
  return diplomas;
}

/**
 * O diploma da base que a pergunta nomeia, pela sigla, pelo nome ou pelo número. Se ela nomeia
 * mais de um, ou traz o ano de outra lei ("CPC/73"), devolve `null`.
 */
export function diplomaNaPergunta(pergunta: string): { codigo: CodigoCodigo; resto: string } | null {
  const texto = simples(pergunta);
  const mencoes: Array<{ codigo: CodigoCodigo; inicio: number; fim: number }> = [];
  const anotar = (d: Diploma, inicio: number, fim: number) => {
    const ano = texto.slice(fim).match(ANO);
    const dito = ano?.[1] ?? ano?.[2];
    if (dito && d.ano && !d.ano.endsWith(dito)) return;
    mencoes.push({ codigo: d.codigo, inicio, fim: fim + (ano?.[0].length ?? 0) });
  };
  for (const d of lerDiplomas()) {
    for (const m of texto.matchAll(d.nomes)) {
      // "cf. art. 5º" é "confira", não a Constituição.
      if (m[0] === "cf" && /^ arts?(?:igos?)? /.test(texto.slice(m.index + 2)) && !/\bCF\b/.test(pergunta)) continue;
      anotar(d, m.index, m.index + m[0].length);
    }
    if (d.codigo.length === 2 && !EM_MINUSCULA.includes(d.codigo) && new RegExp(`\\b${d.codigo}\\b`).test(pergunta)) {
      const inicio = texto.search(new RegExp(`(?<![a-z0-9])${d.codigo.toLowerCase()}(?![a-z0-9])`));
      if (inicio >= 0) anotar(d, inicio, inicio + 2);
    }
  }
  for (const m of texto.matchAll(NORMA)) {
    const chave = `${ESPECIES[m[1]]} ${m[2]}`;
    for (const d of lerDiplomas()) if (d.norma === chave) anotar(d, m.index, m.index + m[0].length);
  }
  // "código penal" dentro de "código penal militar" não é outra menção.
  const inteiras = mencoes.filter((a) =>
    !mencoes.some((b) => b.inicio <= a.inicio && b.fim >= a.fim && b.fim - b.inicio > a.fim - a.inicio));
  let codigos = [...new Set(inteiras.map((m) => m.codigo))];
  if (codigos.includes("ADCT")) codigos = codigos.filter((c) => c !== "CF");
  if (codigos.length !== 1) return null;
  let resto = texto;
  for (const m of inteiras.sort((a, b) => b.inicio - a.inicio)) resto = `${resto.slice(0, m.inicio)} ${resto.slice(m.fim)}`;
  return { codigo: codigos[0], resto: resto.replace(/\b(?:d[aeo]|n[ao])\b/g, " ").replace(/\s+/g, " ").trim() };
}

/** A busca de legislação como a pergunta foi escrita; `codigo` informado vence o que o texto diz. */
export function consultarLegislacao(
  pergunta: string,
  codigo: CodigoCodigo | "todos",
  limite = 5,
): { codigo: CodigoCodigo | "todos"; resultados: Array<{ codigo: CodigoCodigo; artigo: Artigo }> } {
  const nomeado = codigo === "todos" ? diplomaNaPergunta(pergunta) : null;
  let numeros = artigosCitados(pergunta);
  if (numeros.length === 0) {
    // "CPC 913", ou só "1.003" com o código informado.
    const so = (nomeado?.resto ?? pergunta).trim();
    if ((nomeado || codigo !== "todos") && SOZINHO.test(so)) numeros = [limpo(so)];
  }
  const alvo = nomeado?.codigo ?? codigo;
  if (numeros.length === 0 || alvo === "todos") {
    return { codigo, resultados: buscarLegislacao(pergunta, codigo, limite) };
  }
  return { codigo: alvo, resultados: numeros.flatMap((n) => buscarLegislacao(`art. ${n}`, alvo, 1)) };
}
