/**
 * Relatório das contas: quantas são, quantas passaram a usar, quanto usam, o que
 * aceitaram e quantas saíram. Só números: não sai e-mail, nome nem identificador de
 * ninguém.
 *
 *   bun run src/relatorio.ts [--dias N] [--json] [--banco arquivo]
 *
 *   --dias N    janela das séries por dia e por semana (padrão: 30, contando hoje)
 *   --json      o mesmo relatório em JSON, com as mesmas chaves da saída de texto
 *   --banco     o banco a ler (padrão: CONTA_BANCO, como no serviço; depois ./conta.sqlite)
 *
 * O banco é aberto só para leitura e nada é gravado. Os dias são os de Brasília, como na
 * contagem de uso e na tela da conta.
 *
 * O que o banco guarda limita o que dá para medir, e o relatório diz onde:
 *
 * - A contagem de uso é por dia (uso.ts): não há hora de cada consulta. O tempo entre
 *   criar a conta e a primeira consulta sai em dias, não em horas.
 * - Conta apagada leva junto tudo o que era dela. Fica só o identificador, por cerca de
 *   65 minutos (apagar.ts). O relatório conta o que ainda está lá; não há total histórico.
 * - Desconectar um assistente apaga a autorização e os tokens (conexoes.ts) e não deixa
 *   registro. O que dá para ver é a conta que tem consulta somada e nenhum assistente
 *   conectado agora.
 * - As dez contas de maior uso aparecem por um rótulo que muda a cada execução (resumo
 *   do identificador com um sal sorteado na hora): serve para ler uma execução, não para
 *   acompanhar alguém de um relatório para outro.
 */

import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { FINALIDADES, type Finalidade } from "./aceites";
import { diaDeBrasilia } from "./uso";

/** Igual ao prazo de apagar.ts. Aqui é só para dizer a limitação na saída. */
const GUARDA_DA_APAGADA_MINUTOS = 65;

export interface PorVersao {
  readonly versao: string;
  readonly contas: number;
}

export interface AceiteDaFinalidade {
  /** Contas com o aceite ligado agora. */
  readonly ligado_agora: number;
  /** Contas que ligaram e depois desligaram (estão desligadas agora). */
  readonly ligaram_e_desligaram: number;
  /** As ligadas agora, pela versão do texto que a pessoa leu ao aceitar. */
  readonly por_versao_do_texto: readonly PorVersao[];
}

export interface Relatorio {
  readonly gerado_em: string;
  readonly hoje: string;
  readonly dias: number;
  readonly contas: {
    readonly total: number;
    readonly criadas_na_janela: number;
    /** `null` quando o banco não tem a tabela que distingue as entradas. */
    readonly por_forma_de_entrada: { readonly google: number; readonly codigo_por_email: number } | null;
    readonly criadas_por_semana: readonly { readonly semana_de: string; readonly contas: number }[];
    readonly criadas_por_dia: readonly { readonly dia: string; readonly contas: number }[];
  };
  readonly ativacao: {
    readonly com_assistente_conectado_agora: number;
    /** Conectado agora ou com consulta somada: quem consultou, conectou. */
    readonly conectaram_ao_menos_um_assistente: number;
    readonly com_ao_menos_uma_consulta: number;
    readonly com_consulta_em_2_dias_ou_mais: number;
    readonly ativas_nos_ultimos_7_dias: number;
    readonly ativas_nos_ultimos_30_dias: number;
    /** Em dias, porque o uso é guardado por dia. `null` sem nenhuma conta com consulta. */
    readonly dias_medianos_ate_a_primeira_consulta: number | null;
    readonly contas_na_mediana: number;
  };
  readonly uso: {
    readonly consultas_total: number;
    readonly consultas_na_janela: number;
    readonly por_conta: { readonly contas_com_uso: number; readonly mediana: number; readonly p90: number; readonly maximo: number };
    readonly por_ferramenta: readonly { readonly ferramenta: string; readonly consultas: number; readonly na_janela: number }[];
    readonly por_programa: readonly { readonly programa: string; readonly consultas: number; readonly na_janela: number }[];
    readonly maiores_contas: readonly { readonly rotulo: string; readonly consultas: number; readonly dias_com_uso: number }[];
    readonly por_dia: readonly { readonly dia: string; readonly consultas: number; readonly contas: number }[];
  };
  readonly aceites: Record<Finalidade, AceiteDaFinalidade> & { readonly com_os_dois_ligados: number };
  readonly saidas: {
    readonly contas_apagadas_ainda_na_guarda: number;
    readonly contas_com_uso_e_sem_assistente_conectado: number;
  };
  readonly limites: readonly string[];
}

