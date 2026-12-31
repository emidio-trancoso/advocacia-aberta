/**
 * As leis novas, por data de publicação: o que saiu, como era, como ficou e desde quando vale.
 *
 * Lê `base-juridica/resumos.json`, que a rotina de hora em hora grava com um resumo por lei que
 * mudou o acervo. O arquivo fica fora de `data/` e é relido quando muda, sem reiniciar o serviço.
 * O resumo é escrito por IA a partir do texto oficial, e a resposta diz isso.
 */

import { readFileSync, statSync } from "node:fs";
import { buscarArtigo, codigoDoArquivo, type CodigoCodigo } from "./legislacao.js";
import { diplomaNaPergunta } from "./pergunta.js";
import { hojeEmBrasilia } from "./publicadas.js";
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
}

export interface RegistroDeLeis {
  readonly resumos: readonly ResumoDeLei[];
  readonly faltam: ReadonlyArray<{ norma: string; promovido_em: string; url: string }>;
}

/** O histórico foi escrito a partir das leis de 2026; antes disso há só uma ou outra. */
const REGISTRO_DESDE = "2026-01-01";
/** Até aqui cada lei sai com o antes e o depois; acima, a lista vem com o resumo de cada uma. */
const COM_DETALHE = 5;
export const LIMITE_PADRAO = 20;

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
  return guardado?.registro ?? null;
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

const dia = (lei: { publicada_em?: string; promovido_em: string }) => lei.publicada_em || lei.promovido_em.slice(0, 10);

/** Palavras de quem pergunta por novidade, que não dizem o assunto. */
const DA_PERGUNTA = new Set(
  ("lei leis nova novas novo novos novidade novidades mudou mudaram mudanca mudancas muda alterou alteracao alteracoes "
    + "saiu sairam publicada publicadas ultima ultimas ultimo ultimos recente recentes hoje ontem semana mes ano dia "
    + "sao quero saber ver mostre liste tudo algo alguma coisa coisas esta este nesta neste passada passado foi foram houve tem teve quando desde ate atualizada atualizadas atualizacao medida provisoria complementar emenda "
    + "janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro").split(" "),
);

