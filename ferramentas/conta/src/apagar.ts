/**
 * Apagar a conta: tudo o que este serviço guarda de uma pessoa.
 *
 * Sai a pessoa e, com ela, as sessões, o vínculo com o Google, os aceites, o uso e as
 * autorizações e tokens dos programas que ela conectou. As tabelas são achadas pelo
 * próprio banco: toda tabela com uma coluna que aponta a pessoa entra, inclusive as que
 * a biblioteca de login criar numa versão futura.
 *
 * O que não está aqui e por isso não é apagado: o token de acesso que um programa já
 * recebeu não pode ser renovado, e o conector o recusa assim que pergunta pelas contas
 * apagadas (a cada dois minutos e ao subir); e a soma
 * diária antiga no registro do conector fica com o identificador da conta, sem e-mail,
 * até o prazo de guarda do registro.
 *
 * O que fica depois de apagar, sem nada que identifique a pessoa:
 *
 * - `apagadas_por_dia`: um contador por dia de Brasília (dia → quantas contas foram
 *   apagadas). Não tem identificador, e-mail nem hora: é o que permite ao relatório das
 *   contas dizer quantas saíram.
 * - se o e-mail constava de uma lista já exportada, uma retirada pendente com o resumo do
 *   e-mail, por 180 dias (ver retirada.ts).
 */

import type { Database } from "bun:sqlite";
import { marcarInicioDosRastros, temTabela } from "./interno";
import { anotarRetiradaDeQuemApagou } from "./retirada";
import { diaDeBrasilia } from "./uso";
import { marcarProgramasUsados } from "./limpeza";

const COLUNAS_DA_PESSOA = new Set(["userId", "user_id"]);

/** Por quanto tempo o identificador de uma conta apagada fica guardado: a vida do token de acesso e uma folga. */
const GUARDA_DA_APAGADA_MS = 65 * 60 * 1000;

/**
 * Lista curta das contas apagadas há pouco. Guarda só o identificador interno, sem e-mail
 * nem nome, e só pelo tempo em que um token de acesso antigo ainda passaria no conector:
 * é por ela que o conector sabe recusar esse token. Depois disso a linha sai.
 */
export function prepararApagadas(banco: Database): void {
  banco.run("CREATE TABLE IF NOT EXISTS conta_apagada (id TEXT PRIMARY KEY, quando INTEGER NOT NULL)");
  banco.run("CREATE TABLE IF NOT EXISTS apagadas_por_dia (dia TEXT PRIMARY KEY, quantas INTEGER NOT NULL)");
  marcarInicioDosRastros(banco, diaDeBrasilia(new Date()));
}

export function apagadasRecentes(banco: Database, agora: number = Date.now()): string[] {
  banco.run("DELETE FROM conta_apagada WHERE quando < ?", [agora - GUARDA_DA_APAGADA_MS]);
  return banco.query<{ id: string }, []>("SELECT id FROM conta_apagada").all().map((l) => l.id);
}

/** Apagar a conta pede login feito há menos que isto. */
export const LOGIN_RECENTE_MS = 15 * 60 * 1000;

/**
 * Se a sessão nasceu de um login recente. O instante é o da criação da sessão: a
 * biblioteca cria uma sessão nova a cada login e, ao renovar a validade de uma que já
 * existe, muda só o vencimento e a data de atualização. É o mesmo campo que ela própria
 * usa para decidir se uma sessão é recente. Sem data legível, não é recente.
 */
export function loginRecente(criadaEm: unknown, agora: number = Date.now()): boolean {
  if (criadaEm === null || criadaEm === undefined || criadaEm === "") return false;
  const quando = criadaEm instanceof Date ? criadaEm.getTime() : new Date(typeof criadaEm === "number" || typeof criadaEm === "string" ? criadaEm : Number.NaN).getTime();
  return Number.isFinite(quando) && agora - quando < LOGIN_RECENTE_MS;
}

export function apagarConta(banco: Database, userId: string, agora: number = Date.now()): { apagou: boolean; tabelas: string[] } {
  const pessoa = banco.query<{ email: string }, [string]>("SELECT email FROM user WHERE id = ?").get(userId);
  if (!pessoa) return { apagou: false, tabelas: [] };
  const mexidas: string[] = [];
  banco.transaction(() => {
    // Antes de o e-mail sair: se ele estava numa lista já exportada, fica a retirada pendente.
    anotarRetiradaDeQuemApagou(banco, pessoa.email, agora);
    // Os assistentes que a pessoa conectou ficam anotados como já usados, sem ela: cada
    // um guarda o próprio registro e o reusa se ela voltar (ver limpeza.ts).
    marcarProgramasUsados(banco, agora);
    const tabelas = banco.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    for (const { name } of tabelas) {
      if (name === "user") continue;
      const colunas = banco.query<{ name: string }, []>(`PRAGMA table_info("${name.replaceAll('"', '""')}")`).all();
      for (const coluna of colunas) {
        if (!COLUNAS_DA_PESSOA.has(coluna.name)) continue;
        const feito = banco.run(`DELETE FROM "${name.replaceAll('"', '""')}" WHERE "${coluna.name}" = ?`, [userId]);
        if (feito.changes > 0) mexidas.push(name);
      }
    }
    // Pendências na tabela de verificação. O código de entrada por e-mail tem por chave
    // "<tipo>-<e-mail>": a comparação é pelo fim exato, para não levar junto o código de
    // quem tem um e-mail que contém este. O código de autorização de um programa guarda
    // o identificador da pessoa dentro do valor.
    const verificacao = tabelas.some((t) => t.name === "verification")
      ? banco.query<{ name: string }, []>('PRAGMA table_info("verification")').all().map((c) => c.name)
      : [];
    if (verificacao.includes("identifier")) {
      const fim = `-${pessoa.email}`;
      const comValor = verificacao.includes("value");
      const sql =
        "DELETE FROM verification WHERE identifier = ?1 OR substr(identifier, -length(?2)) = ?2" +
        (comValor ? " OR instr(value, ?3) > 0" : "");
      const feito = comValor ? banco.run(sql, [pessoa.email, fim, `"${userId}"`]) : banco.run(sql, [pessoa.email, fim]);
      if (feito.changes > 0) mexidas.push("verification");
    }
    banco.run("DELETE FROM user WHERE id = ?", [userId]);
    mexidas.push("user");
    if (tabelas.some((t) => t.name === "conta_apagada")) {
      banco.run("INSERT OR REPLACE INTO conta_apagada (id, quando) VALUES (?, ?)", [userId, agora]);
    }
    // O contador do dia sobe na mesma transação: ou a conta sai e conta, ou nenhum dos dois.
    if (temTabela(banco, "apagadas_por_dia")) {
      banco.run(
        "INSERT INTO apagadas_por_dia (dia, quantas) VALUES (?, 1) ON CONFLICT (dia) DO UPDATE SET quantas = quantas + 1",
        [diaDeBrasilia(new Date(agora))],
      );
    }
  })();
  return { apagou: true, tabelas: mexidas };
}