const temTabela = (banco: Database, nome: string): boolean =>
  banco.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome) !== null;

/** A biblioteca de login grava data como texto ISO; por garantia, aceita milissegundos. */
function diaDoValor(valor: unknown): string | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const data = new Date(typeof valor === "number" ? valor : String(valor));
  return Number.isNaN(data.getTime()) ? null : diaDeBrasilia(data);
}

/** Soma dias a um dia "AAAA-MM-DD". */
export function somarDias(dia: string, quantos: number): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, d + quantos)).toISOString().slice(0, 10);
}

const diasEntre = (de: string, ate: string): number => Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);

/** A segunda-feira da semana do dia. */
export function segundaDaSemana(dia: string): string {
  const semana = new Date(`${dia}T00:00:00Z`).getUTCDay(); // 0 = domingo
  return somarDias(dia, -((semana + 6) % 7));
}

export function mediana(valores: readonly number[]): number {
  if (valores.length === 0) return 0;
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[meio]! : (v[meio - 1]! + v[meio]!) / 2;
}

/** Percentil pelo posto mais próximo: o menor valor com ao menos p% das contas nele ou abaixo. */
export function percentil(valores: readonly number[], p: number): number {
  if (valores.length === 0) return 0;
  const v = [...valores].sort((a, b) => a - b);
  return v[Math.max(0, Math.ceil((p / 100) * v.length) - 1)]!;
}

/** Rótulo opaco de uma conta: não é o identificador e não se repete em outra execução. */
export const rotuloDaConta = (sal: string, id: string): string => createHash("sha256").update(`${sal}\n${id}`).digest("hex").slice(0, 8);

export interface Opcoes {
  readonly dias?: number;
  readonly agora?: Date;
  /** Sal do rótulo das contas. Sorteado a cada chamada quando não vem. */
  readonly sal?: string;
}

