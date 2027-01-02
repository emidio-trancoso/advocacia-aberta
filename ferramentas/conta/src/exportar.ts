/**
 * Listas de quem aceitou: quem pediu o boletim e quem autorizou o contato da Apolus.
 *
 *   bun run src/exportar.ts boletim|contato [--desde AAAA-MM-DD] [--saida arquivo.csv]
 *                                           [--retirados-desde AAAA-MM-DD] [--anterior lista-antiga.csv]
 *                                           [--saida-retirados arquivo.csv] [--banco arquivo]
 *
 *   --desde             só quem aceitou nesse dia (de Brasília) ou depois
 *   --saida             arquivo da lista, criado com modo 600; sem ela, a lista vai para a saída padrão
 *   --retirados-desde   gera também a lista de quem desligou esse aceite desde o dia dado
 *   --anterior          uma lista tirada antes por este programa: quem está nela e não está
 *                       mais com o aceite ligado entra na lista de retirados
 *   --saida-retirados   arquivo da lista de retirados (padrão: o da --saida, com ".retirados.csv")
 *   --banco             o banco (padrão: CONTA_BANCO, como no serviço; depois ./conta.sqlite)
 *
 * Regras, cada uma com teste em exportar.test.ts:
 *
 * - Entra só quem está com o aceite LIGADO AGORA. Quem desligou não entra, qualquer que
 *   seja o --desde. Conta apagada não entra: os aceites saem do banco junto com ela.
 * - Os dois aceites são independentes. Pedir o boletim não põe ninguém na lista de
 *   contato, e autorizar o contato não põe ninguém na lista do boletim.
 * - A lista do boletim leva e-mail, nome, data e versão do texto aceito, e mais nada. Só
 *   a lista de contato leva os totais de uso da conta — nunca o que foi pesquisado, que
 *   este serviço não recebe.
 * - Cada lista tirada deixa uma linha na tabela `exportacao` (quando, qual lista, quantas
 *   linhas), sem e-mail nenhum, e, para cada e-mail que saiu, um resumo com chave em
 *   `exportacao_resumo` (retirada.ts), com a lista e a data. É tudo o que este programa
 *   grava no banco. O resumo não se desfaz em e-mail e sai depois de 180 dias.
 *
 * Retirada. Uma lista que saiu daqui não se atualiza sozinha: quem a recebeu precisa
 * retirar as pessoas que voltaram atrás. Há dois caminhos, que podem ser usados juntos:
 *
 * - `--retirados-desde`: o histórico dos aceites diz quem desligou e quando. Sozinho, não
 *   lista quem apagou a conta: o aceite e o e-mail saem do banco na hora. O programa diz
 *   quantas pessoas desta lista apagaram a conta no período, e pede a lista anterior.
 * - `--anterior`: a lista que já tinha saído traz os e-mails. Quem está nela e desligou
 *   sai com o motivo e a data do histórico; quem está nela e apagou a conta sai com o
 *   motivo "conta apagada" e a data, com certeza, porque apagar.ts deixou uma retirada
 *   pendente com o resumo do e-mail. Só cai no motivo genérico (desligou ou apagou) o
 *   e-mail de lista tirada antes de os resumos existirem ou há mais de 180 dias.
 */

import { Database } from "bun:sqlite";
import { closeSync, existsSync, fchmodSync, openSync, readFileSync, writeSync } from "node:fs";
import type { Finalidade } from "./aceites";
import { anotarExportados, prepararRetirada, resumoDoEmail, retiradasPendentes, segredoDosResumos } from "./retirada";
import { diaDeBrasilia, resumoDoUso } from "./uso";

export const LISTAS = { boletim: "boletim", contato: "contato_apolus" } as const satisfies Record<string, Finalidade>;
export type Lista = keyof typeof LISTAS;

const COLUNAS_DO_ACEITE = ["email", "nome", "aceito_em", "versao_do_texto"] as const;
const COLUNAS_DO_USO = ["consultas_30_dias", "dias_com_uso", "ferramenta_mais_usada", "programa_mais_usado", "primeira_consulta", "ultima_consulta"] as const;
const COLUNAS_DOS_RETIRADOS = ["email", "motivo", "quando"] as const;

