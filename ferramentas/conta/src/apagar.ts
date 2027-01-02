/**
 * Apagar a conta: tudo o que este serviço guarda de uma pessoa.
 *
 * Sai a pessoa e, com ela, as sessões, o vínculo com o Google, os aceites, o uso e as
 * autorizações e tokens dos programas que ela conectou. As tabelas são achadas pelo
 * próprio banco: toda tabela com uma coluna que aponta a pessoa entra, inclusive as que
 * a biblioteca de login criar numa versão futura.
 *
 * O que não está aqui e por isso não é apagado: o token de acesso que um programa já
 * recebeu não pode ser renovado, e o conector o recusa depois que a primeira remessa de
 * uso dele volta sem dono (até dois minutos depois da primeira consulta); e a soma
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
  })();
  return { apagou: true, tabelas: mexidas };
}