export function montarRelatorio(banco: Database, opcoes: Opcoes = {}): Relatorio {
  const dias = opcoes.dias ?? 30;
  if (!Number.isInteger(dias) || dias < 1 || dias > 3660) throw new Error(`--dias inválido: ${dias}`);
  const agora = opcoes.agora ?? new Date();
  const sal = opcoes.sal ?? randomBytes(16).toString("hex");
  const hoje = diaDeBrasilia(agora);
  const inicio = somarDias(hoje, -(dias - 1));
  const janela = Array.from({ length: dias }, (_, i) => somarDias(inicio, i));

  // Contas.
  const pessoas = temTabela(banco, "user") ? banco.query<{ id: string; createdAt: unknown }, []>("SELECT id, createdAt FROM user").all() : [];
  const criadaEm = new Map<string, string | null>(pessoas.map((p) => [p.id, diaDoValor(p.createdAt)]));
  const criadasNoDia = new Map<string, number>();
  for (const dia of criadaEm.values()) if (dia) criadasNoDia.set(dia, (criadasNoDia.get(dia) ?? 0) + 1);
  const criadasPorDia = janela.map((dia) => ({ dia, contas: criadasNoDia.get(dia) ?? 0 }));
  const semanas = new Map<string, number>();
  for (const { dia, contas } of criadasPorDia) semanas.set(segundaDaSemana(dia), (semanas.get(segundaDaSemana(dia)) ?? 0) + contas);

  // Entrada pelo código por e-mail não cria linha em `account`; a do Google cria. Quem
  // entrou pelos dois caminhos conta como Google.
  let porEntrada: Relatorio["contas"]["por_forma_de_entrada"] = null;
  if (temTabela(banco, "account")) {
    const google = banco
      .query<{ n: number }, []>("SELECT COUNT(DISTINCT a.userId) AS n FROM account a JOIN user u ON u.id = a.userId WHERE a.providerId = 'google'")
      .get()!.n;
    porEntrada = { google, codigo_por_email: pessoas.length - google };
  }

  // Uso, por conta. Só de conta que existe.
  const temUso = temTabela(banco, "uso");
  const usoPorConta = temUso
    ? banco
        .query<{ id: string; consultas: number; dias: number; primeiro: string; ultimo: string }, []>(
          `SELECT user_id AS id, SUM(chamadas) AS consultas, COUNT(DISTINCT dia) AS dias, MIN(dia) AS primeiro, MAX(dia) AS ultimo
             FROM uso WHERE user_id IN (SELECT id FROM user) GROUP BY user_id`,
        )
        .all()
    : [];
  const comUso = new Set(usoPorConta.map((u) => u.id));
  const totais = usoPorConta.map((u) => u.consultas);
  const ativasDesde = (dia: string) => usoPorConta.filter((u) => u.ultimo >= dia).length;
  const esperas: number[] = [];
  for (const u of usoPorConta) {
    const criada = criadaEm.get(u.id);
    if (criada) esperas.push(Math.max(0, diasEntre(criada, u.primeiro)));
  }

  // Assistentes conectados agora: a autorização ou um token de renovação que ainda vale,
  // como em conexoes.ts.
  const conectadas = new Set<string>();
  if (temTabela(banco, "oauthConsent")) {
    for (const l of banco.query<{ id: string }, []>("SELECT DISTINCT userId AS id FROM oauthConsent").all()) conectadas.add(l.id);
  }
  if (temTabela(banco, "oauthRefreshToken")) {
    for (const l of banco.query<{ id: string }, []>("SELECT DISTINCT userId AS id FROM oauthRefreshToken WHERE revoked IS NULL").all()) conectadas.add(l.id);
  }
  for (const id of [...conectadas]) if (!criadaEm.has(id)) conectadas.delete(id);
  const conectaram = new Set([...conectadas, ...comUso]);

  const serie = (coluna: "ferramenta" | "programa") =>
    temUso
      ? banco
          .query<{ nome: string; consultas: number; na_janela: number }, [string]>(
            `SELECT ${coluna} AS nome, SUM(chamadas) AS consultas, SUM(CASE WHEN dia >= ?1 THEN chamadas ELSE 0 END) AS na_janela
               FROM uso WHERE user_id IN (SELECT id FROM user) GROUP BY ${coluna} ORDER BY consultas DESC, ${coluna}`,
          )
          .all(inicio)
      : [];
  const usoNoDia = new Map(
    (temUso
      ? banco
          .query<{ dia: string; consultas: number; contas: number }, [string]>(
            "SELECT dia, SUM(chamadas) AS consultas, COUNT(DISTINCT user_id) AS contas FROM uso WHERE dia >= ? AND user_id IN (SELECT id FROM user) GROUP BY dia",
          )
          .all(inicio)
      : []
    ).map((l) => [l.dia, l]),
  );
  const usoPorDia = janela.map((dia) => ({ dia, consultas: usoNoDia.get(dia)?.consultas ?? 0, contas: usoNoDia.get(dia)?.contas ?? 0 }));

  // Aceites: vale a linha mais recente de cada pessoa em cada finalidade.
  const emVigor = temTabela(banco, "aceite")
    ? banco
        .query<{ user_id: string; finalidade: string; aceito: number; versao: string }, []>(
          `SELECT user_id, finalidade, aceito, versao_do_texto AS versao FROM aceite
            WHERE id IN (SELECT MAX(id) FROM aceite GROUP BY user_id, finalidade) AND user_id IN (SELECT id FROM user)`,
        )
        .all()
    : [];
  const daFinalidade = (finalidade: Finalidade): AceiteDaFinalidade => {
    const linhas = emVigor.filter((l) => l.finalidade === finalidade);
    const versoes = new Map<string, number>();
    for (const l of linhas) if (l.aceito === 1) versoes.set(l.versao, (versoes.get(l.versao) ?? 0) + 1);
    return {
      ligado_agora: linhas.filter((l) => l.aceito === 1).length,
      // Só há linha de desligado para quem esteve ligado: o aceite nasce desligado e só a mudança é gravada.
      ligaram_e_desligaram: linhas.filter((l) => l.aceito !== 1).length,
      por_versao_do_texto: [...versoes].map(([versao, contas]) => ({ versao, contas })).sort((a, b) => a.versao.localeCompare(b.versao)),
    };
  };
  const ligadas = (finalidade: Finalidade) => new Set(emVigor.filter((l) => l.finalidade === finalidade && l.aceito === 1).map((l) => l.user_id));
  const comBoletim = ligadas("boletim");
  const osDois = [...ligadas("contato_apolus")].filter((id) => comBoletim.has(id)).length;

  const apagadas = temTabela(banco, "conta_apagada") ? banco.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM conta_apagada").get()!.n : 0;

  return {
    gerado_em: agora.toISOString(),
    hoje,
    dias,
    contas: {
      total: pessoas.length,
      criadas_na_janela: criadasPorDia.reduce((soma, d) => soma + d.contas, 0),
      por_forma_de_entrada: porEntrada,
      criadas_por_semana: [...semanas].map(([semana_de, contas]) => ({ semana_de, contas })),
      criadas_por_dia: criadasPorDia,
    },
    ativacao: {
      com_assistente_conectado_agora: conectadas.size,
      conectaram_ao_menos_um_assistente: conectaram.size,
      com_ao_menos_uma_consulta: usoPorConta.length,
      com_consulta_em_2_dias_ou_mais: usoPorConta.filter((u) => u.dias >= 2).length,
      ativas_nos_ultimos_7_dias: ativasDesde(somarDias(hoje, -6)),
      ativas_nos_ultimos_30_dias: ativasDesde(somarDias(hoje, -29)),
      dias_medianos_ate_a_primeira_consulta: esperas.length ? mediana(esperas) : null,
      contas_na_mediana: esperas.length,
    },
    uso: {
      consultas_total: totais.reduce((soma, n) => soma + n, 0),
      consultas_na_janela: usoPorDia.reduce((soma, d) => soma + d.consultas, 0),
      por_conta: { contas_com_uso: totais.length, mediana: mediana(totais), p90: percentil(totais, 90), maximo: totais.length ? Math.max(...totais) : 0 },
      por_ferramenta: serie("ferramenta").map((l) => ({ ferramenta: l.nome, consultas: l.consultas, na_janela: l.na_janela })),
      por_programa: serie("programa").map((l) => ({ programa: l.nome, consultas: l.consultas, na_janela: l.na_janela })),
      maiores_contas: [...usoPorConta]
        .sort((a, b) => b.consultas - a.consultas || b.dias - a.dias)
        .slice(0, 10)
        .map((u) => ({ rotulo: rotuloDaConta(sal, u.id), consultas: u.consultas, dias_com_uso: u.dias })),
      por_dia: usoPorDia,
    },
    aceites: {
      ...(Object.fromEntries(FINALIDADES.map((f) => [f, daFinalidade(f)])) as Record<Finalidade, AceiteDaFinalidade>),
      com_os_dois_ligados: osDois,
    },
    saidas: {
      contas_apagadas_ainda_na_guarda: apagadas,
      contas_com_uso_e_sem_assistente_conectado: [...comUso].filter((id) => !conectadas.has(id)).length,
    },
    limites: [
      `Contas apagadas: o banco guarda só o identificador, por cerca de ${GUARDA_DA_APAGADA_MINUTOS} minutos, e a linha sai quando o conector pergunta por ela. O número acima é o que ainda está lá, não o total de quem já saiu.`,
      "Assistente desconectado não deixa registro. O que aparece é a conta com consulta somada e nenhum assistente conectado agora.",
      "Tempo até a primeira consulta: em dias, porque o uso é guardado por dia, sem hora. Zero é consulta no mesmo dia do cadastro.",
      "Forma de entrada: quem tem vínculo com o Google conta como Google, mesmo que também tenha entrado pelo código.",
      "O rótulo das contas de maior uso muda a cada execução: não serve para comparar dois relatórios.",
    ],
  };
}

