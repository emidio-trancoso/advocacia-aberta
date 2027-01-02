/**
 * As conexões da pessoa: os assistentes (Claude, ChatGPT, Gemini, Codex...) que ela
 * autorizou a usar a conta, e como desfazer uma só, sem sair e sem apagar a conta.
 *
 * Uma conexão é o par pessoa + programa registrado (o `client_id` do OAuth). As tabelas
 * são as da biblioteca de login: `oauthConsent` guarda a autorização, `oauthRefreshToken`
 * e `oauthAccessToken` guardam o que o programa recebeu, `oauthClient` guarda o registro
 * do programa, que é de todos os que o usam e por isso nunca sai daqui.
 *
 * O que desconectar NÃO faz, para a tela não prometer o contrário:
 *
 * - O token de acesso que o assistente já recebeu continua valendo no conector até
 *   vencer (uma hora, o padrão da biblioteca, que auth.ts não muda): o conector confere
 *   a assinatura do token sem consultar este serviço. O que acaba na hora é a renovação.
 *   A lista de contas apagadas (`conta_apagada`, em apagar.ts) corta o token antes do
 *   prazo, mas ela é por pessoa, não por programa, e não serve para este caso.
 * - A contagem de uso fica: ela é da conta, não da conexão.
 *
 * Cada desconexão sobe um contador por dia de Brasília e por categoria do programa
 * (`desconexoes_por_dia`), sem a pessoa e sem o `client_id`: é o que o relatório das contas
 * lê. A categoria é de um vocabulário fechado (programa.ts), nunca o nome com que o
 * programa se registrou: esse nome é texto livre, pode trazer um e-mail, e o contador não
 * sai quando a conta é apagada. Conta apagada não entra aqui; ela tem o contador dela
 * (apagar.ts).
 */

import type { Database } from "bun:sqlite";
import { marcarInicioDosRastros, temTabela } from "./interno";
import { marcarProgramasUsados } from "./limpeza";
import { CATEGORIAS_DE_PROGRAMA, categoriaDoPrograma } from "./programa";
import { diaDeBrasilia } from "./uso";

export interface Conexao {
  /** O `client_id` do programa. É o que a tela devolve em POST /conta/desconectar. */
  readonly id: string;
  /** Nome com que o programa se registrou, limpo e cortado. Vazio quando ele não declarou nenhum. */
  readonly nome: string;
  /** Dia da autorização, "AAAA-MM-DD" no dia de Brasília. */
  readonly desde: string;
  /**
   * Dia em que o programa buscou ou renovou o acesso pela última vez, "AAAA-MM-DD" no dia
   * de Brasília; `null` se ele não tem token guardado. Não é o dia da última consulta: a
   * contagem de uso guarda o rótulo que o conector deu ao programa, não o `client_id`, e
   * não dá para casar uma coisa com a outra. Como o acesso vale uma hora e só é renovado
   * quando o programa vai consultar, o dia da última renovação é o dia do último uso ou
   * fica muito perto dele.
   */
  readonly ultimoUso: string | null;
}

/** O nome é autodeclarado no registro do programa: vale como texto de terceiro, curto e sem truques. */
export const MAX_NOME = 60;

/**
 * Tira do nome o que serve para enganar na tela: caracteres de controle, os que invertem
 * a direção do texto e os invisíveis. Junta os espaços e corta no limite, sem partir um
 * caractere ao meio. O HTML é escapado em paginas.ts; aqui não.
 */
export function nomeLimpo(nome: unknown): string {
  if (typeof nome !== "string") return "";
  const limpo = nome
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letras = [...limpo];
  if (letras.length <= MAX_NOME) return limpo;
  // Cortado, o nome termina em reticências, para não parecer que foi escrito assim. O
  // sinal conta no limite: o resultado nunca passa de MAX_NOME.
  return `${letras.slice(0, MAX_NOME - 1).join("").trim()}…`;
}

export function prepararConexoes(banco: Database): void {
  banco.run(`CREATE TABLE IF NOT EXISTS desconexoes_por_dia (
    dia TEXT NOT NULL,
    programa TEXT NOT NULL,
    quantas INTEGER NOT NULL,
    PRIMARY KEY (dia, programa)
  )`);
  marcarInicioDosRastros(banco, diaDeBrasilia(new Date()));
  recategorizarDesconexoes(banco);
}

/**
 * Acerta o que já estava gravado com rótulo fora do vocabulário (a primeira versão deste
 * contador guardava o nome declarado pelo programa): cada linha assim soma na categoria
 * do rótulo — `outros`, quando ele não é de um assistente conhecido — e sai. O texto
 * antigo não fica em lugar nenhum. Roda na subida; sem linha a acertar, não grava nada.
 * Devolve quantas linhas acertou.
 */
