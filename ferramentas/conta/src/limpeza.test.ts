import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { criarAuth } from "./auth";
import { conexoesDaPessoa, desconectar } from "./conexoes";
import { agendarLimpeza, limpar, marcarProgramasUsados } from "./limpeza";
import { anotarExportados, anotarRetiradaDeQuemApagou, GUARDA_DA_RETIRADA_MS, prepararRetirada } from "./retirada";
import { Vez } from "./vez";

const DIA = 86_400_000;
const AGORA = Date.parse("2027-03-01T12:00:00Z");
const ha = (ms: number) => new Date(AGORA - ms);
const daqui = (ms: number) => new Date(AGORA + ms);

// As tabelas são as que a própria biblioteca cria, e as linhas entram pelo adaptador
// dela: se uma versão nova mudar o nome de uma coluna ou o formato de uma data, é aqui
// que aparece.
async function banco() {
  const b = new Database(":memory:");
  b.run("PRAGMA foreign_keys = ON");
  const auth = criarAuth(
    { url: "http://localhost:3013", segredo: "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste", recursos: ["http://localhost:8099/mcp"], banco: ":memory:", porta: 0, google: null, customerio: null, remetente: "teste", codigoNoRegistro: false },
    b,
  );
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  const { adapter } = await auth.$context;
  const criar = (model: string, data: Record<string, unknown>) => adapter.create<Record<string, unknown>, { id: string }>({ model, data });
  const escopos = ["openid", "offline_access"];

  const pessoa = async (nome: string) =>
    (await criar("user", { name: nome, email: `${nome}@exemplo.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })).id;
  const programa = (clientId: string, criadoEm: Date | null) =>
    criar("oauthClient", { clientId, name: clientId, redirectUris: ["http://localhost:9999/volta"], createdAt: criadoEm, updatedAt: criadoEm });
  const autorizacao = (userId: string, clientId: string) => criar("oauthConsent", { clientId, userId, scopes: escopos, createdAt: ha(40 * DIA), updatedAt: ha(40 * DIA) });
  const renovacao = (userId: string, clientId: string, vence: Date) =>
    criar("oauthRefreshToken", { token: `r-${clientId}-${vence.getTime()}`, clientId, userId, scopes: escopos, createdAt: ha(40 * DIA), expiresAt: vence });
  const acesso = (userId: string, clientId: string, vence: Date, refreshId?: string) =>
    criar("oauthAccessToken", { token: `a-${clientId}-${vence.getTime()}`, clientId, userId, scopes: escopos, refreshId, createdAt: ha(40 * DIA), expiresAt: vence });
  const codigoPendente = (userId: string, clientId: string, vence: Date) =>
    criar("verification", {
      identifier: `codigo-${clientId}`,
      value: JSON.stringify({ type: "authorization_code", query: { client_id: clientId, redirect_uri: "http://localhost:9999/volta" }, sessionId: "s", userId }),
      expiresAt: vence,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const sessao = (userId: string, nome: string, vence: Date) => criar("session", { userId, token: nome, expiresAt: vence, createdAt: ha(8 * DIA), updatedAt: ha(8 * DIA) });
  return { b, pessoa, programa, autorizacao, renovacao, acesso, codigoPendente, sessao };
}

const lista = (b: Database, sql: string) => (b.query(sql).all() as Array<Record<string, string>>).map((l) => Object.values(l)[0]!).sort();
const programas = (b: Database) => lista(b, "SELECT clientId FROM oauthClient");

describe("limpeza dos registros de assistentes", () => {
  test("sai o registro com mais de 30 dias que ninguém usa; o novo fica", async () => {
    const { b, programa } = await banco();
    await programa("velho-sem-uso", ha(31 * DIA));
    await programa("outro-velho-sem-uso", ha(90 * DIA));
    await programa("novo-sem-uso", ha(29 * DIA));
    await programa("sem-data", null);
    expect(limpar(b, AGORA).registros).toBe(2);
    expect(programas(b)).toEqual(["novo-sem-uso", "sem-data"]);
  });

  test("registro em uso nunca sai: autorização, token de renovação, token de acesso ou código pendente de qualquer pessoa", async () => {
    const { b, pessoa, programa, autorizacao, renovacao, acesso, codigoPendente } = await banco();
    const ana = await pessoa("ana");
    for (const nome of ["com-autorizacao", "com-renovacao", "com-acesso", "com-codigo", "sem-nada"]) await programa(nome, ha(400 * DIA));
    await autorizacao(ana, "com-autorizacao");
    await renovacao(ana, "com-renovacao", daqui(DIA));
    await acesso(ana, "com-acesso", daqui(60_000));
    await codigoPendente(ana, "com-codigo", daqui(60_000));
    expect(limpar(b, AGORA).registros).toBe(1);
    expect(programas(b)).toEqual(["com-acesso", "com-autorizacao", "com-codigo", "com-renovacao"]);
    // E o que é do registro em uso fica como estava.
    expect(lista(b, "SELECT clientId FROM oauthConsent")).toEqual(["com-autorizacao"]);
    expect(lista(b, "SELECT clientId FROM oauthRefreshToken")).toEqual(["com-renovacao"]);
    expect(lista(b, "SELECT clientId FROM oauthAccessToken")).toEqual(["com-acesso"]);
  });

  test("registro velho que só tem tokens e código vencidos: eles saem, o registro fica, porque já foi usado", async () => {
    const { b, pessoa, programa, renovacao, acesso, codigoPendente } = await banco();
    const ana = await pessoa("ana");
    await programa("abandonado", ha(100 * DIA));
    const r = await renovacao(ana, "abandonado", ha(DIA));
    await acesso(ana, "abandonado", ha(2 * DIA), r.id);
    await codigoPendente(ana, "abandonado", ha(60_000));
    expect(limpar(b, AGORA)).toEqual({ registros: 0, sessoes: 0, pendencias: 1, acessos: 1, renovacoes: 1, resumos: 0, retiradas: 0 });
    expect(programas(b)).toEqual(["abandonado"]);
  });

  test("quem desconecta e reconecta depois acha o registro: registro que já teve autorização não sai aos 30 dias", async () => {
    const { b, pessoa, programa, autorizacao, renovacao } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(60 * DIA));
    await programa("nunca-usado", ha(60 * DIA));
    await autorizacao(ana, "claude");
    await renovacao(ana, "claude", daqui(20 * DIA));
    // A pessoa desconecta na página da conta: não sobra autorização nem token.
    expect(desconectar(b, ana, "claude")).toBe(true);
    expect(conexoesDaPessoa(b, ana)).toEqual([]);
    // A limpeza do dia seguinte, e as de cada reinício.
    expect(limpar(b, AGORA + DIA).registros).toBe(1);
    expect(limpar(b, AGORA + 2 * DIA).registros).toBe(0);
    expect(programas(b)).toEqual(["claude"]);
  });

  test("autorização que sumiu por outro caminho depois de uma limpeza: a limpeza anterior já tinha anotado o registro", async () => {
    const { b, pessoa, programa, autorizacao } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(60 * DIA));
    await autorizacao(ana, "claude");
    limpar(b, AGORA);
    b.run("DELETE FROM oauthConsent");
    expect(limpar(b, AGORA + DIA).registros).toBe(0);
    expect(programas(b)).toEqual(["claude"]);
  });

  test("registro já usado e sem uso nenhum há mais de 180 dias sai, e a linha do rastro sai junto", async () => {
    const { b, pessoa, programa, autorizacao } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(400 * DIA));
    await autorizacao(ana, "claude");
    desconectar(b, ana, "claude");
    const desconectou = (b.query("SELECT quando FROM programa_usado WHERE clientId = 'claude'").get() as { quando: number }).quando;
    expect(limpar(b, desconectou + 179 * DIA).registros).toBe(0);
    expect(programas(b)).toEqual(["claude"]);
    expect(limpar(b, desconectou + 181 * DIA).registros).toBe(1);
    expect(programas(b)).toEqual([]);
    expect(lista(b, "SELECT clientId FROM programa_usado")).toEqual([]);
  });

  test("registro em uso conta o tempo sem uso a partir de quando parou, não de quando foi autorizado", async () => {
    const { b, pessoa, programa, autorizacao } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(400 * DIA));
    await autorizacao(ana, "claude");
    // Um ano em uso, com a limpeza passando.
    limpar(b, AGORA);
    limpar(b, AGORA + 365 * DIA);
    b.run("DELETE FROM oauthConsent");
    expect(limpar(b, AGORA + 365 * DIA + 170 * DIA).registros).toBe(0);
    expect(limpar(b, AGORA + 365 * DIA + 181 * DIA).registros).toBe(1);
  });

  test("a primeira limpeza depois da mudança semeia o rastro com quem tem autorização ou token; o rastro não guarda pessoa", async () => {
    const { b, pessoa, programa, autorizacao, renovacao, acesso } = await banco();
    const ana = await pessoa("ana");
    for (const nome of ["com-autorizacao", "com-renovacao", "com-acesso", "sem-nada"]) await programa(nome, ha(10 * DIA));
    await autorizacao(ana, "com-autorizacao");
    await renovacao(ana, "com-renovacao", daqui(DIA));
    await acesso(ana, "com-acesso", daqui(60_000));
    expect(b.query("SELECT name FROM sqlite_master WHERE name = 'programa_usado'").get()).toBeNull();
    limpar(b, AGORA);
    expect(lista(b, "SELECT clientId FROM programa_usado")).toEqual(["com-acesso", "com-autorizacao", "com-renovacao"]);
    expect((b.query("PRAGMA table_info(programa_usado)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(["clientId", "quando"]);
    // Anotar de novo não duplica nem faz o instante andar para trás.
    marcarProgramasUsados(b, AGORA - DIA);
    expect(b.query("SELECT COUNT(*) AS n, MIN(quando) AS quando FROM programa_usado").get()).toEqual({ n: 3, quando: AGORA });
  });

  test("o vínculo do registro com o endereço do MCP sai junto", async () => {
    const { b, programa } = await banco();
    await programa("velho", ha(31 * DIA));
    b.run("INSERT INTO oauthResource (id, identifier, name) VALUES ('1', 'http://localhost:8099/mcp', 'MCP')");
    b.run("INSERT INTO oauthClientResource (id, clientId, resourceId) VALUES ('1', 'velho', 'http://localhost:8099/mcp')");
    limpar(b, AGORA);
    expect(lista(b, "SELECT clientId FROM oauthClientResource")).toEqual([]);
    expect(lista(b, "SELECT identifier FROM oauthResource")).toEqual(["http://localhost:8099/mcp"]);
  });
});

describe("limpeza de sessões e pendências vencidas", () => {
  test("sessão vencida há mais de um dia sai; a vencida há pouco e a que vale ficam", async () => {
    const { b, pessoa, sessao } = await banco();
    const ana = await pessoa("ana");
    await sessao(ana, "vencida-ha-dois-dias", ha(2 * DIA));
    await sessao(ana, "vencida-ha-uma-hora", ha(3_600_000));
    await sessao(ana, "valendo", daqui(DIA));
    expect(limpar(b, AGORA).sessoes).toBe(1);
    expect(lista(b, "SELECT token FROM session")).toEqual(["valendo", "vencida-ha-uma-hora"]);
  });

  test("a contagem é das linhas da própria tabela, mesmo quando a chave estrangeira mexe em outras", async () => {
    const { b, pessoa, programa, sessao, renovacao, acesso } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(10 * DIA));
    const velha = await sessao(ana, "vencida", ha(2 * DIA));
    // Três tokens que valem, presos à sessão que vai sair: a chave estrangeira solta os três.
    const r = await renovacao(ana, "claude", daqui(20 * DIA));
    await acesso(ana, "claude", daqui(60_000), r.id);
    await acesso(ana, "claude", daqui(120_000), r.id);
    b.run("UPDATE oauthRefreshToken SET sessionId = ?", [velha.id]);
    b.run("UPDATE oauthAccessToken SET sessionId = ?", [velha.id]);
    // E um token de renovação vencido, com dois de acesso que saem com ele.
    const vencida = await renovacao(ana, "claude", ha(DIA));
    await acesso(ana, "claude", daqui(180_000), vencida.id);
    await acesso(ana, "claude", daqui(240_000), vencida.id);
    expect(limpar(b, AGORA)).toEqual({ registros: 0, sessoes: 1, pendencias: 0, acessos: 0, renovacoes: 1, resumos: 0, retiradas: 0 });
    expect(lista(b, "SELECT id FROM oauthRefreshToken")).toEqual([r.id]);
    expect((b.query("SELECT COUNT(*) AS n FROM oauthAccessToken WHERE sessionId IS NULL").get() as { n: number }).n).toBe(2);
  });

  test("pendência vencida sai; a que ainda vale fica", async () => {
    const { b, pessoa, codigoPendente } = await banco();
    const ana = await pessoa("ana");
    b.run("INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES ('1', 'sign-in-otp-ana@exemplo.test', '123456:0', ?, ?, ?)", [ha(1000).toISOString(), ha(DIA).toISOString(), ha(DIA).toISOString()]);
    b.run("INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES ('2', 'sign-in-otp-bia@exemplo.test', '654321:0', ?, ?, ?)", [daqui(1000).toISOString(), ha(DIA).toISOString(), ha(DIA).toISOString()]);
    await codigoPendente(ana, "qualquer", daqui(60_000));
    expect(limpar(b, AGORA).pendencias).toBe(1);
    expect(lista(b, "SELECT identifier FROM verification")).toEqual(["codigo-qualquer", "sign-in-otp-bia@exemplo.test"]);
  });

  test("token de acesso e de renovação vencidos saem; os que valem ficam, e a conexão continua", async () => {
    const { b, pessoa, programa, autorizacao, renovacao, acesso } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", ha(100 * DIA));
    await autorizacao(ana, "claude");
    const velha = await renovacao(ana, "claude", ha(DIA));
    await acesso(ana, "claude", ha(DIA), velha.id);
    const nova = await renovacao(ana, "claude", daqui(20 * DIA));
    await acesso(ana, "claude", ha(60_000), nova.id);
    await acesso(ana, "claude", daqui(3_000_000), nova.id);
    const feito = limpar(b, AGORA);
    expect([feito.acessos, feito.renovacoes, feito.registros]).toEqual([2, 1, 0]);
    expect(lista(b, "SELECT id FROM oauthRefreshToken")).toEqual([nova.id]);
    expect(lista(b, "SELECT refreshId FROM oauthAccessToken")).toEqual([nova.id]);
  });

  test("data gravada como número em milissegundos vale igual", async () => {
    const { b, pessoa, sessao } = await banco();
    const ana = await pessoa("ana");
    await sessao(ana, "velha", daqui(DIA));
    await sessao(ana, "nova", daqui(DIA));
    b.run("UPDATE session SET expiresAt = ? WHERE token = 'velha'", [AGORA - 2 * DIA]);
    b.run("UPDATE session SET expiresAt = ? WHERE token = 'nova'", [AGORA + DIA]);
    expect(limpar(b, AGORA).sessoes).toBe(1);
    expect(lista(b, "SELECT token FROM session")).toEqual(["nova"]);
  });

  test("banco sem nada para limpar: nada sai", async () => {
    const { b } = await banco();
    expect(limpar(b, AGORA)).toEqual({ registros: 0, sessoes: 0, pendencias: 0, acessos: 0, renovacoes: 0, resumos: 0, retiradas: 0 });
  });
});

describe("limpeza do que a retirada guarda", () => {
  const linhas = (b: Database, tabela: string) => (b.query(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n;

  test("resumo de e-mail exportado e retirada pendente saem depois de 180 dias; os mais novos ficam", async () => {
    const { b } = await banco();
    prepararRetirada(b);
    expect(GUARDA_DA_RETIRADA_MS).toBe(180 * DIA);
    // Duas pessoas exportadas há 200 dias: uma apagou a conta logo depois, a outra não.
    anotarExportados(b, "boletim", ["velha@exemplo.test", "saiu@exemplo.test"], AGORA - 200 * DIA);
    expect(anotarRetiradaDeQuemApagou(b, "saiu@exemplo.test", AGORA - 190 * DIA)).toBe(1);
    // Duas exportadas há 100 dias: uma apagou a conta há 10.
    anotarExportados(b, "boletim", ["nova@exemplo.test", "recente@exemplo.test"], AGORA - 100 * DIA);
    expect(anotarRetiradaDeQuemApagou(b, "recente@exemplo.test", AGORA - 10 * DIA)).toBe(1);
    expect([linhas(b, "exportacao_resumo"), linhas(b, "retirada_pendente")]).toEqual([2, 2]);

    expect(limpar(b, AGORA)).toMatchObject({ resumos: 1, retiradas: 1 });
    expect([linhas(b, "exportacao_resumo"), linhas(b, "retirada_pendente")]).toEqual([1, 1]);
    // No limite exato do prazo ainda fica; um milissegundo depois, sai.
    expect(limpar(b, AGORA - 100 * DIA + GUARDA_DA_RETIRADA_MS)).toMatchObject({ resumos: 0, retiradas: 0 });
    expect(limpar(b, AGORA - 100 * DIA + GUARDA_DA_RETIRADA_MS + 1)).toMatchObject({ resumos: 1, retiradas: 0 });
    expect(limpar(b, AGORA - 10 * DIA + GUARDA_DA_RETIRADA_MS + 1)).toMatchObject({ resumos: 0, retiradas: 1 });
    expect([linhas(b, "exportacao_resumo"), linhas(b, "retirada_pendente")]).toEqual([0, 0]);
    // A chave dos resumos não tem prazo: fica.
    expect(linhas(b, "configuracao_interna")).toBeGreaterThan(0);
  });

  test("exportar de novo renova o prazo do resumo", async () => {
    const { b } = await banco();
    anotarExportados(b, "contato", ["ana@exemplo.test"], AGORA - 200 * DIA);
    anotarExportados(b, "contato", ["ANA@exemplo.test "], AGORA - DIA);
    expect(linhas(b, "exportacao_resumo")).toBe(1);
    expect(limpar(b, AGORA)).toMatchObject({ resumos: 0 });
  });
});

describe("a limpeza no relógio", () => {
  const espera = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("roda na subida, registra uma linha com quantos saíram e repete no intervalo", async () => {
    const { b, programa } = await banco();
    await programa("velho", new Date(Date.now() - 31 * DIA));
    const linhas: Array<Record<string, unknown>> = [];
    const limpeza = agendarLimpeza(new Vez(), b, { intervaloMs: 20, registrar: (linha) => linhas.push(JSON.parse(linha)) });
    await limpeza.primeira;
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ evento: "limpeza", registros: 1, sessoes: 0, pendencias: 0, acessos: 0, renovacoes: 0 });
    await espera(80);
    limpeza.parar();
    expect(linhas.length).toBeGreaterThan(1);
    expect(linhas[1]).toMatchObject({ evento: "limpeza", registros: 0 });
    const ate = linhas.length;
    await espera(60);
    expect(linhas.length).toBe(ate);
  });

  test("não cruza com uma emissão de token em curso: espera ela acabar", async () => {
    const { b, programa } = await banco();
    await programa("velho", new Date(Date.now() - 31 * DIA));
    const vez = new Vez();
    let soltar!: () => void;
    const emissao = vez.emitir(() => new Promise<void>((resolve) => (soltar = resolve)));
    const linhas: string[] = [];
    const limpeza = agendarLimpeza(vez, b, { registrar: (linha) => linhas.push(linha) });
    await espera(30);
    expect(programas(b)).toEqual(["velho"]);
    expect(linhas).toEqual([]);
    soltar();
    await emissao;
    await limpeza.primeira;
    limpeza.parar();
    expect(programas(b)).toEqual([]);
  });

  test("emissão que não termina no prazo adia a limpeza, que tenta de novo", async () => {
    const { b, programa } = await banco();
    await programa("velho", new Date(Date.now() - 31 * DIA));
    const vez = new Vez();
    let soltar!: () => void;
    const emissao = vez.emitir(() => new Promise<void>((resolve) => (soltar = resolve)));
    const eventos: string[] = [];
    const limpeza = agendarLimpeza(vez, b, { prazoMs: 10, novaTentativaMs: 30, registrar: (linha) => eventos.push(JSON.parse(linha).evento) });
    await limpeza.primeira;
    expect(eventos).toEqual(["limpeza_adiada"]);
    expect(programas(b)).toEqual(["velho"]);
    soltar();
    await emissao;
    await espera(120);
    limpeza.parar();
    expect(eventos).toContain("limpeza");
    expect(programas(b)).toEqual([]);
  });

  test("falha na limpeza vai para o registro e não derruba o serviço", async () => {
    const b = new Database(":memory:");
    const eventos: string[] = [];
    const limpeza = agendarLimpeza(new Vez(), b, { registrar: (linha) => eventos.push(JSON.parse(linha).evento) });
    await limpeza.primeira;
    limpeza.parar();
    expect(eventos).toEqual(["limpeza_falhou"]);
  });
});