const ehLista = (valor: unknown): valor is readonly Record<string, unknown>[] => Array.isArray(valor);
const celula = (valor: unknown): string => (valor === null || valor === undefined ? "não dá para medir" : String(valor));

/** Tabela alinhada: texto à esquerda, número à direita. */
function tabela(linhas: readonly Record<string, unknown>[], recuo: string): string[] {
  if (linhas.length === 0) return [`${recuo}(nada)`];
  const colunas = Object.keys(linhas[0]!);
  const largura = colunas.map((c) => Math.max(c.length, ...linhas.map((l) => celula(l[c]).length)));
  const linha = (valores: readonly unknown[], numeros: readonly boolean[]) =>
    recuo + valores.map((v, i) => (numeros[i] ? celula(v).padStart(largura[i]!) : celula(v).padEnd(largura[i]!))).join("  ").trimEnd();
  const numeros = colunas.map((c) => typeof linhas[0]![c] === "number");
  return [linha(colunas, numeros), ...linhas.map((l) => linha(colunas.map((c) => l[c]), numeros))];
}

/** O relatório em texto, com as mesmas chaves do JSON. */
export function emTexto(relatorio: Relatorio): string {
  const saida: string[] = [`Relatório das contas — ${relatorio.hoje} (dia de Brasília), janela de ${relatorio.dias} dia(s)`];
  const bloco = (objeto: Record<string, unknown>, recuo: string) => {
    const simples = Object.entries(objeto).filter(([, v]) => v === null || typeof v !== "object");
    const largura = Math.max(0, ...simples.map(([chave]) => chave.length));
    for (const [chave, valor] of simples) saida.push(`${recuo}${chave.padEnd(largura)}  ${celula(valor)}`);
    for (const [chave, valor] of Object.entries(objeto)) {
      if (valor === null || typeof valor !== "object") continue;
      saida.push(`${recuo}${chave}`);
      if (ehLista(valor)) saida.push(...tabela(valor, `${recuo}  `));
      else bloco(valor as Record<string, unknown>, `${recuo}  `);
    }
  };
  for (const secao of ["contas", "ativacao", "uso", "aceites", "saidas"] as const) {
    saida.push("", secao);
    bloco(relatorio[secao] as Record<string, unknown>, "  ");
  }
  saida.push("", "limites");
  for (const limite of relatorio.limites) saida.push(`  - ${limite}`);
  return saida.join("\n");
}

