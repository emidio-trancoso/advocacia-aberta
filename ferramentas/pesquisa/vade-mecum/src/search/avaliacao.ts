import { buscarTesesAmpliado } from "./jt.js";
import {
  buscarLegislacao,
  type CodigoCodigo,
} from "./legislacao.js";
import { buscarSumulasAmpliado, type Tribunal } from "./sumulas.js";
import { buscarTemasAmpliado } from "./temas.js";
import { buscarTemasRGAmpliado } from "./temas_rg_stf.js";
import { buscarInformativosAmpliado } from "./informativo_stf.js";
import { buscarEspelhosAmpliado } from "./espelhos_stj.js";
import type { BuscaAmpliada } from "./lexico.js";

export const GRUPOS_AVALIACAO = [
  "sumulas_stj",
  "sumulas_stf",
  "sumulas_vinculantes",
  "jurisprudencia_teses",
  "temas_repetitivos",
  "temas_rg_stf",
  "informativo_stf",
  "espelhos_stj",
  "legislacao",
] as const;

export type GrupoAvaliacao = (typeof GRUPOS_AVALIACAO)[number];

export interface CasoAvaliacao {
  readonly id: string;
  readonly grupo: GrupoAvaliacao;
  readonly consulta: string;
  readonly filtro: {
    readonly tribunal?: Tribunal;
    readonly codigo?: CodigoCodigo;
  };
  readonly relevantes: readonly string[];
  readonly obrigatorios: readonly string[];
  readonly justificativa: string;
  /**
   * Julgamento graduado, feito às cegas sobre a união dos resultados de
   * várias ordenações (BASE-060): 2 responde direto, 1 complementa, 0 é
   * coincidência de palavra; meio ponto é divergência entre os julgadores.
   * Resultado ausente daqui é **não julgado**: no nDCG conta como zero, e a
   * fração julgada dos resultados sai ao lado da nota, para se ver quanto da
   * medida foi de fato olhado por alguém.
   */
  readonly notas?: Readonly<Record<string, number>>;
  /**
   * Obrigatórios que a busca ainda não traz entre os `top_k` primeiros. Ficam no gabarito, e não fora
   * dele, para a falta continuar à vista: a verificação falha se um
   * obrigatório fora desta lista sumir (regressão) e também se um daqui
   * passar a aparecer (a lista tem de encolher junto com o defeito).
   */
  readonly em_aberto?: readonly string[];
}

export interface CorpusAvaliacao {
  readonly schema_version: 1;
  readonly descricao: string;
  readonly avaliado_em: string;
  readonly top_k: number;
  readonly limiares: {
    readonly precisao_at_k: number;
    readonly recall_julgado_at_k: number;
    readonly cobertura_casos: number;
    readonly cobertura_obrigatorios: number;
    readonly mrr: number;
    /** nDCG@k mínimo dos casos com julgamento graduado. */
    readonly ndcg_graduado?: number;
  };
  readonly limiares_precisao_por_grupo: Record<GrupoAvaliacao, number>;
  readonly casos: readonly CasoAvaliacao[];
}

export interface ResultadoCaso {
  readonly id: string;
  readonly grupo: GrupoAvaliacao;
  readonly retornados: readonly string[];
  readonly acertos: readonly string[];
  /**
   * Janela em que o recall é medido: `max(top_k, nº de relevantes do caso)`.
   * Igual a `top_k` em todo caso cujo conjunto relevante caiba na janela.
   */
  readonly janelaRecall: number;
  /** Acertos dentro de `janelaRecall` — numerador do recall julgado. */
  readonly acertosNaJanela: readonly string[];
  readonly obrigatoriosAusentes: readonly string[];
  readonly precisaoAtK: number;
  readonly recallJulgadoAtK: number;
  readonly reciprocalRank: number;
  /** nDCG@k sobre as notas; ausente em caso sem julgamento graduado. */
  readonly ndcgAtK?: number;
  /** Quantos dos retornados têm nota (0, 1 ou 2). */
  readonly julgadosAtK?: number;
}

export interface MetricasAvaliacao {
  readonly casos: number;
  readonly retornados: number;
  readonly relevantesJulgados: number;
  readonly acertos: number;
  readonly precisaoAtK: number;
  readonly recallJulgadoAtK: number;
  readonly coberturaCasos: number;
  readonly coberturaObrigatorios: number;
  readonly mrr: number;
  /** Média do nDCG@k nos casos graduados; ausente quando não há nenhum. */
  readonly ndcgAtK?: number;
  /** Fração dos retornados que tem nota, nos casos graduados. */
  readonly julgadosAtK?: number;
}

export interface RelatorioAvaliacao {
  readonly metricas: MetricasAvaliacao;
  readonly porGrupo: Readonly<Record<GrupoAvaliacao, MetricasAvaliacao>>;
  readonly resultados: readonly ResultadoCaso[];
}

