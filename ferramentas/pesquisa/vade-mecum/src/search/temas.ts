import { createRequire } from "module";
import {
  descreverEfeitoTema,
  FONTE_OFICIAL,
  NATUREZAS_DOCUMENTAIS,
} from "./taxonomia.js";
import {
  type BuscaAmpliada,
  buscarComEquivalencias,
} from "./lexico.js";
import { dataDoSnapshot, normalizeText } from "./utils.js";

const require = createRequire(import.meta.url);

// ── Types ──────────────────────────────────────────────────────────────────

export interface TemaData {
  readonly numero: number;
  readonly situacao: string;
  readonly ramo: string;
  readonly assuntos: readonly string[];
  readonly questao: string;
  readonly teseFirmada?: string;
  readonly orgaoJulgador?: string;
  readonly processo?: string;
  readonly relator?: string;
  readonly dataAfetacao?: string;
  readonly dataJulgamento?: string;
  readonly links: {
    readonly scon?: string;
    readonly consultaProcessual?: string;
    readonly paginaTema?: string;
  };
  /**
   * A fonte (Temas.csv do STJ) publicou a linha com o tipo do precedente vazio
   * e o registro nunca foi publicado como tipado (BASE-054). Desde out/2026 é o
   * caso dos precedentes de relevância da questão federal, que seguem a
   * numeração dos temas. A saída não pode chamá-lo de repetitivo.
   */
  readonly tipoAusenteNaFonte?: boolean;
}

// ── Data loading ───────────────────────────────────────────────────────────

const raw = require("../../data/flash_temas_stj.json") as {
  _meta: { totalTemas: number; generatedAt: string };
  temas: Record<string, TemaData>;
  keywords: Record<string, readonly number[]>;
  terms: Record<string, readonly number[]>;
};

export const TOTAL_TEMAS_STJ = Object.keys(raw.temas).length;
export const SNAPSHOT_TEMAS_STJ = dataDoSnapshot(raw._meta.generatedAt);

// Os sinônimos que esta família expandia dentro do índice (whatsapp, pix, uber,
// selic, cdi, citação, intimação) passaram ao léxico versionado em
// data/lexico_juridico.json: a expansão continua existindo, mas agora entra
// depois dos resultados diretos e é declarada a quem consulta (lexico.ts).

function tokenize(text: string): string[] {
  return normalizeText(text)
    .split(" ")
    .filter(w => w.length > 2);
}

// ── Public API ─────────────────────────────────────────────────────────────

export function buscarTemas(query: string, limit = 5): TemaData[] {
  // Lookup por número, em duas formas: com rótulo ("tema 1377", "tema
  // repetitivo 1302") e com o número puro ("1377"), que é como a CLI e a
  // ferramenta MCP recebem a consulta na prática — a descrição da ferramenta
  // sempre anunciou busca por número.
  const rotulado = query.match(/tema\s*(?:repetitivo)?\s*n?[º°.]?\s*(\d+)/i);
  const puro = query.trim().match(/^n?[º°.]?\s*(\d{1,4})$/);
  const numero = rotulado?.[1] ?? puro?.[1];

  if (numero !== undefined) {
    // Consulta por número NUNCA cai no índice textual. O número do tema colide
    // com fragmento de número de processo citado no corpo de outro tema:
    // `terms["981"] = [1056]`, porque o Tema 1056 cita "EREsp 1.121.981/RJ".
    // O resultado errado saía formatado igual ao certo, com o carimbo de
    // observância obrigatória, emprestando autoridade ao engano. Devolver nada
    // é correto; devolver outro tema, não.
    const tema = raw.temas[String(Number(numero))];
    return tema ? [tema] : [];
  }

  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const scores = new Map<number, number>();

  for (const t of tokens) {
    (raw.keywords[t] ?? []).forEach(n => scores.set(n, (scores.get(n) ?? 0) + 2));
    (raw.terms[t] ?? []).forEach(n => scores.set(n, (scores.get(n) ?? 0) + 1));
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([n]) => raw.temas[String(n)])
    .filter((t): t is TemaData => t !== undefined);
}

/** Busca com a expansão declarada do léxico (ver `lexico.ts`). */
export function buscarTemasAmpliado(query: string, limit = 5): BuscaAmpliada<TemaData> {
  return buscarComEquivalencias(query, limit, buscarTemas, (tema) =>
    String(tema.numero),
  );
}

export function formatTema(tema: TemaData): string {
  const tese = tema.teseFirmada
    ? `\n**Tese firmada:**\n> ${tema.teseFirmada}\n`
    : "\n**Tese firmada:** não registrada neste snapshot\n";
  const links = [
    ["Página do tema", tema.links.paginaTema],
    ["Jurisprudência do STJ", tema.links.scon],
    ["Consulta processual", tema.links.consultaProcessual],
  ]
    .filter((item): item is [string, string] => Boolean(item[1]))
    .map(([rotulo, url]) => `- ${rotulo}: ${url}`)
    .join("\n");
  const fontes = links
    ? `\n**Proveniência:** ${FONTE_OFICIAL}\n${links}\n`
    : "\n**Proveniência:** links oficiais não disponíveis neste snapshot.\n";
  // Sem o tipo informado pela fonte, afirmar "recurso repetitivo" e o art. 927,
  // III, do CPC seria emprestar ao registro uma natureza que ninguém conferiu.
  const efeito = tema.tipoAusenteNaFonte
    ? "TIPO DO PRECEDENTE NÃO INFORMADO PELA FONTE — pode ser recurso repetitivo ou relevância da questão de direito federal; leia a situação e confira a página oficial do tema antes de atribuir efeito"
    : descreverEfeitoTema(tema.situacao, tema.teseFirmada);
  const rotulo = tema.tipoAusenteNaFonte
    ? "TEMA STJ (tipo não informado pela fonte)"
    : "TEMA REPETITIVO STJ";
  const questao = tema.questao?.trim()
    ? tema.questao
    : "não informada pela fonte neste snapshot";

  return `## 📋 ${NATUREZAS_DOCUMENTAIS.registroPrecedenteQualificado} | ${rotulo}

**Tema ${tema.numero} STJ**
**Situação:** ${tema.situacao} | **Ramo:** ${tema.ramo}
**Efeito jurídico:** ${efeito}

**Questão submetida:**
> ${questao}
${tese}
**Assuntos:** ${tema.assuntos.join(", ")}${tema.orgaoJulgador ? `\n**Órgão:** ${tema.orgaoJulgador}` : ""}${tema.dataAfetacao ? ` | **Afetação:** ${tema.dataAfetacao}` : ""}${tema.dataJulgamento ? ` | **Julgamento:** ${tema.dataJulgamento}` : ""}${fontes}
`;
}