export const colunasDaLista = (lista: Lista): readonly string[] => (lista === "contato" ? [...COLUNAS_DO_ACEITE, ...COLUNAS_DO_USO] : COLUNAS_DO_ACEITE);

/**
 * Um campo do CSV. Texto que começa com `=`, `+`, `-`, `@`, tabulação ou retorno de carro
 * ganha um apóstrofo na frente: sem isso, a planilha que abre o arquivo o leria como
 * fórmula. O nome da pessoa é texto de terceiro.
 */
export function campo(valor: string | number): string {
  if (typeof valor === "number") return String(valor);
  const seguro = /^[=+\-@\t\r]/.test(valor) ? `'${valor}` : valor;
  return /[",\n\r]/.test(seguro) ? `"${seguro.replace(/"/g, '""')}"` : seguro;
}

const emCsv = (colunas: readonly string[], linhas: readonly (readonly (string | number)[])[]): string =>
  `${[colunas, ...linhas].map((linha) => linha.map(campo).join(",")).join("\n")}\n`;

/** Lê um CSV: campos entre aspas, aspas dobradas e quebra de linha dentro do campo. */
export function lerCsv(texto: string): string[][] {
  const linhas: string[][] = [];
  let linha: string[] = [];
  let atual = "";
  let entreAspas = false;
  const t = texto.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (entreAspas) {
      if (c === '"' && t[i + 1] === '"') {
        atual += '"';
        i += 1;
      } else if (c === '"') entreAspas = false;
      else atual += c;
    } else if (c === '"') entreAspas = true;
    else if (c === ",") {
      linha.push(atual);
      atual = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i += 1;
      linha.push(atual);
      atual = "";
      linhas.push(linha);
      linha = [];
    } else atual += c;
  }
  if (atual !== "" || linha.length > 0) linhas.push([...linha, atual]);
  return linhas.filter((l) => l.some((valor) => valor !== ""));
}

/** Os e-mails de uma lista tirada antes (a coluna `email`), sem o apóstrofo de proteção. */
export function emailsDaLista(texto: string): string[] {
  const [cabecalho, ...linhas] = lerCsv(texto);
  const coluna = cabecalho?.findIndex((nome) => nome.trim().toLowerCase() === "email") ?? -1;
  if (coluna < 0) throw new Error("a lista anterior não tem a coluna email no cabeçalho");
  const emails = linhas.map((l) => (l[coluna] ?? "").trim().replace(/^'(?=[=+\-@\t\r])/, "")).filter(Boolean);
  return [...new Set(emails)];
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;
function diaValido(valor: string, opcao: string): string {
  const data = new Date(`${valor}T00:00:00Z`);
  if (!DIA.test(valor) || Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
    throw new Error(`${opcao} pede um dia no formato AAAA-MM-DD: ${valor}`);
  }
  return valor;
}

const diaDoInstante = (iso: string): string => {
  const data = new Date(iso);
  return Number.isNaN(data.getTime()) ? "" : diaDeBrasilia(data);
};

interface AceiteEmVigor {
  readonly id: string;
  readonly email: string;
  readonly nome: string | null;
  readonly aceito: number;
  readonly em: string;
  readonly versao: string;
}

/**
 * A linha mais recente de cada conta que existe, nesta finalidade. O JOIN com `user` é
 * a guarda contra aceite órfão: conta apagada não tem linha em `user`.
 */
function aceitesEmVigor(banco: Database, finalidade: Finalidade): AceiteEmVigor[] {
  return banco
    .query<AceiteEmVigor, [string]>(
      `SELECT u.id AS id, u.email AS email, u.name AS nome, a.aceito AS aceito, a.em AS em, a.versao_do_texto AS versao
         FROM aceite a JOIN user u ON u.id = a.user_id
        WHERE a.finalidade = ?1 AND a.id IN (SELECT MAX(id) FROM aceite WHERE finalidade = ?1 GROUP BY user_id)
        ORDER BY a.em, u.email`,
    )
    .all(finalidade);
}

export interface OpcoesDaLista {
  readonly desde?: string;
  readonly agora?: Date;
}

/** As linhas da lista, já na ordem das colunas de `colunasDaLista`. */
export function linhasDaLista(banco: Database, lista: Lista, opcoes: OpcoesDaLista = {}): (string | number)[][] {
  const desde = opcoes.desde === undefined ? undefined : diaValido(opcoes.desde, "--desde");
  const agora = opcoes.agora ?? new Date();
  const ligados = aceitesEmVigor(banco, LISTAS[lista]).filter((a) => a.aceito === 1 && (!desde || diaDoInstante(a.em) >= desde));
  const programa = banco.prepare<{ nome: string }, [string]>(
    "SELECT programa AS nome FROM uso WHERE user_id = ? GROUP BY programa ORDER BY SUM(chamadas) DESC, programa LIMIT 1",
  );
  return ligados.map((a) => {
    const aceite: (string | number)[] = [a.email, a.nome ?? "", a.em, a.versao];
    if (lista !== "contato") return aceite;
    const uso = resumoDoUso(banco, a.id, agora);
    return [...aceite, uso.ultimos30, uso.dias, uso.porFerramenta[0]?.nome ?? "", programa.get(a.id)?.nome ?? "", uso.desde ?? "", uso.ultimoDia ?? ""];
  });
}

export interface Retirados {
  readonly linhas: string[][];
  /**
   * Pessoas desta lista que apagaram a conta (no período de `desde`, quando ele vem) e que
   * esta chamada não conseguiu nomear: o banco guarda só o resumo do e-mail, e o e-mail
   * vem da lista anterior. Zero quando a lista anterior cobre todas.
   */
  readonly apagadasSemEmail: number;
}

export const MOTIVO_DESLIGOU = "desligou o aceite";
export const MOTIVO_APAGOU = "conta apagada";
export const MOTIVO_FORA_DA_LISTA = "estava na lista anterior e não está mais com o aceite ligado (desligou ou apagou a conta)";

/**
 * Quem tem de sair de onde a lista foi posta. Junta o que o histórico dos aceites diz
 * (`desde`) com a comparação contra uma lista tirada antes (`anterior`).
 */
export function retirados(banco: Database, lista: Lista, opcoes: { readonly desde?: string; readonly anterior?: string }): Retirados {
  const emVigor = aceitesEmVigor(banco, LISTAS[lista]);
  const ligados = new Set(emVigor.filter((a) => a.aceito === 1).map((a) => a.email.toLowerCase()));
  const saem = new Map<string, string[]>();
  const desde = opcoes.desde === undefined ? undefined : diaValido(opcoes.desde, "--retirados-desde");
  if (desde !== undefined) {
    // Só há linha de desligado para quem esteve ligado: só a mudança é gravada.
    for (const a of emVigor) {
      if (a.aceito !== 1 && diaDoInstante(a.em) >= desde) saem.set(a.email.toLowerCase(), [a.email, MOTIVO_DESLIGOU, a.em]);
    }
  }
  // Quem apagou a conta: a retirada pendente guarda o resumo do e-mail, e a lista anterior
  // traz o e-mail. O resumo de cada e-mail da lista diz, com certeza, se é o caso.
  const pendentes = retiradasPendentes(banco, lista);
  const segredo = pendentes.size > 0 ? segredoDosResumos(banco) : null;
  const nomeadas = new Set<string>();
  if (opcoes.anterior !== undefined) {
    for (const email of emailsDaLista(opcoes.anterior)) {
      const chave = email.trim().toLowerCase();
      if (ligados.has(chave) || saem.has(chave)) continue;
      const resumo = segredo ? resumoDoEmail(segredo, email) : null;
      const apagouEm = resumo === null ? undefined : pendentes.get(resumo);
      if (resumo !== null && apagouEm !== undefined) {
        nomeadas.add(resumo);
        saem.set(chave, [email, MOTIVO_APAGOU, new Date(apagouEm).toISOString()]);
      } else saem.set(chave, [email, MOTIVO_FORA_DA_LISTA, ""]);
    }
  }
  const apagadasSemEmail = [...pendentes].filter(
    ([resumo, quando]) => !nomeadas.has(resumo) && (desde === undefined || diaDeBrasilia(new Date(quando)) >= desde),
  ).length;
  return { linhas: [...saem.values()], apagadasSemEmail };
}

/**
 * O registro de que uma lista foi tirada: quando, qual e com quantas linhas. Sem e-mail.
 * Junto, as tabelas da retirada (retirada.ts), para o caso de este programa rodar num
 * banco em que o serviço ainda não subiu com elas.
 */
export function prepararExportacao(banco: Database): void {
  prepararRetirada(banco);
  banco.run(`CREATE TABLE IF NOT EXISTS exportacao (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quando TEXT NOT NULL,
    lista TEXT NOT NULL,
    linhas INTEGER NOT NULL
  )`);
}

export interface Pedido extends OpcoesDaLista {
  readonly lista: Lista;
  readonly retiradosDesde?: string;
  /** O texto da lista tirada antes. */
  readonly anterior?: string;
}

export interface Exportacao {
  readonly csv: string;
  readonly linhas: number;
  readonly retirados: { readonly csv: string; readonly linhas: number; readonly apagadasSemEmail: number } | null;
}

/**
 * Tira a lista e registra que ela foi tirada, na mesma transação: `entregar` escreve os
 * arquivos e, se falhar, o registro não fica. Não há registro de lista que não saiu nem
 * lista que saiu sem registro.
 */
export function exportar(banco: Database, pedido: Pedido, entregar: (saida: Exportacao) => void = () => {}): Exportacao {
  const agora = pedido.agora ?? new Date();
  prepararExportacao(banco);
  return banco.transaction((): Exportacao => {
    const linhas = linhasDaLista(banco, pedido.lista, { desde: pedido.desde, agora });
    const querRetirados = pedido.retiradosDesde !== undefined || pedido.anterior !== undefined;
    const fora = querRetirados ? retirados(banco, pedido.lista, { desde: pedido.retiradosDesde, anterior: pedido.anterior }) : null;
    const saida: Exportacao = {
      csv: emCsv(colunasDaLista(pedido.lista), linhas),
      linhas: linhas.length,
      retirados: fora && { csv: emCsv(COLUNAS_DOS_RETIRADOS, fora.linhas), linhas: fora.linhas.length, apagadasSemEmail: fora.apagadasSemEmail },
    };
    entregar(saida);
    const registrar = banco.prepare("INSERT INTO exportacao (quando, lista, linhas) VALUES (?, ?, ?)");
    registrar.run(agora.toISOString(), pedido.lista, saida.linhas);
    if (saida.retirados) registrar.run(agora.toISOString(), `${pedido.lista}:retirados`, saida.retirados.linhas);
    // O resumo de cada e-mail que saiu: é por ele que apagar.ts sabe deixar a retirada pendente.
    anotarExportados(banco, pedido.lista, linhas.map((l) => String(l[0])), agora.getTime());
    return saida;
    // Pede a vez de escrever logo no começo: a lista é lida e registrada sem mudança no meio.
  }).immediate();
}

/** Escreve o arquivo só para o dono, mesmo que ele já existisse com outro modo. */
export function gravarArquivo(caminho: string, texto: string): void {
  const arquivo = openSync(caminho, "w", 0o600);
  try {
    fchmodSync(arquivo, 0o600);
    writeSync(arquivo, texto);
  } finally {
    closeSync(arquivo);
  }
}

function opcao(argumentos: readonly string[], nome: string): string | undefined {
  const junto = argumentos.find((a) => a.startsWith(`${nome}=`));
  if (junto) return junto.slice(nome.length + 1);
  const i = argumentos.indexOf(nome);
  if (i < 0) return undefined;
  const valor = argumentos[i + 1];
  if (valor === undefined || valor.startsWith("--")) throw new Error(`falta o valor de ${nome}`);
  return valor;
}

const USO = "uso: bun run src/exportar.ts boletim|contato [--desde AAAA-MM-DD] [--saida arquivo.csv] [--retirados-desde AAAA-MM-DD] [--anterior lista-antiga.csv] [--saida-retirados arquivo.csv] [--banco arquivo]";

export interface Ambiente {
  readonly env?: Record<string, string | undefined>;
  /** Para onde vai a lista quando não há --saida. */
  readonly saidaPadrao?: (texto: string) => void;
  /** Avisos e resumo: nunca trazem e-mail. */
  readonly aviso?: (texto: string) => void;
  readonly agora?: Date;
}

/** A linha de comando. Lança erro com a explicação; quem chama decide o código de saída. */
export function principal(argumentos: readonly string[], ambiente: Ambiente = {}): Exportacao {
  const saidaPadrao = ambiente.saidaPadrao ?? ((texto) => void process.stdout.write(texto));
  const aviso = ambiente.aviso ?? ((texto) => console.error(texto));
  const lista = argumentos[0];
  if (lista !== "boletim" && lista !== "contato") throw new Error(USO);
  const caminho = opcao(argumentos, "--banco") ?? ((ambiente.env ?? process.env).CONTA_BANCO?.trim() || "./conta.sqlite");
  if (!existsSync(caminho)) throw new Error(`o banco não existe: ${caminho}`);
  const saida = opcao(argumentos, "--saida");
  const retiradosDesde = opcao(argumentos, "--retirados-desde");
  const arquivoAnterior = opcao(argumentos, "--anterior");
  const querRetirados = retiradosDesde !== undefined || arquivoAnterior !== undefined;
  const saidaRetirados = opcao(argumentos, "--saida-retirados") ?? (saida ? saida.replace(/\.csv$/i, "") + ".retirados.csv" : undefined);
  if (querRetirados && !saidaRetirados) {
    throw new Error("a lista de retirados precisa de um arquivo: use --saida (ela sai ao lado, com .retirados.csv) ou --saida-retirados");
  }
  if (saidaRetirados !== undefined && saidaRetirados === saida) throw new Error("--saida e --saida-retirados apontam para o mesmo arquivo");
  const anterior = arquivoAnterior === undefined ? undefined : readFileSync(arquivoAnterior, "utf8");

  const banco = new Database(caminho, { readwrite: true, create: false });
  try {
    // O serviço escreve no mesmo banco: espera a vez em vez de falhar na primeira tentativa.
    banco.run("PRAGMA busy_timeout = 5000");
    const feito = exportar(banco, { lista, desde: opcao(argumentos, "--desde"), retiradosDesde, anterior, agora: ambiente.agora }, (pronto) => {
      if (saida) gravarArquivo(saida, pronto.csv);
      else saidaPadrao(pronto.csv);
      if (pronto.retirados && saidaRetirados) gravarArquivo(saidaRetirados, pronto.retirados.csv);
    });
    aviso(`[exportar] lista ${lista}: ${feito.linhas} pessoa(s) com o aceite ligado agora${saida ? `, em ${saida} (modo 600)` : ""}. Registrado em exportacao.`);
    if (feito.retirados) {
      aviso(`[exportar] retirados: ${feito.retirados.linhas} e-mail(s) a retirar de onde a lista foi posta, em ${saidaRetirados} (modo 600).`);
      const semEmail = feito.retirados.apagadasSemEmail;
      if (arquivoAnterior === undefined) {
        aviso("[exportar] ATENÇÃO: --retirados-desde sozinho só lista quem desligou o aceite. Quem apagou a conta não aparece: o banco não guarda o e-mail de conta apagada. Para listar também essas pessoas, passe a lista tirada antes em --anterior.");
        if (semEmail > 0) aviso(`[exportar] Há ${semEmail} conta(s) apagada(s) de pessoa(s) que estavam nesta lista e ainda não foram nomeadas: é preciso a lista anterior.`);
      } else if (semEmail > 0) {
        aviso(`[exportar] Há ${semEmail} conta(s) apagada(s) de pessoa(s) desta lista que não constam da lista anterior passada: confira com as outras listas já tiradas.`);
      }
    }
    return feito;
  } finally {
    banco.close();
  }
}

if (import.meta.main) {
  try {
    principal(process.argv.slice(2));
  } catch (erro) {
    console.error(`[exportar] ERRO: ${erro instanceof Error ? erro.message : String(erro)}`);
    process.exit(1);
  }
}