export interface OpcoesDaLinha {
  readonly valores: ReadonlyMap<string, string>;
  readonly ligadas: ReadonlySet<string>;
  readonly posicionais: readonly string[];
}

/**
 * Lê a linha de comando. `comValor` são as opções `--nome valor` (ou `--nome=valor`);
 * `semValor`, as que só ligam algo. Opção que não está em nenhuma das duas é erro: um
 * nome digitado errado (`--dede`) não pode ser ignorado em silêncio e mudar o resultado.
 */
export function lerOpcoes(argumentos: readonly string[], comValor: readonly string[], semValor: readonly string[], uso: string): OpcoesDaLinha {
  const valores = new Map<string, string>();
  const ligadas = new Set<string>();
  const posicionais: string[] = [];
  for (let i = 0; i < argumentos.length; i++) {
    const argumento = argumentos[i]!;
    if (!argumento.startsWith("--")) {
      posicionais.push(argumento);
      continue;
    }
    const igual = argumento.indexOf("=");
    const nome = igual < 0 ? argumento : argumento.slice(0, igual);
    if (valores.has(nome) || ligadas.has(nome)) throw new Error(`opção repetida: ${nome}\n${uso}`);
    if (semValor.includes(nome)) {
      if (igual >= 0) throw new Error(`${nome} não leva valor\n${uso}`);
      ligadas.add(nome);
    } else if (comValor.includes(nome)) {
      const valor = igual >= 0 ? argumento.slice(igual + 1) : argumentos[++i];
      if (valor === undefined || valor === "" || (igual < 0 && valor.startsWith("--"))) throw new Error(`falta o valor de ${nome}\n${uso}`);
      valores.set(nome, valor);
    } else {
      throw new Error(`opção desconhecida: ${nome}\n${uso}`);
    }
  }
  return { valores, ligadas, posicionais };
}

/** Quanto uma conexão espera pela vez quando o serviço está escrevendo no banco. */
export const ESPERA_DO_BANCO_MS = 5000;

/** Abre o banco só para leitura, esperando a vez em vez de falhar na primeira tentativa. */
export function abrirParaLeitura(caminho: string): Database {
  if (!existsSync(caminho)) throw new Error(`o banco não existe: ${caminho}`);
  const banco = new Database(caminho, { readonly: true });
  banco.run(`PRAGMA busy_timeout = ${ESPERA_DO_BANCO_MS}`);
  return banco;
}

const USO = "uso: bun run src/relatorio.ts [--dias N] [--json] [--banco arquivo]";

/** A linha de comando: devolve o relatório já no formato pedido. Lança erro com a explicação. */
export function principal(argumentos: readonly string[], ambiente: { readonly env?: Record<string, string | undefined>; readonly agora?: Date } = {}): string {
  const { valores, ligadas, posicionais } = lerOpcoes(argumentos, ["--dias", "--banco"], ["--json"], USO);
  if (posicionais.length > 0) throw new Error(`argumento a mais: ${posicionais[0]}\n${USO}`);
  const caminho = valores.get("--banco") ?? ((ambiente.env ?? process.env).CONTA_BANCO?.trim() || "./conta.sqlite");
  const dias = Number(valores.get("--dias") ?? 30);
  const banco = abrirParaLeitura(caminho);
  try {
    // Uma transação só: todos os números saem do mesmo instante do banco.
    const relatorio = banco.transaction(() => montarRelatorio(banco, { dias, agora: ambiente.agora }))();
    return ligadas.has("--json") ? JSON.stringify(relatorio, null, 2) : emTexto(relatorio);
  } finally {
    banco.close();
  }
}

if (import.meta.main) {
  try {
    console.log(principal(process.argv.slice(2)));
  } catch (erro) {
    console.error(`[relatorio] ERRO: ${erro instanceof Error ? erro.message : String(erro)}`);
    process.exit(1);
  }
}