function validarProporcao(valor: number, caminho: string): void {
  if (!Number.isFinite(valor) || valor < 0 || valor > 1) {
    throw new Error(`${caminho} deve estar entre 0 e 1`);
  }
}

function duplicados(valores: readonly string[]): string[] {
  return valores.filter((valor, indice) => valores.indexOf(valor) !== indice);
}

export function validarCorpus(corpus: CorpusAvaliacao): void {
  if (corpus.schema_version !== 1) {
    throw new Error("schema_version de avaliação não suportada");
  }
  if (!Number.isInteger(corpus.top_k) || corpus.top_k < 1) {
    throw new Error("top_k deve ser um inteiro positivo");
  }
  if (corpus.casos.length === 0) {
    throw new Error("o corpus de avaliação não pode estar vazio");
  }

  for (const [nome, valor] of Object.entries(corpus.limiares)) {
    validarProporcao(valor, `limiares.${nome}`);
  }
  for (const grupo of GRUPOS_AVALIACAO) {
    validarProporcao(
      corpus.limiares_precisao_por_grupo[grupo],
      `limiares_precisao_por_grupo.${grupo}`,
    );
  }

  const ids = corpus.casos.map((caso) => caso.id);
  if (duplicados(ids).length > 0) {
    throw new Error(`IDs de caso duplicados: ${duplicados(ids).join(", ")}`);
  }

  for (const caso of corpus.casos) {
    if (!GRUPOS_AVALIACAO.includes(caso.grupo)) {
      throw new Error(`${caso.id}: grupo desconhecido`);
    }
    if (caso.consulta.trim().length < 3 || caso.justificativa.trim().length < 10) {
      throw new Error(`${caso.id}: consulta ou justificativa insuficiente`);
    }
    if (caso.relevantes.length === 0 || caso.obrigatorios.length === 0) {
      throw new Error(`${caso.id}: informe relevantes e obrigatórios`);
    }
    if (duplicados(caso.relevantes).length > 0) {
      throw new Error(`${caso.id}: há IDs relevantes duplicados`);
    }
    if (duplicados(caso.obrigatorios).length > 0) {
      throw new Error(`${caso.id}: há IDs obrigatórios duplicados`);
    }
    if (caso.notas) {
      const notaInvalida = Object.entries(caso.notas).find(
        ([, nota]) => !(nota >= 0 && nota <= 2),
      );
      if (notaInvalida) {
        throw new Error(`${caso.id}: nota fora de 0 a 2 em ${notaInvalida[0]}`);
      }
      const positivos = Object.entries(caso.notas)
        .filter(([, nota]) => nota >= 1)
        .map(([id]) => id);
      const fora = [
        ...positivos.filter((id) => !caso.relevantes.includes(id)),
        ...caso.relevantes.filter((id) => !positivos.includes(id)),
      ];
      if (fora.length > 0) {
        throw new Error(`${caso.id}: notas e relevantes divergem em ${fora.join(", ")}`);
      }
    }
    const abertoInvalido = (caso.em_aberto ?? []).find(
      (id) => !caso.obrigatorios.includes(id),
    );
    if (abertoInvalido) {
      throw new Error(`${caso.id}: em_aberto ${abertoInvalido} não é obrigatório`);
    }
    const relevantes = new Set(caso.relevantes);
    const obrigatorioInvalido = caso.obrigatorios.find((id) => !relevantes.has(id));
    if (obrigatorioInvalido) {
      throw new Error(`${caso.id}: obrigatório ${obrigatorioInvalido} não é relevante`);
    }

    const tribunalEsperado: Partial<Record<GrupoAvaliacao, Tribunal>> = {
      sumulas_stj: "STJ",
      sumulas_stf: "STF",
      sumulas_vinculantes: "vinculante",
    };
    if (tribunalEsperado[caso.grupo] !== undefined &&
        caso.filtro.tribunal !== tribunalEsperado[caso.grupo]) {
      throw new Error(`${caso.id}: filtro de tribunal incompatível com o grupo`);
    }
    if (caso.grupo === "legislacao" && !caso.filtro.codigo) {
      throw new Error(`${caso.id}: filtro de código é obrigatório para legislação`);
    }
  }
}

// A avaliação mede o que o usuário recebe, incluindo o que veio por
// equivalência declarada (lexico.ts) — do contrário o corpus não enxergaria
// nem o ganho da expansão nem o ruído que ela pode introduzir.
function exibidos<T>(busca: BuscaAmpliada<T>): T[] {
  return [...busca.diretos, ...busca.porEquivalencia];
}