const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** "30 de julho", "dezembro", "março de 2026": sem o ano, é a data mais recente que já passou. */
export function periodoNaPergunta(query: string, hoje: string): { de: string; ate: string } | null {
  const achado = new RegExp(`(?:\\b(\\d{1,2})o? de )?\\b(${MESES.join("|")})\\b(?: (?:de )?(\\d{4}))?`).exec(normalizeText(query));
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

export function leisNovas(registro: RegistroDeLeis, pedido: PedidoDeLeis): ResumoDeLei[] {
  const { de = "", ate = "9999", query = "" } = pedido;
  let codigo = pedido.codigo ?? "todos";
  let texto = query;
  // "Lei 15.479" e "MP 1.355" são a própria lei nova; o ano ("de 2026", "/2026") não é número dela.
  const numeros = [...query.replace(/(?:\/|\bde\s+)20\d\d\b/g, " ").matchAll(/\b\d{1,3}\.\d{3}\b|\b\d{2,5}\b/g)]
    .map((n) => n[0].replace(".", ""));
  const daNorma = registro.resumos.filter((lei) =>
    numeros.includes(/nº ([\d.]+)/.exec(lei.norma)?.[1].replace(/\./g, "") ?? ""));
  if (codigo === "todos" && daNorma.length === 0) {
    const nomeado = diplomaNaPergunta(query);
    if (nomeado) ({ codigo, resto: texto } = nomeado);
  }
  const palavras = daNorma.length > 0 ? [] : tokenize(texto).filter((p) => !DA_PERGUNTA.has(p) && !/^\d+$/.test(p));
  return (daNorma.length > 0 ? daNorma : registro.resumos)
    .filter((lei) => dia(lei) >= de && dia(lei) <= ate)
    .filter((lei) => codigo === "todos" || Object.keys(lei.artigos).some((a) => codigoDoArquivo(a) === codigo))
    // "trabalhista" e "trabalho", "processual" e "processo": as sete primeiras letras bastam.
    .filter((lei) => {
      if (palavras.length === 0) return true;
      const conteudo = normalizeText([lei.norma, lei.titulo, lei.resumo, lei.atencao, ...lei.areas,
        ...lei.comparacao.flatMap((c) => [c.tema, c.onde, c.era, c.ficou])].join(" "));
      return palavras.every((p) => conteudo.includes(p.length > 7 ? p.slice(0, 7) : p.replace(/(?<=...)s$/, "")));
    })
    .toSorted((a, b) => dia(b).localeCompare(dia(a)));
}

/** O que ainda não começou a valer, pela data de cada mudança comparada com o dia da consulta. */
export function aindaNaoVale(lei: ResumoDeLei, hoje: string): string {
  if (/encerrada|sem vigência|perdeu a (?:eficácia|vigência)/i.test(lei.vigencia)) return "";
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

export function formatLei(lei: ResumoDeLei, hoje: string, detalhe: boolean): string {
  const publicada = lei.publicada_em ? `publicada em ${dataDoSnapshot(lei.publicada_em)}` : "data de publicação não informada";
  const partes = [
    `### [${lei.norma}](${lei.url}), ${publicada}\n**${lei.titulo}**\n`,
    `${lei.resumo}\n`,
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

export function responderLeisNovas(
  registro: RegistroDeLeis,
  pedidoFeito: PedidoDeLeis,
  limite = LIMITE_PADRAO,
  hoje = hojeEmBrasilia(),
): string {
  const semDatas = !pedidoFeito.de && !pedidoFeito.ate;
  const pedido = { ...pedidoFeito, ...(semDatas ? periodoNaPergunta(pedidoFeito.query ?? "", hoje) : {}) };
  const { de, ate } = pedido;
  const achadas = leisNovas(registro, pedido);
  const mostradas = achadas.slice(0, limite);
  const periodo = de && ate
    ? de === ate ? `em ${dataDoSnapshot(de)}` : `de ${dataDoSnapshot(de)} a ${dataDoSnapshot(ate)}`
    : de ? `desde ${dataDoSnapshot(de)}` : ate ? `até ${dataDoSnapshot(ate)}` : "";
  const filtro = [pedido.codigo && pedido.codigo !== "todos" ? pedido.codigo : "", pedido.query ? `"${pedido.query}"` : ""]
    .filter(Boolean).join(", ");
  const recorte = `${periodo ? ` ${periodo}` : ""}${filtro ? ` para ${filtro}` : ""}`;
  // A lei que já mudou o acervo e ainda espera resumo aparece pelo nome: ela existe.
  const esperando = registro.faltam.filter((f) =>
    !filtro && f.promovido_em.slice(0, 10) >= (de ?? "") && f.promovido_em.slice(0, 10) <= (ate ?? "9999"));
  const rodape = [
    esperando.length > 0
      ? `**Já no acervo, ainda sem resumo:** ${esperando.map((f) => `[${f.norma}](${f.url})`).join("; ")}.` : "",
    `> Hoje é ${dataDoSnapshot(hoje)}. A data é a da publicação oficial. Resumo, comparação e vigência foram escritos por IA a partir do texto do Planalto; confira na lei, pelo link, antes de citar.`,
    `> O registro começa em ${dataDoSnapshot(REGISTRO_DESDE)} e traz as leis federais que mudaram os diplomas deste acervo. Lei de outro assunto pode ter saído sem aparecer aqui.`,
  ].filter(Boolean).join("\n\n");

  if (achadas.length === 0) {
    const anterior = de ? leisNovas(registro, { ...pedido, de: undefined, ate: de })[0] : undefined;
    const antes = anterior ? `A mais recente antes disso: [${anterior.norma}](${anterior.url}), de ${dataDoSnapshot(dia(anterior))}: ${anterior.titulo}.\n\n` : "";
    return `Nenhuma lei nova registrada${recorte}.\n\n${antes}${rodape}`;
  }
  const detalhe = mostradas.length <= COM_DETALHE;
  const total = `${achadas.length} ${achadas.length === 1 ? "lei publicada" : "leis publicadas"}${recorte}${achadas.length > 1 ? ", da mais nova para a mais antiga" : ""}.`;
  const resto = achadas.length > mostradas.length
    ? ` Aqui estão ${mostradas.length}; para ver as demais, aumente \`limit\` ou use \`ate\` com ${dataDoSnapshot(dia(mostradas.at(-1)!))}.` : "";
  const como = detalhe ? "" : " Para ver como era e como ficou, pergunte pelo número da lei.";
  return `${total}${resto}${como}\n\n${mostradas.map((lei) => formatLei(lei, hoje, detalhe)).join("\n---\n\n")}\n---\n\n${rodape}`;
}
