/**
 * Apagar a conta: tudo o que este serviço guarda de uma pessoa.
 *
 * Sai a pessoa e, com ela, as sessões, o vínculo com o Google, os aceites, o uso e as
 * autorizações e tokens dos programas que ela conectou. As tabelas são achadas pelo
 * próprio banco: toda tabela com uma coluna que aponta a pessoa entra, inclusive as que
 * a biblioteca de login criar numa versão futura.
 *
 * O que não está aqui e por isso não é apagado: o token de acesso que um programa já
 * recebeu vale até uma hora no conector (não há como renová-lo depois disto), e a soma
 * diária antiga no registro do conector fica com o identificador da conta, sem e-mail,
 * até o prazo de guarda do registro.
 */

import type { Database } from "bun:sqlite";

const COLUNAS_DA_PESSOA = new Set(["userId", "user_id"]);

export function apagarConta(banco: Database, userId: string): { apagou: boolean; tabelas: string[] } {
  const pessoa = banco.query<{ email: string }, [string]>("SELECT email FROM user WHERE id = ?").get(userId);
  if (!pessoa) return { apagou: false, tabelas: [] };
  const mexidas: string[] = [];
  banco.transaction(() => {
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
    // Código de entrada por e-mail ainda não usado: a chave dele leva o e-mail.
    const temVerificacao = tabelas.some((t) => t.name === "verification");
    if (temVerificacao) {
      const feito = banco.run("DELETE FROM verification WHERE instr(identifier, ?) > 0", [pessoa.email]);
      if (feito.changes > 0) mexidas.push("verification");
    }
    banco.run("DELETE FROM user WHERE id = ?", [userId]);
    mexidas.push("user");
  })();
  return { apagou: true, tabelas: mexidas };
}