export function executarConsulta(caso: CasoAvaliacao, limite: number): string[] {
  switch (caso.grupo) {
    case "sumulas_stj":
    case "sumulas_stf":
    case "sumulas_vinculantes":
      return exibidos(
        buscarSumulasAmpliado(caso.consulta, caso.filtro.tribunal!, limite),
      ).map(
        ({ tribunal, sumula }) =>
          `${tribunal === "vinculante" ? "SV" : tribunal}:${sumula.numero}`,
      );
    case "jurisprudencia_teses":
      return exibidos(buscarTesesAmpliado(caso.consulta, limite)).map(
        (tese) => tese.id,
      );
    case "temas_repetitivos":
      return exibidos(buscarTemasAmpliado(caso.consulta, limite)).map(
        (tema) => `TEMA:${tema.numero}`,
      );
    case "temas_rg_stf":
      return exibidos(buscarTemasRGAmpliado(caso.consulta, limite)).map(
        (tema) => `RG:${tema.numero}`,
      );
    case "informativo_stf":
      return exibidos(buscarInformativosAmpliado(caso.consulta, limite)).map(
        (item) => item.id,
      );
    case "espelhos_stj":
      return exibidos(buscarEspelhosAmpliado(caso.consulta, limite)).map(
        (item) => `ESP:${item.id}`,
      );
    case "legislacao":
      return buscarLegislacao(
        caso.consulta,
        caso.filtro.codigo!,
        limite,
      ).map(({ codigo, artigo }) => `${codigo}:${artigo.numero}`);
  }
}

export function avaliarCaso(caso: CasoAvaliacao, topK: number): ResultadoCaso {
  // Precisão, MRR e obrigatórios continuam medidos na janela de `topK` — é o que
  // o usuário recebe. O recall é medido numa janela por caso, larga o bastante
  // para o conjunto relevante julgado caber nela: com janela fixa, um caso com
  // mais relevantes do que `topK` tem o recall limitado por aritmética
  // (5 de 8 = 0,625 no melhor resultado possível), e a base crescer desloca um
  // relevante antigo para fora da janela sem que a busca tenha piorado.
  const janelaRecall = Math.max(topK, caso.relevantes.length);
  const retornadosNaJanela = executarConsulta(caso, janelaRecall);
  const retornados = retornadosNaJanela.slice(0, topK);
  const relevantes = new Set(caso.relevantes);
  const acertos = retornados.filter((id) => relevantes.has(id));
  const acertosNaJanela = retornadosNaJanela.filter((id) => relevantes.has(id));
  const primeiraPosicao = retornados.findIndex((id) => relevantes.has(id));

  return {
    id: caso.id,
    grupo: caso.grupo,
    retornados,
    acertos,
    janelaRecall,
    acertosNaJanela,
    obrigatoriosAusentes: caso.obrigatorios.filter((id) => !retornados.includes(id)),
    precisaoAtK: retornados.length === 0 ? 0 : acertos.length / retornados.length,
    recallJulgadoAtK: acertosNaJanela.length / caso.relevantes.length,
    reciprocalRank: primeiraPosicao < 0 ? 0 : 1 / (primeiraPosicao + 1),
    ...graduar(caso, retornados, topK),
  };
}

// O ganho é a própria nota e o desconto é o logaritmo da posição. O ideal é o
// melhor arranjo possível das notas do caso, então consulta com um único
// artigo certo chega a 1 quando ele vem em primeiro — coisa que a precisão,
// com o top_k sempre cheio, não deixa.
function graduar(
  caso: CasoAvaliacao,
  retornados: readonly string[],
  topK: number,
): { ndcgAtK?: number; julgadosAtK?: number } {
  if (!caso.notas) return {};
  const notas = caso.notas;
  const dcg = (valores: readonly number[]) =>
    valores.reduce((total, nota, i) => total + nota / Math.log2(i + 2), 0);
  const ideal = dcg(
    Object.values(notas)
      .sort((a, b) => b - a)
      .slice(0, topK),
  );
  return {
    ndcgAtK: ideal === 0 ? 0 : dcg(retornados.map((id) => notas[id] ?? 0)) / ideal,
    julgadosAtK: retornados.filter((id) => id in notas).length,
  };
}

