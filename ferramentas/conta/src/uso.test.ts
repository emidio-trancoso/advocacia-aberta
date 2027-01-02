import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { prepararUso, registrarUso, resumoDoUso, somarUso } from "./uso";

function banco(): Database {
  const b = new Database(":memory:");
  b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
  b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test'), ('bia', 'bia@exemplo.test')");
  prepararUso(b);
  return b;
}
const linha = (conta: string, dia: string, ferramenta: string, chamadas: number, programa = "Claude") => ({ conta, dia, ferramenta, programa, chamadas });

describe("uso por conta", () => {
  test("conta sem uso", () => {
    expect(resumoDoUso(banco(), "ana")).toEqual({ total: 0, dias: 0, desde: null, ultimoDia: null, ultimos30: 0, porFerramenta: [] });
  });

  test("lotes repetidos somam no mesmo dia; o resumo bate com o detalhe", () => {
    const b = banco();
    expect(registrarUso(b, [linha("ana", "2026-11-20", "buscar_sumula", 3), linha("ana", "2027-01-02", "buscar_sumula", 2), linha("ana", "2027-01-02", "buscar_tese", 5, "Codex")])).toBe(3);
    expect(registrarUso(b, [linha("ana", "2027-01-02", "buscar_sumula", 4), linha("bia", "2027-01-02", "buscar_sumula", 9)])).toBe(2);
    const resumo = resumoDoUso(b, "ana", new Date("2027-01-02T15:00:00Z"));
    expect(resumo).toEqual({
      total: 14,
      dias: 2,
      desde: "2026-11-20",
      ultimoDia: "2027-01-02",
      ultimos30: 11,
      porFerramenta: [{ nome: "buscar_sumula", chamadas: 9 }, { nome: "buscar_tese", chamadas: 5 }],
    });
    expect(resumo.porFerramenta.reduce((s, f) => s + f.chamadas, 0)).toBe(resumo.total);
  });

  test("os últimos 30 dias contam hoje e os 29 anteriores, no dia de Brasília", () => {
    const b = banco();
    registrarUso(b, [linha("ana", "2026-12-04", "buscar_sumula", 1), linha("ana", "2026-12-03", "buscar_sumula", 10)]);
    // 01:00 UTC de 03/01 ainda é 02/01 em Brasília: a janela começa em 04/12.
    expect(resumoDoUso(b, "ana", new Date("2027-01-03T01:00:00Z")).ultimos30).toBe(1);
  });

  test("linha malformada, ferramenta fora do formato e conta que não existe são ignoradas", () => {
    const b = banco();
    const entraram = registrarUso(b, [
      linha("ana", "2027-01-02", "buscar_sumula", 1),
      linha("fantasma", "2027-01-02", "buscar_sumula", 1),
      linha("ana", "02/01/2027", "buscar_sumula", 1),
      linha("ana", "2027-01-02", "usucapião em área rural", 1),
      linha("ana", "2027-01-02", "buscar_sumula", -3),
      linha("ana", "2027-01-02", "buscar_sumula", 1.5),
      { conta: "ana" },
      null,
    ]);
    expect(entraram).toBe(1);
    expect(resumoDoUso(b, "ana").total).toBe(1);
    expect(registrarUso(b, "não é lista")).toBe(0);
  });

  test("o lote diz quais contas não existem, sem repetir", () => {
    const b = new Database(":memory:");
    b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
    b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test')");
    prepararUso(b);
    const linha = (conta: string, ferramenta: string) => ({ conta, dia: "2027-01-02", ferramenta, programa: "Claude", chamadas: 1 });
    const resultado = somarUso(b, [linha("ana", "buscar_sumula"), linha("foi", "buscar_sumula"), linha("foi", "buscar_tese")]);
    expect(resultado).toMatchObject({ entraram: 1, desconhecidas: ["foi"], recusadas: 0, repetido: false });
  });

  test("dia que não existe e linha com chamadas demais não entram; nome de programa comprido é cortado", () => {
    const b = new Database(":memory:");
    b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
    b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test')");
    prepararUso(b);
    const linha = (dia: string, chamadas: number, programa = "Claude") => ({ conta: "ana", dia, ferramenta: "buscar_sumula", programa, chamadas });
    expect(somarUso(b, [linha("2027-99-99", 1), linha("2027-02-30", 1), linha("2027-01-02", 20_001)]).entraram).toBe(0);
    expect(somarUso(b, [linha("2027-01-02", 2, "p".repeat(200))]).entraram).toBe(1);
    expect((b.query("SELECT length(programa) AS n FROM uso").get() as { n: number }).n).toBe(60);
  });

  test("lote repetido não soma de novo; lote vazio não deixa marca", () => {
    const b = new Database(":memory:");
    b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
    b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test')");
    prepararUso(b);
    const linhas = [{ conta: "ana", dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 3 }, { conta: "foi", dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 1 }];
    expect(somarUso(b, linhas, "lote-0001")).toMatchObject({ entraram: 1, repetido: false, desconhecidas: ["foi"] });
    expect(somarUso(b, linhas, "lote-0001")).toMatchObject({ entraram: 0, repetido: true, desconhecidas: ["foi"] });
    expect(somarUso(b, linhas, "lote-0002")).toMatchObject({ entraram: 1, repetido: false });
    expect(resumoDoUso(b, "ana").total).toBe(6);
    somarUso(b, [], "lote-vazio");
    expect((b.query("SELECT COUNT(*) AS n FROM uso_lote").get() as { n: number }).n).toBe(2);
  });
});
