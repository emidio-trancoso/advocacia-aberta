import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apagarAntigas, conferirCopia, copiarBanco, diaDe } from "./copia";

let raiz = "";
let origem = "";
let pasta = "";
const abertos: Database[] = [];

// Um banco como o do serviço: em WAL e com a conexão aberta enquanto a cópia é feita.
function bancoEmUso(): Database {
  const b = new Database(origem, { create: true });
  b.run("PRAGMA journal_mode = WAL");
  b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
  b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test')");
  abertos.push(b);
  return b;
}
const contas = (arquivo: string): string[] => {
  const b = new Database(arquivo, { readonly: true });
  try {
    return (b.query("SELECT id FROM user ORDER BY id").all() as { id: string }[]).map((l) => l.id);
  } finally {
    b.close();
  }
};

beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), "copia-conta-"));
  origem = join(raiz, "conta.sqlite");
  pasta = join(raiz, "copias");
});
afterEach(() => {
  for (const b of abertos.splice(0)) b.close();
  rmSync(raiz, { recursive: true, force: true });
});

describe("cópia do banco das contas", () => {
  test("copia com o banco em uso, e a cópia abre com as contas dentro", () => {
    const b = bancoEmUso();
    // Esta conta ainda está só no WAL: a cópia tem de trazê-la.
    b.run("INSERT INTO user VALUES ('bia', 'bia@exemplo.test')");
    const { arquivo, apagadas } = copiarBanco(origem, pasta, 14, new Date(2027, 0, 2, 3, 30));
    expect(arquivo).toBe(join(pasta, "conta-2027-01-02.sqlite"));
    expect(apagadas).toEqual([]);
    expect(contas(arquivo)).toEqual(["ana", "bia"]);
    expect(readdirSync(pasta)).toEqual(["conta-2027-01-02.sqlite"]);
    // O banco em uso segue aceitando escrita depois da cópia.
    b.run("INSERT INTO user VALUES ('caio', 'caio@exemplo.test')");
    expect(contas(arquivo)).toEqual(["ana", "bia"]);
  });

  test("a pasta fica só para o dono, e o arquivo também", () => {
    bancoEmUso();
    const { arquivo } = copiarBanco(origem, pasta);
    expect(statSync(pasta).mode & 0o777).toBe(0o700);
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
  });

  test("segunda cópia no mesmo dia troca a primeira, e sobra de rodada interrompida não atrapalha", () => {
    const b = bancoEmUso();
    const dia = new Date(2027, 0, 2);
    copiarBanco(origem, pasta, 14, dia);
    b.run("INSERT INTO user VALUES ('bia', 'bia@exemplo.test')");
    writeFileSync(join(pasta, "conta-2027-01-02.sqlite.parcial"), "sobra");
    const { arquivo } = copiarBanco(origem, pasta, 14, dia);
    expect(contas(arquivo)).toEqual(["ana", "bia"]);
    expect(readdirSync(pasta)).toEqual(["conta-2027-01-02.sqlite"]);
  });

  test("apaga o que passou da guarda e não toca no que não é cópia", () => {
    bancoEmUso();
    const nomes = ["conta-2026-12-19.sqlite", "conta-2026-12-20.sqlite", "conta-2026-12-21.sqlite", "conta-2027-01-01.sqlite", "anotacao.txt", "conta-antiga.sqlite"];
    copiarBanco(origem, pasta, 14, new Date(2027, 0, 1));
    for (const nome of nomes) writeFileSync(join(pasta, nome), "x");
    const { apagadas } = copiarBanco(origem, pasta, 14, new Date(2027, 0, 2));
    // Guarda de 14 dias em 02/01: ficam de 20/12 a 02/01.
    expect(apagadas).toEqual(["conta-2026-12-19.sqlite"]);
    expect(readdirSync(pasta).sort()).toEqual(["anotacao.txt", "conta-2026-12-20.sqlite", "conta-2026-12-21.sqlite", "conta-2027-01-01.sqlite", "conta-2027-01-02.sqlite", "conta-antiga.sqlite"]);
    expect(apagarAntigas(pasta, 1, new Date(2027, 0, 2))).toEqual(["conta-2026-12-20.sqlite", "conta-2026-12-21.sqlite", "conta-2027-01-01.sqlite"]);
  });

  test("banco sem a tabela das contas: falha, não deixa arquivo e não apaga as cópias antigas", () => {
    const b = new Database(origem, { create: true });
    b.run("CREATE TABLE outra (id TEXT)");
    abertos.push(b);
    copiarBancoDeOutroDia();
    expect(() => copiarBanco(origem, pasta, 1, new Date(2027, 0, 2))).toThrow("tabela das contas");
    expect(readdirSync(pasta)).toEqual(["conta-2026-12-01.sqlite"]);
  });

  test("banco que não existe: falha sem criar um vazio no lugar", () => {
    expect(() => copiarBanco(origem, pasta)).toThrow("o banco não existe");
    expect(existsSync(origem)).toBe(false);
  });

  test("conferir recusa arquivo que não é um banco", () => {
    bancoEmUso();
    const { arquivo } = copiarBanco(origem, pasta);
    expect(() => conferirCopia(arquivo)).not.toThrow();
    const lixo = join(raiz, "lixo.sqlite");
    writeFileSync(lixo, "isto não é um banco SQLite, é só um texto comprido o bastante para ter cabeçalho. ".repeat(20));
    expect(() => conferirCopia(lixo)).toThrow();
    expect(() => conferirCopia(join(raiz, "nao-existe.sqlite"))).toThrow("a cópia não existe");
  });

  test("o dia sai no relógio da máquina, com zeros", () => {
    expect(diaDe(new Date(2027, 2, 5, 23, 59))).toBe("2027-03-05");
  });
});

// Uma cópia antiga, já fora da guarda, para conferir que a falha não a leva embora.
function copiarBancoDeOutroDia(): void {
  const bom = join(raiz, "bom.sqlite");
  const b = new Database(bom, { create: true });
  b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
  b.close();
  copiarBanco(bom, pasta, 14, new Date(2026, 11, 1));
}