function agregarMetricas(
  casos: readonly CasoAvaliacao[],
  resultados: readonly ResultadoCaso[],
): MetricasAvaliacao {
  const retornados = resultados.reduce(
    (total, resultado) => total + resultado.retornados.length,
    0,
  );
  const acertos = resultados.reduce(
    (total, resultado) => total + resultado.acertos.length,
    0,
  );
  const acertosNaJanela = resultados.reduce(
    (total, resultado) => total + resultado.acertosNaJanela.length,
    0,
  );
  const relevantesJulgados = casos.reduce(
    (total, caso) => total + caso.relevantes.length,
    0,
  );
  const coberturaCasos = resultados.filter(
    (resultado) => resultado.acertos.length > 0,
  ).length;
  const coberturaObrigatorios = resultados.filter(
    (resultado) => resultado.obrigatoriosAusentes.length === 0,
  ).length;

  const graduados = resultados.filter((r) => r.ndcgAtK !== undefined);
  const retornadosGraduados = graduados.reduce((t, r) => t + r.retornados.length, 0);

  return {
    ...(graduados.length > 0
      ? {
          ndcgAtK:
            graduados.reduce((t, r) => t + (r.ndcgAtK ?? 0), 0) / graduados.length,
          julgadosAtK:
            retornadosGraduados === 0
              ? 1
              : graduados.reduce((t, r) => t + (r.julgadosAtK ?? 0), 0) /
                retornadosGraduados,
        }
      : {}),
    casos: casos.length,
    retornados,
    relevantesJulgados,
    acertos,
    precisaoAtK: retornados === 0 ? 0 : acertos / retornados,
    recallJulgadoAtK:
      relevantesJulgados === 0 ? 0 : acertosNaJanela / relevantesJulgados,
    coberturaCasos: coberturaCasos / casos.length,
    coberturaObrigatorios: coberturaObrigatorios / casos.length,
    mrr:
      resultados.reduce(
        (total, resultado) => total + resultado.reciprocalRank,
        0,
      ) / casos.length,
  };
}

export function avaliarCorpus(corpus: CorpusAvaliacao): RelatorioAvaliacao {
  validarCorpus(corpus);
  const resultados = corpus.casos.map((caso) =>
    avaliarCaso(caso, corpus.top_k),
  );

  const porGrupo = Object.fromEntries(
    GRUPOS_AVALIACAO.map((grupo) => {
      const casos = corpus.casos.filter((caso) => caso.grupo === grupo);
      if (casos.length === 0) {
        throw new Error(`o corpus não possui casos para ${grupo}`);
      }
      const ids = new Set(casos.map((caso) => caso.id));
      const resultadosGrupo = resultados.filter((resultado) => ids.has(resultado.id));
      return [grupo, agregarMetricas(casos, resultadosGrupo)];
    }),
  ) as Record<GrupoAvaliacao, MetricasAvaliacao>;

  return {
    metricas: agregarMetricas(corpus.casos, resultados),
    porGrupo,
    resultados,
  };
}

export function verificarLimiares(
  corpus: CorpusAvaliacao,
  relatorio: RelatorioAvaliacao,
): string[] {
  const falhas: string[] = [];
  const comparar = (nome: string, atual: number, minimo: number): void => {
    if (atual + Number.EPSILON < minimo) {
      falhas.push(`${nome}: ${atual.toFixed(4)} < ${minimo.toFixed(4)}`);
    }
  };

  comparar("precisão@k", relatorio.metricas.precisaoAtK, corpus.limiares.precisao_at_k);
  comparar(
    "recall julgado@k",
    relatorio.metricas.recallJulgadoAtK,
    corpus.limiares.recall_julgado_at_k,
  );
  comparar(
    "cobertura de casos",
    relatorio.metricas.coberturaCasos,
    corpus.limiares.cobertura_casos,
  );
  comparar(
    "cobertura de obrigatórios",
    relatorio.metricas.coberturaObrigatorios,
    corpus.limiares.cobertura_obrigatorios,
  );
  comparar("MRR", relatorio.metricas.mrr, corpus.limiares.mrr);
  if (corpus.limiares.ndcg_graduado !== undefined) {
    comparar(
      "nDCG@k graduado",
      relatorio.metricas.ndcgAtK ?? 0,
      corpus.limiares.ndcg_graduado,
    );
  }

  for (const grupo of GRUPOS_AVALIACAO) {
    comparar(
      `precisão@k de ${grupo}`,
      relatorio.porGrupo[grupo].precisaoAtK,
      corpus.limiares_precisao_por_grupo[grupo],
    );
  }

  const emAberto = new Map(
    corpus.casos.map((caso) => [caso.id, new Set(caso.em_aberto ?? [])]),
  );
  for (const resultado of relatorio.resultados) {
    const conhecidos = emAberto.get(resultado.id) ?? new Set<string>();
    const novos = resultado.obrigatoriosAusentes.filter((id) => !conhecidos.has(id));
    if (novos.length > 0) {
      falhas.push(`${resultado.id}: obrigatórios ausentes ${novos.join(", ")}`);
    }
    const resolvidos = [...conhecidos].filter((id) => resultado.retornados.includes(id));
    if (resolvidos.length > 0) {
      falhas.push(
        `${resultado.id}: ${resolvidos.join(", ")} já aparece; tire de em_aberto`,
      );
    }
  }

  return falhas;
}