export function recategorizarDesconexoes(banco: Database): number {
  const marcas = CATEGORIAS_DE_PROGRAMA.map(() => "?").join(", ");
  const fora = banco
    .query<{ dia: string; programa: string; quantas: number }, string[]>(`SELECT dia, programa, quantas FROM desconexoes_por_dia WHERE programa NOT IN (${marcas})`)
    .all(...CATEGORIAS_DE_PROGRAMA);
  if (fora.length === 0) return 0;
  banco.transaction(() => {
    for (const linha of fora) {
      banco.run(
        `INSERT INTO desconexoes_por_dia (dia, programa, quantas) VALUES (?, ?, ?)
         ON CONFLICT (dia, programa) DO UPDATE SET quantas = quantas + excluded.quantas`,
        [linha.dia, categoriaDoPrograma(linha.programa), linha.quantas],
      );
      banco.run("DELETE FROM desconexoes_por_dia WHERE dia = ? AND programa = ?", [linha.dia, linha.programa]);
    }
  })();
  return fora.length;
}

/** A biblioteca grava data como texto ISO; por garantia, aceita também o número em milissegundos. */
function dia(valor: unknown): string | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const data = new Date(typeof valor === "number" || typeof valor === "string" ? valor : String(valor));
  return Number.isNaN(data.getTime()) ? null : diaDeBrasilia(data);
}

/**
 * Um item por `client_id`: dois registros com o mesmo nome são duas conexões. Entra o
 * programa que tem a autorização da pessoa e também o que só tem token de renovação
 * (autorização removida por outro caminho): enquanto ele puder renovar, está conectado,
 * e a pessoa precisa vê-lo para poder desconectar.
 */
export function conexoesDaPessoa(banco: Database, userId: string): Conexao[] {
  const linhas = banco
    .query<{ id: string; nome: string | null; desde: string | number | null; ultimo: string | number | null }, [string, string, string]>(
      `SELECT v.clientId AS id, k.name AS nome, MIN(v.quando) AS desde,
              (SELECT MAX(t.createdAt) FROM (
                 SELECT createdAt, clientId, userId FROM oauthRefreshToken
                 UNION ALL
                 SELECT createdAt, clientId, userId FROM oauthAccessToken
               ) t WHERE t.userId = ?1 AND t.clientId = v.clientId) AS ultimo
         FROM (
           SELECT clientId, createdAt AS quando FROM oauthConsent WHERE userId = ?2
           UNION ALL
           SELECT clientId, createdAt AS quando FROM oauthRefreshToken WHERE userId = ?3 AND revoked IS NULL
         ) v
         LEFT JOIN oauthClient k ON k.clientId = v.clientId
        GROUP BY v.clientId
        ORDER BY desde, v.clientId`,
    )
    .all(userId, userId, userId);
  return linhas.map((linha) => ({
    id: linha.id,
    nome: nomeLimpo(linha.nome),
    desde: dia(linha.desde) ?? diaDeBrasilia(new Date()),
    ultimoUso: dia(linha.ultimo),
  }));
}

/**
 * Desfaz a conexão de uma pessoa com um programa: sai a autorização, saem os tokens de
 * renovação e de acesso guardados e sai o código de autorização ainda não trocado. Só o
 * que é daquela pessoa naquele programa: outra pessoa que usa o mesmo programa não é
 * afetada, e o registro do programa fica. Devolve se havia o que remover; se havia, o
 * contador do dia para aquele programa sobe um, na mesma transação.
 */
export function desconectar(banco: Database, userId: string, clientId: string, agora: Date = new Date()): boolean {
  let removidas = 0;
  banco.transaction(() => {
    // O registro do programa fica anotado como já usado, sem a pessoa: o assistente o
    // guarda e o reusa ao reconectar, e a limpeza não pode tirá-lo (ver limpeza.ts).
    marcarProgramasUsados(banco, agora.getTime());
    // O token de acesso sai antes do de renovação, de que ele depende.
    for (const tabela of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) {
      removidas += banco.run(`DELETE FROM ${tabela} WHERE userId = ? AND clientId = ?`, [userId, clientId]).changes;
    }
    // Código de autorização pendente (vale dez minutos): guardado na tabela de verificação,
    // com a pessoa e o pedido dentro do valor. Sem tirá-lo, o programa ainda o trocaria
    // por tokens depois de desconectado.
    const pendentes = banco
      .query<{ id: string; value: string }, [string]>("SELECT id, value FROM verification WHERE instr(value, ?) > 0")
      .all(`"${userId}"`);
    for (const pendente of pendentes) {
      let valor: { type?: unknown; userId?: unknown; query?: { client_id?: unknown } } | null = null;
      try {
        valor = JSON.parse(pendente.value);
      } catch {
        continue;
      }
      if (valor?.type !== "authorization_code" || valor.userId !== userId || valor.query?.client_id !== clientId) continue;
      removidas += banco.run("DELETE FROM verification WHERE id = ?", [pendente.id]).changes;
    }
    if (removidas > 0 && temTabela(banco, "desconexoes_por_dia")) {
      const registro = banco.query<{ name: string | null }, [string]>("SELECT name FROM oauthClient WHERE clientId = ?").get(clientId);
      banco.run(
        `INSERT INTO desconexoes_por_dia (dia, programa, quantas) VALUES (?, ?, 1)
         ON CONFLICT (dia, programa) DO UPDATE SET quantas = quantas + 1`,
        [diaDeBrasilia(agora), categoriaDoPrograma(nomeLimpo(registro?.name))],
      );
    }
  })();
  return removidas > 0;
}
