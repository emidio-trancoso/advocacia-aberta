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

  test("guarda por conta o instante do primeiro lote com uso e o do último, e nada por consulta", () => {
    const b = banco();
    const t0 = Date.parse("2027-01-02T15:00:00Z");
    const instantes = () => b.query("SELECT user_id, primeiro, ultimo FROM uso_instante ORDER BY user_id").all();
    somarUso(b, [linha("ana", "2027-01-02", "buscar_sumula", 3), linha("ana", "2027-01-02", "buscar_tese", 1)], "lote-0001", t0);
    expect(instantes()).toEqual([{ user_id: "ana", primeiro: t0, ultimo: t0 }]);
    somarUso(b, [linha("ana", "2027-01-02", "buscar_sumula", 1), linha("bia", "2027-01-02", "buscar_sumula", 1)], "lote-0002", t0 + 120_000);
    expect(instantes()).toEqual([
      { user_id: "ana", primeiro: t0, ultimo: t0 + 120_000 },
      { user_id: "bia", primeiro: t0 + 120_000, ultimo: t0 + 120_000 },
    ]);
    // Lote que chega com o relógio atrasado não puxa o último para trás.
    somarUso(b, [linha("ana", "2027-01-02", "buscar_sumula", 1)], "lote-0003", t0 + 60_000);
    expect((instantes() as { ultimo: number }[])[0]!.ultimo).toBe(t0 + 120_000);
    expect((b.query("PRAGMA table_info(uso_instante)").all() as { name: string }[]).map((c) => c.name)).toEqual(["user_id", "primeiro", "ultimo"]);
  });

  test("lote repetido, linha recusada, conta que não existe e lote vazio não mexem nos instantes", () => {
    const b = banco();
    const t0 = Date.parse("2027-01-02T15:00:00Z");
    const linhas = [linha("ana", "2027-01-02", "buscar_sumula", 3)];
    somarUso(b, linhas, "lote-0001", t0);
    expect(somarUso(b, linhas, "lote-0001", t0 + 500_000).repetido).toBe(true);
    somarUso(b, [linha("ana", "2027-99-99", "buscar_sumula", 1), linha("foi", "2027-01-02", "buscar_sumula", 1)], "lote-0002", t0 + 600_000);
    somarUso(b, [], "lote-0003", t0 + 700_000);
    expect(b.query("SELECT user_id, primeiro, ultimo FROM uso_instante").all()).toEqual([{ user_id: "ana", primeiro: t0, ultimo: t0 }]);
  });

  test("conta que já tinha uso antes de os instantes existirem: o primeiro fica vazio, não é inventado", () => {
    const b = banco();
    // Como ficou o banco antes desta versão: uso somado, nenhum instante.
    b.run("INSERT INTO uso VALUES ('ana', '2026-12-01', 'buscar_sumula', 'Claude', 5)");
    const t0 = Date.parse("2027-01-02T15:00:00Z");
    somarUso(b, [linha("ana", "2027-01-02", "buscar_sumula", 1), linha("bia", "2027-01-02", "buscar_sumula", 1)], "lote-0001", t0);
    somarUso(b, [linha("ana", "2027-01-03", "buscar_sumula", 1)], "lote-0002", t0 + 86_400_000);
    expect(b.query("SELECT user_id, primeiro, ultimo FROM uso_instante ORDER BY user_id").all()).toEqual([
      { user_id: "ana", primeiro: null, ultimo: t0 + 86_400_000 },
      { user_id: "bia", primeiro: t0, ultimo: t0 },
    ]);
  });
});
