import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { prepararAceites, registrarAceites } from "./aceites";
import { emCsv, listarContas } from "./lista-de-contas";

function bancoDeTeste(): Database {
  const banco = new Database(":memory:");
  banco.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER, createdAt TEXT)");
  banco.run(`INSERT INTO user VALUES
    ('a', 'ana@exemplo.test', 'Ana, a primeira', 1, '2027-01-02T10:00:00.000Z'),
    ('b', 'bia@exemplo.test', NULL, 1, '2027-01-02T11:00:00.000Z'),
    ('c', 'caio@exemplo.test', 'Caio', 0, '2027-01-02T12:00:00.000Z')`);
  prepararAceites(banco);
  registrarAceites(banco, "a", { boletim: true, contato_apolus: true }, new Date("2027-01-02T10:01:00Z"));
  registrarAceites(banco, "b", { boletim: true, contato_apolus: true }, new Date("2027-01-02T11:01:00Z"));
  // A Bia voltou atrás no contato: sai da lista que vai para a Apolus.
  registrarAceites(banco, "b", { boletim: true, contato_apolus: false }, new Date("2027-01-03T09:00:00Z"));
  return banco;
}

test("a lista inteira traz todo mundo, com o aceite em vigor de cada um", () => {
  const contas = listarContas(bancoDeTeste());
  expect(contas.map((c) => c.email)).toEqual(["ana@exemplo.test", "bia@exemplo.test", "caio@exemplo.test"]);
  expect(contas[1]).toMatchObject({ boletim: "2027-01-02T11:01:00.000Z", contato_apolus: "" });
  expect(contas[2]).toMatchObject({ emailConfirmado: false, boletim: "", contato_apolus: "" });
});

test("a lista de contato só traz quem aceitou e não voltou atrás", () => {
  const banco = bancoDeTeste();
  expect(listarContas(banco, "contato_apolus").map((c) => c.email)).toEqual(["ana@exemplo.test"]);
  expect(listarContas(banco, "boletim").map((c) => c.email)).toEqual(["ana@exemplo.test", "bia@exemplo.test"]);
});

test("o CSV protege a vírgula do nome", () => {
  const linhas = emCsv(listarContas(bancoDeTeste(), "contato_apolus")).split("\n");
  expect(linhas[0]).toBe("email,nome,email_confirmado,cadastro,boletim_aceito_em,contato_apolus_aceito_em");
  expect(linhas[1]).toBe('ana@exemplo.test,"Ana, a primeira",sim,2027-01-02T10:00:00.000Z,2027-01-02T10:01:00.000Z,2027-01-02T10:01:00.000Z');
});
