import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { prepararAceites, registrarAceites } from "./aceites";
import { apagadasRecentes, apagarConta, LOGIN_RECENTE_MS, loginRecente, prepararApagadas } from "./apagar";
import { prepararEntrada, registrarEntrada } from "./entrada";
import { paginaConta } from "./paginas";
import { anotarExportados, prepararRetirada, resumoDoEmail, segredoDosResumos } from "./retirada";
import { prepararUso, registrarUso, resumoDoUso } from "./uso";

function banco(): Database {
  const b = new Database(":memory:");
  b.run("PRAGMA foreign_keys = ON");
  b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
  b.run("CREATE TABLE session (id TEXT PRIMARY KEY, userId TEXT REFERENCES user(id))");
  b.run("CREATE TABLE account (id TEXT PRIMARY KEY, userId TEXT REFERENCES user(id), providerId TEXT)");
  b.run("CREATE TABLE oauthRefreshToken (id TEXT PRIMARY KEY, userId TEXT, clientId TEXT)");
  b.run("CREATE TABLE oauthConsent (id TEXT PRIMARY KEY, userId TEXT, clientId TEXT)");
  b.run("CREATE TABLE oauthClient (id TEXT PRIMARY KEY, clientId TEXT, userId TEXT, name TEXT)");
  b.run("CREATE TABLE verification (id TEXT PRIMARY KEY, identifier TEXT, value TEXT)");
  b.run("CREATE TABLE tabela_futura (id TEXT PRIMARY KEY, user_id TEXT, coisa TEXT)");
  prepararAceites(b);
  prepararUso(b);
  prepararApagadas(b);
  prepararEntrada(b);
  prepararRetirada(b);
  for (const [id, email] of [["ana", "ana@exemplo.test"], ["bia", "bia@exemplo.test"]] as const) {
    b.run("INSERT INTO user VALUES (?, ?)", [id, email]);
    b.run("INSERT INTO session VALUES (?, ?)", [`s-${id}`, id]);
    b.run("INSERT INTO account VALUES (?, ?, 'google')", [`a-${id}`, id]);
    b.run("INSERT INTO oauthRefreshToken VALUES (?, ?, 'claude')", [`r-${id}`, id]);
    b.run("INSERT INTO oauthConsent VALUES (?, ?, 'claude')", [`c-${id}`, id]);
    b.run("INSERT INTO verification VALUES (?, ?, '123456')", [`v-${id}`, `sign-in-otp-${email}`]);
    b.run("INSERT INTO tabela_futura VALUES (?, ?, 'x')", [`t-${id}`, id]);
    registrarAceites(b, id, { boletim: true, contato_apolus: true });
    registrarEntrada(b, id, "codigo_por_email");
    registrarUso(b, [{ conta: id, dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 7 }]);
  }
  b.run("INSERT INTO oauthClient VALUES ('k', 'claude', NULL, 'Claude')");
  return b;
}
const conta = (b: Database, tabela: string, coluna: string, id: string) =>
  (b.query(`SELECT COUNT(*) AS n FROM ${tabela} WHERE ${coluna} = ?`).get(id) as { n: number }).n;

describe("apagar a conta", () => {
  test("sai tudo o que é da pessoa, e só dela", () => {
    const b = banco();
    const { apagou, tabelas } = apagarConta(b, "ana");
    expect(apagou).toBe(true);
    expect(tabelas.sort()).toEqual(["account", "aceite", "entrada_original", "oauthConsent", "oauthRefreshToken", "session", "tabela_futura", "user", "uso", "uso_instante", "verification"]);
    for (const [tabela, coluna] of [["session", "userId"], ["account", "userId"], ["oauthRefreshToken", "userId"], ["oauthConsent", "userId"], ["aceite", "user_id"], ["uso", "user_id"], ["uso_instante", "user_id"], ["entrada_original", "user_id"], ["tabela_futura", "user_id"], ["user", "id"]] as const) {
      expect(conta(b, tabela, coluna, "ana")).toBe(0);
      expect(conta(b, tabela, coluna, "bia")).toBeGreaterThan(0);
    }
    expect((b.query("SELECT COUNT(*) AS n FROM verification").get() as { n: number }).n).toBe(1);
    // O programa registrado não é da pessoa: fica.
    expect((b.query("SELECT COUNT(*) AS n FROM oauthClient").get() as { n: number }).n).toBe(1);
    expect(resumoDoUso(b, "bia").total).toBe(7);
  });

  test("uso que chega depois de apagar não é guardado", () => {
    const b = banco();
    apagarConta(b, "ana");
    expect(registrarUso(b, [{ conta: "ana", dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 3 }])).toBe(0);
    expect(resumoDoUso(b, "ana").total).toBe(0);
  });

  test("conta que não existe: nada acontece", () => {
    const b = banco();
    expect(apagarConta(b, "ninguem")).toEqual({ apagou: false, tabelas: [] });
    expect((b.query("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n).toBe(2);
  });

  test("pendências: sai o código de programa da pessoa e fica o código de quem tem e-mail parecido", () => {
    const b = banco();
    b.run("INSERT INTO user VALUES ('joana', 'joana@exemplo.test')");
    b.run("INSERT INTO verification VALUES ('v-joana', 'sign-in-otp-joana@exemplo.test', '654321')");
    b.run("INSERT INTO verification VALUES ('cod-ana', 'abc123', ?)", [JSON.stringify({ type: "authorization_code", userId: "ana", sessionId: "s-ana" })]);
    b.run("INSERT INTO verification VALUES ('cod-bia', 'def456', ?)", [JSON.stringify({ type: "authorization_code", userId: "bia" })]);
    apagarConta(b, "ana");
    const sobrou = (b.query("SELECT id FROM verification ORDER BY id").all() as { id: string }[]).map((l) => l.id);
    expect(sobrou).toEqual(["cod-bia", "v-bia", "v-joana"]);
  });

  test("a conta apagada fica na lista curta por pouco mais de uma hora, só com o identificador", () => {
    const b = banco();
    const t0 = Date.UTC(2027, 0, 2, 12, 0, 0);
    apagarConta(b, "ana", t0);
    expect(apagadasRecentes(b, t0 + 64 * 60 * 1000)).toEqual(["ana"]);
    expect((b.query("PRAGMA table_info(conta_apagada)").all() as { name: string }[]).map((c) => c.name)).toEqual(["id", "quando"]);
    expect(apagadasRecentes(b, t0 + 66 * 60 * 1000)).toEqual([]);
    expect((b.query("SELECT COUNT(*) AS n FROM conta_apagada").get() as { n: number }).n).toBe(0);
  });
});

describe("o que fica depois de apagar", () => {
  const MEIO_DIA = Date.UTC(2027, 0, 2, 15, 0, 0); // meio-dia em Brasília
  const porDia = (b: Database) => b.query("SELECT dia, quantas FROM apagadas_por_dia ORDER BY dia").all();

  test("o contador do dia sobe um por conta apagada, no dia de Brasília, e não guarda quem foi", () => {
    const b = banco();
    b.run("INSERT INTO user VALUES ('caio', 'caio@exemplo.test')");
    apagarConta(b, "ana", MEIO_DIA);
    apagarConta(b, "bia", MEIO_DIA + 3_600_000);
    // 01:30 UTC do dia 4 ainda é dia 3 em Brasília.
    apagarConta(b, "caio", Date.UTC(2027, 0, 4, 1, 30, 0));
    expect(porDia(b)).toEqual([{ dia: "2027-01-02", quantas: 2 }, { dia: "2027-01-03", quantas: 1 }]);
    expect((b.query("PRAGMA table_info(apagadas_por_dia)").all() as { name: string }[]).map((c) => c.name)).toEqual(["dia", "quantas"]);
    // O contador fica depois que a lista curta do conector esvazia.
    expect(apagadasRecentes(b, MEIO_DIA + 10 * 86_400_000)).toEqual([]);
    expect(porDia(b)).toHaveLength(2);
  });

  test("conta que não existe não conta; e o contador entra na mesma transação do apagar", () => {
    const b = banco();
    apagarConta(b, "ninguem", MEIO_DIA);
    expect(porDia(b)).toEqual([]);
    // Uma falha no meio desfaz tudo: a conta continua e o contador não sobe.
    b.run("CREATE TRIGGER falha BEFORE INSERT ON apagadas_por_dia BEGIN SELECT RAISE(ABORT, 'falha de teste'); END");
    expect(() => apagarConta(b, "ana", MEIO_DIA)).toThrow("falha de teste");
    expect(conta(b, "user", "id", "ana")).toBe(1);
    expect(conta(b, "aceite", "user_id", "ana")).toBeGreaterThan(0);
    expect(porDia(b)).toEqual([]);
  });

  test("quem estava numa lista exportada deixa a retirada pendente, sem e-mail; quem não estava não deixa nada", () => {
    const b = banco();
    anotarExportados(b, "boletim", ["ana@exemplo.test"], MEIO_DIA - 86_400_000);
    anotarExportados(b, "contato", ["Ana@Exemplo.test"], MEIO_DIA - 86_400_000);
    apagarConta(b, "ana", MEIO_DIA);
    apagarConta(b, "bia", MEIO_DIA);
    const resumo = resumoDoEmail(segredoDosResumos(b)!, "ana@exemplo.test");
    expect(b.query("SELECT resumo, lista, quando FROM retirada_pendente ORDER BY lista").all()).toEqual([
      { resumo, lista: "boletim", quando: MEIO_DIA },
      { resumo, lista: "contato", quando: MEIO_DIA },
    ]);
    // O resumo da exportação dela sai na mesma hora.
    expect((b.query("SELECT COUNT(*) AS n FROM exportacao_resumo").get() as { n: number }).n).toBe(0);
    // Em nenhuma tabela do banco sobra o e-mail ou o identificador de quem apagou, fora a lista curta do conector.
    for (const { name } of b.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('conta_apagada')").all()) {
      const tudo = JSON.stringify(b.query(`SELECT * FROM "${name}"`).all());
      expect(tudo).not.toContain("ana@exemplo.test");
      expect(tudo).not.toContain('"ana"');
    }
  });

  test("banco que ainda não tem as tabelas novas: apagar funciona como antes", () => {
    const b = new Database(":memory:");
    b.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT)");
    b.run("INSERT INTO user VALUES ('ana', 'ana@exemplo.test')");
    expect(apagarConta(b, "ana", MEIO_DIA)).toEqual({ apagou: true, tabelas: ["user"] });
  });
});

describe("apagar só com login recente", () => {
  const AGORA = Date.parse("2027-03-01T12:00:00Z");
  const ha = (ms: number) => new Date(AGORA - ms);

  test("sessão criada há menos de 15 minutos vale; a mais velha, não", () => {
    expect(LOGIN_RECENTE_MS).toBe(15 * 60 * 1000);
    expect(loginRecente(ha(0), AGORA)).toBe(true);
    expect(loginRecente(ha(14 * 60 * 1000 + 59_000), AGORA)).toBe(true);
    expect(loginRecente(ha(15 * 60 * 1000), AGORA)).toBe(false);
    expect(loginRecente(ha(7 * 86_400_000), AGORA)).toBe(false);
  });

  test("a data vale como a biblioteca a entrega (objeto) e como fica no banco (texto ISO ou número)", () => {
    const recente = ha(60_000);
    const velha = ha(3_600_000);
    expect(loginRecente(recente.toISOString(), AGORA)).toBe(true);
    expect(loginRecente(recente.getTime(), AGORA)).toBe(true);
    expect(loginRecente(velha.toISOString(), AGORA)).toBe(false);
    expect(loginRecente(velha.getTime(), AGORA)).toBe(false);
  });

  test("sem data legível não é login recente", () => {
    for (const valor of [null, undefined, "", "ontem", Number.NaN, {}, new Date("x")]) expect(loginRecente(valor, AGORA)).toBe(false);
  });

  test("a página da conta leva a frase do login antigo no aviso do diálogo de apagar", () => {
    const b = banco();
    const html = paginaConta({ email: "ana@exemplo.test", aceites: { boletim: false, contato_apolus: false }, uso: resumoDoUso(b, "ana"), conexoes: [] });
    const frase = /<div id="aviso-apagar"[^>]*\sdata-login-antigo="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(frase.trim()).not.toBe("");
  });
});

describe("apagar a conta e o registro dos assistentes", () => {
  test("os assistentes que a pessoa conectou ficam anotados como já usados, sem nada dela", () => {
    const b = banco();
    apagarConta(b, "ana", 1_000);
    expect(b.query("SELECT clientId, quando FROM programa_usado").all()).toEqual([{ clientId: "claude", quando: 1_000 }]);
    expect((b.query("PRAGMA table_info(programa_usado)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(["clientId", "quando"]);
  });
});
