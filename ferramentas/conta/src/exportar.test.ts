import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getMigrations } from "better-auth/db/migration";
import { prepararAceites, registrarAceites, VERSAO_DO_TEXTO } from "./aceites";
import { apagarConta, prepararApagadas } from "./apagar";
import { criarAuth } from "./auth";
import { abrirBanco, campo, campoDoEmail, emailSeguro, ListaSemRegistro, repositorioDe, colunasDaLista, emailsDaLista, exportar, lerCsv, linhasDaLista, MOTIVO_APAGOU, MOTIVO_DESLIGOU, MOTIVO_FORA_DA_LISTA, principal, retirados, USO_NA_LISTA_DE_CONTATO_DESDE } from "./exportar";
import { limpar } from "./limpeza";
import { prepararUso, registrarUso } from "./uso";

const AGORA = new Date("2027-01-15T15:00:00Z");
const em = (dia: string) => new Date(`${dia}T15:00:00Z`);

let raiz = "";
let caminho = "";
const abertos: Database[] = [];

beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), "exportar-conta-"));
  caminho = join(raiz, "conta.sqlite");
});
afterEach(() => {
  for (const b of abertos.splice(0)) b.close();
  rmSync(raiz, { recursive: true, force: true });
});

// Um banco em arquivo, como o do serviço, com as tabelas que a biblioteca de login cria.
async function banco() {
  const b = new Database(caminho, { create: true });
  abertos.push(b);
  b.run("PRAGMA journal_mode = WAL");
  const auth = criarAuth(
    { url: "http://localhost:3013", segredo: "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste", recursos: ["http://localhost:8099/mcp"], banco: caminho, porta: 0, google: null, customerio: null, remetente: "teste", codigoNoRegistro: false },
    b,
  );
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  prepararUso(b);
  prepararAceites(b);
  prepararApagadas(b);
  const { adapter } = await auth.$context;
  const pessoa = async (nome: string, email = `${nome.toLowerCase()}@exemplo.test`) =>
    (await adapter.create<Record<string, unknown>, { id: string }>({ model: "user", data: { name: nome, email, emailVerified: true, createdAt: em("2027-01-01"), updatedAt: em("2027-01-01") } })).id;
  return { b, pessoa };
}

const emails = (linhas: readonly (string | number)[][]) => linhas.map((l) => l[0]);
// A tabela só nasce quando a primeira lista é registrada.
const registro = (b: Database) =>
  b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao'").get()
    ? (b.query("SELECT quando, lista, linhas FROM exportacao ORDER BY id").all() as { quando: string; lista: string; linhas: number }[])
    : [];
const silencio = { aviso: () => {}, agora: AGORA, saidaEhTerminal: true };

describe("listas de quem aceitou", () => {
  test("entra só quem está com o aceite ligado agora; quem desligou não entra, nem com --desde antigo", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    await pessoa("Caio"); // nunca aceitou nada
    registrarAceites(b, ana, { boletim: true, contato_apolus: false }, em("2027-01-05"));
    registrarAceites(b, bia, { boletim: true, contato_apolus: false }, em("2027-01-06"));
    registrarAceites(b, bia, { boletim: false, contato_apolus: false }, em("2027-01-10"));
    expect(linhasDaLista(b, "boletim")).toEqual([["ana@exemplo.test", "Ana", "2027-01-05T15:00:00.000Z", VERSAO_DO_TEXTO]]);
    expect(emails(linhasDaLista(b, "boletim", { desde: "2020-01-01" }))).toEqual(["ana@exemplo.test"]);
    // Ligou de novo: volta, com a data do aceite novo.
    registrarAceites(b, bia, { boletim: true, contato_apolus: false }, em("2027-01-12"));
    expect(linhasDaLista(b, "boletim").map((l) => [l[0], l[2]])).toEqual([
      ["ana@exemplo.test", "2027-01-05T15:00:00.000Z"],
      ["bia@exemplo.test", "2027-01-12T15:00:00.000Z"],
    ]);
  });

  test("conta apagada não entra", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    registrarAceites(b, ana, { boletim: true, contato_apolus: true }, em("2027-01-05"));
    registrarAceites(b, bia, { boletim: true, contato_apolus: true }, em("2027-01-06"));
    apagarConta(b, ana);
    expect(emails(linhasDaLista(b, "boletim"))).toEqual(["bia@exemplo.test"]);
    expect(emails(linhasDaLista(b, "contato"))).toEqual(["bia@exemplo.test"]);
    // Aceite que sobrasse sem a conta (não deveria existir) também não entra.
    b.run("INSERT INTO aceite (user_id, finalidade, aceito, versao_do_texto, em) VALUES ('sem-conta', 'boletim', 1, 'v', '2027-01-07T15:00:00.000Z')");
    expect(emails(linhasDaLista(b, "boletim"))).toEqual(["bia@exemplo.test"]);
  });

  test("os dois aceites são independentes", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    registrarAceites(b, await pessoa("Bia"), { boletim: false, contato_apolus: true }, em("2027-01-06"));
    registrarAceites(b, await pessoa("Caio"), { boletim: true, contato_apolus: true }, em("2027-01-07"));
    expect(emails(linhasDaLista(b, "boletim"))).toEqual(["ana@exemplo.test", "caio@exemplo.test"]);
    expect(emails(linhasDaLista(b, "contato"))).toEqual(["bia@exemplo.test", "caio@exemplo.test"]);
  });

  test("--desde filtra pelo dia de Brasília do aceite", async () => {
    const { b, pessoa } = await banco();
    // 01:30 UTC do dia 6 ainda é dia 5 em Brasília.
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, new Date("2027-01-06T01:30:00Z"));
    registrarAceites(b, await pessoa("Bia"), { boletim: true, contato_apolus: false }, new Date("2027-01-06T12:00:00Z"));
    expect(emails(linhasDaLista(b, "boletim", { desde: "2027-01-06" }))).toEqual(["bia@exemplo.test"]);
    expect(emails(linhasDaLista(b, "boletim", { desde: "2027-01-05" }))).toEqual(["ana@exemplo.test", "bia@exemplo.test"]);
    expect(() => linhasDaLista(b, "boletim", { desde: "06/01/2027" })).toThrow("AAAA-MM-DD");
    expect(() => linhasDaLista(b, "boletim", { desde: "2027-02-30" })).toThrow("AAAA-MM-DD");
  });

  test("a lista do boletim não leva uso nenhum; a de contato leva os totais de quem aceitou o texto que diz isso", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: true, contato_apolus: true }, em("2027-01-05"));
    registrarUso(b, [
      { conta: ana, dia: "2026-11-20", ferramenta: "buscar_tema", programa: "ChatGPT", chamadas: 4 },
      { conta: ana, dia: "2027-01-10", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 7 },
      { conta: ana, dia: "2027-01-14", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 2 },
    ]);
    expect(colunasDaLista("boletim")).toEqual(["email", "nome", "aceito_em", "versao_do_texto"]);
    const boletim = exportar(b, { lista: "boletim", agora: AGORA });
    expect(boletim.csv).toBe(`email,nome,aceito_em,versao_do_texto\nana@exemplo.test,Ana,2027-01-05T15:00:00.000Z,${VERSAO_DO_TEXTO}\n`);
    expect(boletim.csv).not.toContain("buscar");
    expect(boletim.csv).not.toContain("Claude");

    const contato = exportar(b, { lista: "contato", agora: AGORA, usoDesdeVersao: VERSAO_DO_TEXTO });
    expect(lerCsv(contato.csv)).toEqual([
      ["email", "nome", "aceito_em", "versao_do_texto", "consultas_30_dias", "dias_com_uso", "ferramenta_mais_usada", "programa_mais_usado", "primeira_consulta", "ultima_consulta"],
      ["ana@exemplo.test", "Ana", "2027-01-05T15:00:00.000Z", VERSAO_DO_TEXTO, "9", "3", "buscar_sumula", "Claude", "2026-11-20", "2027-01-14"],
    ]);
  });

  test("quem autorizou o contato e nunca consultou sai com o uso zerado", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: false, contato_apolus: true }, em("2027-01-05"));
    expect(linhasDaLista(b, "contato", { agora: AGORA, usoDesdeVersao: VERSAO_DO_TEXTO })[0]!.slice(4)).toEqual([0, 0, "", "", "", ""]);
  });

  test("com o texto em vigor, a lista de contato sai sem uso: a pessoa autorizou o contato, não a entrega do quanto usa", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: false, contato_apolus: true }, em("2027-01-05"));
    registrarUso(b, [{ conta: ana, dia: "2027-01-10", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 7 }]);
    expect(USO_NA_LISTA_DE_CONTATO_DESDE).toBeNull();
    const { csv } = exportar(b, { lista: "contato", agora: AGORA });
    expect(lerCsv(csv)[1]).toEqual(["ana@exemplo.test", "Ana", "2027-01-05T15:00:00.000Z", VERSAO_DO_TEXTO, "", "", "", "", "", ""]);
    expect(csv).not.toContain("buscar");
    expect(csv).not.toContain("Claude");
  });

  test("quem aceitou um texto anterior ao que fala do uso continua saindo sem uso", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: false, contato_apolus: true }, em("2027-01-05"));
    registrarUso(b, [{ conta: ana, dia: "2027-01-10", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 7 }]);
    const depois = "9999-12-31";
    expect(linhasDaLista(b, "contato", { agora: AGORA, usoDesdeVersao: depois })[0]!.slice(4)).toEqual(["", "", "", "", "", ""]);
    expect(linhasDaLista(b, "contato", { agora: AGORA, usoDesdeVersao: VERSAO_DO_TEXTO })[0]!.slice(4, 6)).toEqual([7, 1]);
  });

  test("campo que a planilha leria como fórmula ganha apóstrofo", async () => {
    expect(campo("=SOMA(A1:A9)")).toBe("'=SOMA(A1:A9)");
    expect(campo("+55 41")).toBe("'+55 41");
    expect(campo("-1")).toBe("'-1");
    expect(campo("@ana")).toBe("'@ana");
    expect(campo("\tana")).toBe("'\tana");
    expect(campo('=HYPERLINK("http://x.test","a")')).toBe(`"'=HYPERLINK(""http://x.test"",""a"")"`);
    expect(campo("Ana, a Primeira")).toBe('"Ana, a Primeira"');
    expect(campo("ana@exemplo.test")).toBe("ana@exemplo.test");
    expect(campo(12)).toBe("12");

    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("=cmd|' /C calc'!A0", "eva@exemplo.test"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const { csv } = exportar(b, { lista: "boletim", agora: AGORA });
    expect(csv.split("\n")[1]).toStartWith("eva@exemplo.test,'=cmd|");
    expect(lerCsv(csv)[1]![1]).toBe("'=cmd|' /C calc'!A0");
  });

  test("com --saida o arquivo sai com modo 600, mesmo que já existisse aberto a todos", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const saida = join(raiz, "boletim.csv");
    let naSaidaPadrao = "";
    principal(["boletim", "--banco", caminho, "--saida", saida], { ...silencio, saidaPadrao: (t) => (naSaidaPadrao += t) });
    expect(statSync(saida).mode & 0o777).toBe(0o600);
    expect(readFileSync(saida, "utf8")).toContain("ana@exemplo.test");
    expect(naSaidaPadrao).toBe("");
    chmodSync(saida, 0o644);
    principal(["boletim", "--banco", caminho, "--saida", saida], silencio);
    expect(statSync(saida).mode & 0o777).toBe(0o600);
  });

  test("sem --saida a lista vai para a saída padrão, e os avisos não levam e-mail", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    let lista = "";
    const avisos: string[] = [];
    principal(["boletim"], { env: { CONTA_BANCO: caminho }, agora: AGORA, saidaEhTerminal: true, saidaPadrao: (t) => (lista += t), aviso: (t) => avisos.push(t) });
    expect(lista).toBe(`email,nome,aceito_em,versao_do_texto\nana@exemplo.test,Ana,2027-01-05T15:00:00.000Z,${VERSAO_DO_TEXTO}\n`);
    expect(avisos.join("\n")).not.toContain("@");
    expect(avisos.join("\n")).toContain("1 pessoa(s)");
  });

  test("cada exportação deixa uma linha em exportacao, sem e-mail", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: true }, em("2027-01-05"));
    registrarAceites(b, await pessoa("Bia"), { boletim: true, contato_apolus: false }, em("2027-01-06"));
    principal(["boletim", "--banco", caminho], { ...silencio, saidaPadrao: () => {} });
    principal(["contato", "--banco", caminho, "--saida", join(raiz, "contato.csv"), "--retirados-desde", "2027-01-01"], silencio);
    expect(registro(b)).toEqual([
      { quando: AGORA.toISOString(), lista: "boletim", linhas: 2 },
      { quando: AGORA.toISOString(), lista: "contato", linhas: 1 },
      { quando: AGORA.toISOString(), lista: "contato:retirados", linhas: 0 },
    ]);
    expect((b.query("SELECT name FROM pragma_table_info('exportacao')").all() as { name: string }[]).map((c) => c.name)).toEqual(["id", "quando", "lista", "linhas"]);
    expect(JSON.stringify(b.query("SELECT * FROM exportacao").all())).not.toContain("exemplo.test");
  });

  test("se a lista não consegue sair, não fica registro", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    expect(() => principal(["boletim", "--banco", caminho, "--saida", join(raiz, "pasta-que-nao-existe", "x.csv")], silencio)).toThrow();
    expect(registro(b)).toEqual([]);
    // Nem o resumo do e-mail: ele só entra junto do registro, depois de a lista sair.
    expect(b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao_resumo'").get()).toBeNull();
  });

  test("retirados desde uma data: quem desligou aquele aceite, e só aquele", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    const caio = await pessoa("Caio");
    const davi = await pessoa("Davi");
    for (const id of [ana, bia, caio, davi]) registrarAceites(b, id, { boletim: true, contato_apolus: true }, em("2027-01-02"));
    registrarAceites(b, ana, { boletim: true, contato_apolus: false }, em("2027-01-10")); // desligou o contato
    registrarAceites(b, bia, { boletim: false, contato_apolus: true }, em("2027-01-11")); // desligou o boletim
    registrarAceites(b, caio, { boletim: true, contato_apolus: false }, em("2027-01-04")); // desligou antes da data
    registrarAceites(b, davi, { boletim: true, contato_apolus: false }, em("2027-01-12"));
    registrarAceites(b, davi, { boletim: true, contato_apolus: true }, em("2027-01-13")); // desligou e ligou de novo
    expect(retirados(b, "contato", { desde: "2027-01-08" }).linhas).toEqual([["ana@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"]]);
    expect(retirados(b, "boletim", { desde: "2027-01-08" }).linhas).toEqual([["bia@exemplo.test", MOTIVO_DESLIGOU, "2027-01-11T15:00:00.000Z"]]);
    expect(emails(retirados(b, "contato", { desde: "2027-01-01" }).linhas)).toEqual(["caio@exemplo.test", "ana@exemplo.test"]);
  });

  test("conta apagada: o banco não guarda o e-mail; com a lista anterior, ela sai com o motivo certo e a data", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    const caio = await pessoa("Caio");
    for (const id of [ana, bia, caio]) registrarAceites(b, id, { boletim: false, contato_apolus: true }, em("2027-01-02"));
    const antiga = join(raiz, "contato-antiga.csv");
    principal(["contato", "--banco", caminho, "--saida", antiga], silencio);

    // A Dora está na lista que quem recebeu guardou, e não há resumo dela: lista tirada
    // antes de os resumos existirem.
    writeFileSync(antiga, `${readFileSync(antiga, "utf8")}dora@exemplo.test,Dora,2026-12-01T15:00:00.000Z,${VERSAO_DO_TEXTO},0,0,,,,\n`);

    apagarConta(b, ana, em("2027-01-09").getTime());
    registrarAceites(b, bia, { boletim: false, contato_apolus: false }, em("2027-01-10"));

    // Só pelo histórico: a conta apagada fica de fora, e o programa avisa.
    const soHistorico = join(raiz, "r1.csv");
    const avisos: string[] = [];
    const feito = principal(["contato", "--banco", caminho, "--saida", join(raiz, "nova.csv"), "--retirados-desde", "2027-01-01", "--saida-retirados", soHistorico], { agora: AGORA, aviso: (t) => avisos.push(t) });
    expect(lerCsv(readFileSync(soHistorico, "utf8"))).toEqual([["email", "motivo", "quando"], ["bia@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"]]);
    expect(feito.retirados?.apagadasSemEmail).toBe(1);
    expect(avisos.join("\n")).toContain("Quem apagou a conta não aparece");
    expect(avisos.join("\n")).toContain("1 conta(s) apagada(s)");
    expect(avisos.join("\n")).not.toContain("@");

    // Com a lista anterior: saem as duas com o motivo de cada uma, e quem continua ligado
    // não sai. Só quem não tem resumo guardado cai no motivo genérico.
    const nova = join(raiz, "contato-nova.csv");
    const comAnterior: string[] = [];
    const completo = principal(["contato", "--banco", caminho, "--saida", nova, "--retirados-desde", "2027-01-01", "--anterior", antiga], { agora: AGORA, aviso: (t) => comAnterior.push(t) });
    const arquivo = join(raiz, "contato-nova.retirados.csv");
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    expect(lerCsv(readFileSync(arquivo, "utf8"))).toEqual([
      ["email", "motivo", "quando"],
      ["bia@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"],
      ["ana@exemplo.test", MOTIVO_APAGOU, "2027-01-09T15:00:00.000Z"],
      ["dora@exemplo.test", MOTIVO_FORA_DA_LISTA, ""],
    ]);
    // Todas as contas apagadas desta lista foram nomeadas: não sobra aviso.
    expect(completo.retirados?.apagadasSemEmail).toBe(0);
    expect(comAnterior.join("\n")).not.toContain("conta(s) apagada(s)");
    expect(readFileSync(nova, "utf8")).not.toContain("ana@exemplo.test");
    expect(readFileSync(nova, "utf8")).toContain("caio@exemplo.test");
  });

  test("a lista de retirados precisa de arquivo, e não pode ser o mesmo da lista", async () => {
    await banco();
    expect(() => principal(["boletim", "--banco", caminho, "--retirados-desde", "2027-01-01"], { ...silencio, saidaPadrao: () => {} })).toThrow("precisa de um arquivo");
    const saida = join(raiz, "a.csv");
    expect(() => principal(["boletim", "--banco", caminho, "--saida", saida, "--saida-retirados", saida, "--retirados-desde", "2027-01-01"], silencio)).toThrow("mesmo arquivo");
    expect(existsSync(saida)).toBe(false);
  });

  test("lê a lista anterior com aspas, apóstrofo de proteção e linha repetida", () => {
    const texto = '\uFEFFemail,nome,aceito_em\r\nana@exemplo.test,"Silva, Ana",2027-01-05\r\n\'+bia@exemplo.test,"Bia ""B""\nSouza",2027-01-06\nana@exemplo.test,Ana,2027-01-07\n';
    expect(emailsDaLista(texto)).toEqual(["ana@exemplo.test", "+bia@exemplo.test"]);
    expect(lerCsv(texto)[2]![1]).toBe('Bia "B"\nSouza');
    expect(() => emailsDaLista("nome,data\nAna,2027\n")).toThrow("coluna email");
  });

  test("lista desconhecida ou banco que não existe: erro, sem criar banco vazio", () => {
    expect(() => principal(["todos"], silencio)).toThrow("uso:");
    const outro = join(raiz, "nao-existe.sqlite");
    expect(() => principal(["boletim", "--banco", outro], silencio)).toThrow("o banco não existe");
    expect(existsSync(outro)).toBe(false);
  });

  test("a comparação com a lista anterior não se engana com maiúsculas no e-mail", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const antiga = join(raiz, "antiga.csv");
    writeFileSync(antiga, "email,nome,aceito_em,versao_do_texto\nANA@exemplo.test,Ana,x,y\n");
    expect(retirados(b, "boletim", { anterior: readFileSync(antiga, "utf8") }).linhas).toEqual([]);
  });

  test("exporta → a pessoa desliga → os retirados trazem o e-mail, o motivo e a data", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    for (const id of [ana, bia]) registrarAceites(b, id, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    const primeira = join(raiz, "boletim-1.csv");
    principal(["boletim", "--banco", caminho, "--saida", primeira], { ...silencio, agora: em("2027-01-05") });
    expect(emailsDaLista(readFileSync(primeira, "utf8"))).toEqual(["ana@exemplo.test", "bia@exemplo.test"]);

    // A Ana desliga o boletim na tela da conta, depois da exportação.
    registrarAceites(b, ana, { boletim: false }, em("2027-01-08"));

    // Só com a data da última exportação, sem a lista anterior: o histórico dos aceites basta.
    const segunda = join(raiz, "boletim-2.csv");
    const feito = principal(["boletim", "--banco", caminho, "--saida", segunda, "--retirados-desde", "2027-01-05"], silencio);
    expect(lerCsv(readFileSync(join(raiz, "boletim-2.retirados.csv"), "utf8"))).toEqual([
      ["email", "motivo", "quando"],
      ["ana@exemplo.test", MOTIVO_DESLIGOU, "2027-01-08T15:00:00.000Z"],
    ]);
    expect(feito.retirados?.apagadasSemEmail).toBe(0);
    expect(emailsDaLista(readFileSync(segunda, "utf8"))).toEqual(["bia@exemplo.test"]);

    // Com a lista anterior, o mesmo resultado: o motivo e a data vêm do histórico, não da comparação.
    principal(["boletim", "--banco", caminho, "--saida", join(raiz, "boletim-3.csv"), "--retirados-desde", "2027-01-05", "--anterior", primeira], silencio);
    expect(lerCsv(readFileSync(join(raiz, "boletim-3.retirados.csv"), "utf8")).slice(1)).toEqual([["ana@exemplo.test", MOTIVO_DESLIGOU, "2027-01-08T15:00:00.000Z"]]);

    // Ligou de novo: sai dos retirados e volta para a lista.
    registrarAceites(b, ana, { boletim: true }, em("2027-01-12"));
    expect(retirados(b, "boletim", { desde: "2027-01-05", anterior: readFileSync(primeira, "utf8") }).linhas).toEqual([]);
  });

  test("a exportação guarda só o resumo de cada e-mail, com a lista e a data; a chave não sai do banco", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    registrarAceites(b, ana, { boletim: true, contato_apolus: true }, em("2027-01-02"));
    registrarAceites(b, bia, { boletim: true, contato_apolus: false }, em("2027-01-06"));
    const avisos: string[] = [];
    const lista = join(raiz, "boletim.csv");
    principal(["boletim", "--banco", caminho, "--saida", lista], { agora: AGORA, aviso: (t) => avisos.push(t) });
    principal(["contato", "--banco", caminho, "--saida", join(raiz, "contato.csv")], silencio);
    // --desde: só quem saiu na lista ganha resumo novo; a data do que já estava se renova.
    principal(["boletim", "--banco", caminho, "--saida", join(raiz, "boletim-2.csv"), "--desde", "2027-01-05"], { ...silencio, agora: em("2027-01-20") });

    const resumos = b.query("SELECT resumo, lista, quando FROM exportacao_resumo ORDER BY lista, quando").all() as { resumo: string; lista: string; quando: number }[];
    expect(resumos.map((r) => [r.lista, r.quando])).toEqual([
      ["boletim", AGORA.getTime()],
      ["boletim", em("2027-01-20").getTime()],
      ["contato", AGORA.getTime()],
    ]);
    for (const r of resumos) expect(r.resumo).toMatch(/^[0-9a-f]{64}$/);
    // A mesma pessoa tem o mesmo resumo nas duas listas; pessoas diferentes, resumos diferentes.
    expect(resumos[0]!.resumo).toBe(resumos[2]!.resumo);
    expect(resumos[0]!.resumo).not.toBe(resumos[1]!.resumo);
    expect((b.query("PRAGMA table_info(exportacao_resumo)").all() as { name: string }[]).map((c) => c.name)).toEqual(["resumo", "lista", "quando"]);
    expect(JSON.stringify(resumos)).not.toContain("@");

    // A chave: uma só, sorteada uma vez, 32 bytes. Não aparece em lista nem em aviso.
    const chaves = b.query("SELECT chave, valor FROM configuracao_interna WHERE chave = 'segredo_dos_resumos'").all() as { valor: string }[];
    expect(chaves).toHaveLength(1);
    expect(chaves[0]!.valor).toMatch(/^[0-9a-f]{64}$/);
    for (const saida of [readFileSync(lista, "utf8"), readFileSync(join(raiz, "contato.csv"), "utf8"), avisos.join("\n")]) {
      expect(saida).not.toContain(chaves[0]!.valor);
      for (const r of resumos) expect(saida).not.toContain(r.resumo);
    }
    // O resumo depende da chave: não é o SHA-256 puro do e-mail, que qualquer um calcularia.
    const puro = new Bun.CryptoHasher("sha256").update("ana@exemplo.test").digest("hex");
    expect(resumos.map((r) => r.resumo)).not.toContain(puro);
  });

  test("sem a lista anterior o programa diz quantas pessoas da lista apagaram a conta; de outra lista, não conta", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    const caio = await pessoa("Caio");
    registrarAceites(b, ana, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    registrarAceites(b, bia, { boletim: false, contato_apolus: true }, em("2027-01-02"));
    registrarAceites(b, caio, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    const boletim = join(raiz, "boletim.csv");
    principal(["boletim", "--banco", caminho, "--saida", boletim], silencio);
    principal(["contato", "--banco", caminho, "--saida", join(raiz, "contato.csv")], silencio);
    apagarConta(b, ana, em("2027-01-08").getTime());
    apagarConta(b, bia, em("2027-01-09").getTime());

    expect(retirados(b, "boletim", { desde: "2027-01-01" })).toEqual({ linhas: [], apagadasSemEmail: 1, recusados: 0 });
    expect(retirados(b, "contato", { desde: "2027-01-01" })).toEqual({ linhas: [], apagadasSemEmail: 1, recusados: 0 });
    // Apagou antes do período pedido: não entra na contagem do período.
    expect(retirados(b, "boletim", { desde: "2027-01-09" }).apagadasSemEmail).toBe(0);
    // A lista anterior nomeia a Ana; a Bia era da outra lista e não aparece nesta.
    expect(retirados(b, "boletim", { desde: "2027-01-01", anterior: readFileSync(boletim, "utf8") })).toEqual({
      linhas: [["ana@exemplo.test", MOTIVO_APAGOU, "2027-01-08T15:00:00.000Z"]],
      apagadasSemEmail: 0,
      recusados: 0,
    });
    // Lista anterior que não traz a pessoa: o programa avisa que falta nomear uma.
    const outra = join(raiz, "outra.csv");
    writeFileSync(outra, "email,nome,aceito_em,versao_do_texto\ncaio@exemplo.test,Caio,x,y\n");
    const avisos: string[] = [];
    principal(["boletim", "--banco", caminho, "--saida", join(raiz, "b2.csv"), "--anterior", outra], { agora: AGORA, aviso: (t) => avisos.push(t) });
    expect(avisos.join("\n")).toContain("1 conta(s) apagada(s)");
    expect(avisos.join("\n")).toContain("não constam da lista anterior");
    expect(avisos.join("\n")).not.toContain("@");
  });

  test("quem apagou a conta e voltou a aceitar com o mesmo e-mail não é retirado", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    const antiga = join(raiz, "boletim.csv");
    principal(["boletim", "--banco", caminho, "--saida", antiga], silencio);
    apagarConta(b, ana, em("2027-01-08").getTime());
    const deNovo = await pessoa("Ana");
    // Conta nova, sem aceite: continua a sair, como conta apagada.
    expect(retirados(b, "boletim", { anterior: readFileSync(antiga, "utf8") }).linhas).toEqual([["ana@exemplo.test", MOTIVO_APAGOU, "2027-01-08T15:00:00.000Z"]]);
    registrarAceites(b, deNovo, { boletim: true, contato_apolus: false }, em("2027-01-10"));
    expect(retirados(b, "boletim", { anterior: readFileSync(antiga, "utf8") }).linhas).toEqual([]);
  });

  test("recriar a conta com o mesmo e-mail não deixa aviso de retirada por nomear: nem aceitando de novo, nem desligando depois", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    for (const id of [ana, bia]) registrarAceites(b, id, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    principal(["boletim", "--banco", caminho, "--saida", join(raiz, "boletim.csv")], silencio);
    apagarConta(b, ana, em("2027-01-08").getTime());
    apagarConta(b, bia, em("2027-01-08").getTime());
    // As duas pendências existem; sem conta nova, as duas faltam nomear.
    expect(retirados(b, "boletim", { desde: "2027-01-01" })).toEqual({ linhas: [], apagadasSemEmail: 2, recusados: 0 });

    // A Ana recria a conta com o mesmo e-mail e aceita de novo: não há o que retirar dela.
    const deNovo = await pessoa("Ana");
    registrarAceites(b, deNovo, { boletim: true, contato_apolus: false }, em("2027-01-10"));
    expect(retirados(b, "boletim", { desde: "2027-01-01" })).toEqual({ linhas: [], apagadasSemEmail: 1, recusados: 0 });
    expect(retirados(b, "boletim", {}).apagadasSemEmail).toBe(1);
    const avisos: string[] = [];
    principal(["boletim", "--banco", caminho, "--saida", join(raiz, "b2.csv"), "--retirados-desde", "2027-01-01"], { agora: AGORA, aviso: (t) => avisos.push(t) });
    expect(avisos.join("\n")).toContain("1 conta(s) apagada(s)");

    // Depois a conta nova desliga o aceite: o endereço sai nos retirados, pelo histórico, e
    // não conta outra vez como retirada por nomear.
    registrarAceites(b, deNovo, { boletim: false }, em("2027-01-12"));
    expect(retirados(b, "boletim", { desde: "2027-01-01" })).toEqual({
      linhas: [["ana@exemplo.test", MOTIVO_DESLIGOU, "2027-01-12T15:00:00.000Z"]],
      apagadasSemEmail: 1,
      recusados: 0,
    });
    // A pendência da Bia, que não voltou, continua contada até a lista anterior nomeá-la.
    expect(retirados(b, "boletim", { desde: "2027-01-01", anterior: "email\nbia@exemplo.test\nana@exemplo.test\n" })).toEqual({
      linhas: [
        ["ana@exemplo.test", MOTIVO_DESLIGOU, "2027-01-12T15:00:00.000Z"],
        ["bia@exemplo.test", MOTIVO_APAGOU, "2027-01-08T15:00:00.000Z"],
      ],
      apagadasSemEmail: 0,
      recusados: 0,
    });
  });

  test("depois de 180 dias a limpeza tira a retirada pendente, e a comparação volta ao motivo genérico", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: true, contato_apolus: false }, em("2027-01-02"));
    const antiga = join(raiz, "boletim.csv");
    principal(["boletim", "--banco", caminho, "--saida", antiga], silencio);
    const apagou = em("2027-01-08").getTime();
    apagarConta(b, ana, apagou);
    limpar(b, apagou + 179 * 86_400_000);
    expect(retirados(b, "boletim", { anterior: readFileSync(antiga, "utf8") }).linhas[0]![1]).toBe(MOTIVO_APAGOU);
    limpar(b, apagou + 181 * 86_400_000);
    expect(retirados(b, "boletim", { anterior: readFileSync(antiga, "utf8") })).toEqual({ linhas: [["ana@exemplo.test", MOTIVO_FORA_DA_LISTA, ""]], apagadasSemEmail: 0, recusados: 0 });
  });

  // --- A exportação não segura a vez de escrever do serviço ---

  test("enquanto a lista é lida e entregue, outro processo escreve no banco sem esperar", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    // O "serviço": outra conexão, que não espera nada. Se a exportação segurasse a vez
    // de escrever, esta escrita falharia com "database is locked".
    const servico = new Database(caminho);
    abertos.push(servico);
    servico.run("PRAGMA busy_timeout = 0");
    const exportador = abrirBanco(caminho, 0);
    abertos.push(exportador);
    let escreveu = false;
    const feito = exportar(exportador, { lista: "boletim", agora: AGORA }, () => {
      registrarAceites(servico, "outra-conta", { boletim: true, contato_apolus: false }, em("2027-01-06"));
      escreveu = true;
    });
    expect(escreveu).toBe(true);
    expect(feito.linhas).toBe(1);
    expect(registro(b)).toEqual([{ quando: AGORA.toISOString(), lista: "boletim", linhas: 1 }]);
  });

  test("a lista é uma visão só do banco: o que muda no meio da leitura não entra pela metade", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    registrarAceites(b, ana, { boletim: true, contato_apolus: true }, em("2027-01-05"));
    const servico = new Database(caminho);
    abertos.push(servico);
    const exportador = abrirBanco(caminho, 0);
    abertos.push(exportador);
    // A pessoa desliga o aceite depois de a lista ter sido lida e antes de o arquivo sair:
    // a lista entregue é a do instante da leitura, e a próxima já vem sem ela.
    const feito = exportar(exportador, { lista: "boletim", agora: AGORA }, () => registrarAceites(servico, ana, { boletim: false, contato_apolus: true }, em("2027-01-06")));
    expect(feito.csv).toContain("ana@exemplo.test");
    expect(exportar(exportador, { lista: "boletim", agora: AGORA }).linhas).toBe(0);
  });

  test("a conexão da exportação espera a vez (5 s) e não cria banco", async () => {
    await banco();
    const exportador = abrirBanco(caminho);
    abertos.push(exportador);
    expect(exportador.query<{ timeout: number }, []>("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
    expect(() => abrirBanco(join(raiz, "nao-existe.sqlite"))).toThrow("o banco não existe");
  });

  test("registro que falha depois de a lista sair: erro em letras claras, e o arquivo está lá", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    // Outro processo segura a vez de escrever durante a exportação inteira.
    const servico = new Database(caminho);
    abertos.push(servico);
    servico.run("BEGIN IMMEDIATE");
    const saida = join(raiz, "boletim.csv");
    const avisos: string[] = [];
    let erro: unknown;
    try {
      principal(["boletim", "--banco", caminho, "--saida", saida], { agora: AGORA, aviso: (t) => avisos.push(t), esperaMs: 0 });
    } catch (e) {
      erro = e;
    }
    servico.run("ROLLBACK");
    expect(erro).toBeInstanceOf(ListaSemRegistro);
    expect((erro as Error).message).toContain("ATENÇÃO: A LISTA SAIU E NÃO FICOU REGISTRADA");
    expect((erro as Error).message).not.toContain("@");
    // A leitura não dependeu da vez de escrever: a lista saiu inteira.
    expect(readFileSync(saida, "utf8")).toContain("ana@exemplo.test");
    expect(statSync(saida).mode & 0o777).toBe(0o600);
    // Nada diz "Registrado" quando não registrou.
    expect(avisos.join("\n")).not.toContain("Registrado");
    expect(b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao'").get()).toBeNull();
  });

  // --- O e-mail sai como é ---

  test("e-mail que começa com + ou - sai intacto, sem apóstrofo, e a retirada casa", async () => {
    const { b, pessoa } = await banco();
    const joao = await pessoa("João", "-joao@exemplo.test");
    const lia = await pessoa("Lia", "+lia@exemplo.test");
    registrarAceites(b, joao, { boletim: true, contato_apolus: false }, em("2027-01-05"));
    registrarAceites(b, lia, { boletim: true, contato_apolus: false }, em("2027-01-06"));
    const antes = exportar(b, { lista: "boletim", agora: AGORA });
    expect(antes.csv).toBe(`email,nome,aceito_em,versao_do_texto\n"-joao@exemplo.test",João,2027-01-05T15:00:00.000Z,${VERSAO_DO_TEXTO}\n"+lia@exemplo.test",Lia,2027-01-06T15:00:00.000Z,${VERSAO_DO_TEXTO}\n`);
    expect(antes.csv).not.toContain("'");
    expect(antes.recusados).toBe(0);
    expect(emailsDaLista(antes.csv)).toEqual(["-joao@exemplo.test", "+lia@exemplo.test"]);

    registrarAceites(b, joao, { boletim: false, contato_apolus: false }, em("2027-01-10"));
    apagarConta(b, lia, em("2027-01-12").getTime());
    const depois = exportar(b, { lista: "boletim", agora: AGORA, retiradosDesde: "2027-01-01", anterior: antes.csv });
    expect(lerCsv(depois.retirados!.csv)).toEqual([
      ["email", "motivo", "quando"],
      ["-joao@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"],
      // O resumo guardado na exportação casa com o e-mail que começa com sinal: conta apagada, com a data.
      ["+lia@exemplo.test", MOTIVO_APAGOU, "2027-01-12T15:00:00.000Z"],
    ]);
    // Lista tirada por uma versão antiga deste programa, com o apóstrofo: ainda casa.
    const antiga = "email,nome\n'-joao@exemplo.test,João\n";
    expect(emails(retirados(b, "boletim", { anterior: antiga }).linhas)).toEqual(["-joao@exemplo.test"]);
  });

  test("e-mail que a planilha leria como fórmula fica fora da lista, e o aviso diz quantos sem dizer quais", async () => {
    const { b, pessoa } = await banco();
    const ruins = ["=cmd|' /C calc'!A0@exemplo.test", "=1+1@exemplo.test", "-2+3+cmd|' /C calc'!A0@exemplo.test", "bia souza@exemplo.test"];
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: true }, em("2027-01-05"));
    for (const [i, email] of ruins.entries()) registrarAceites(b, await pessoa(`Pessoa ${i}`, email), { boletim: true, contato_apolus: true }, em("2027-01-06"));
    expect(emails(linhasDaLista(b, "boletim"))).toEqual(["ana@exemplo.test"]);
    expect(emails(linhasDaLista(b, "contato"))).toEqual(["ana@exemplo.test"]);

    const saida = join(raiz, "boletim.csv");
    const avisos: string[] = [];
    const feito = principal(["boletim", "--banco", caminho, "--saida", saida], { agora: AGORA, aviso: (t) => avisos.push(t) });
    expect(feito.linhas).toBe(1);
    expect(feito.recusados).toBe(4);
    expect(readFileSync(saida, "utf8")).toBe(`email,nome,aceito_em,versao_do_texto\nana@exemplo.test,Ana,2027-01-05T15:00:00.000Z,${VERSAO_DO_TEXTO}\n`);
    const texto = avisos.join("\n");
    expect(texto).toContain("4 pessoa(s) com o aceite ligado ficaram FORA da lista");
    expect(texto).not.toContain("exemplo.test");
    expect(texto).not.toContain("cmd");
    expect(registro(b)).toEqual([{ quando: AGORA.toISOString(), lista: "boletim", linhas: 1 }]);

    // Na lista de retirados, o mesmo: fora, contado, sem aparecer.
    for (const email of ruins) registrarAceites(b, (b.query("SELECT id FROM user WHERE email = ?").get(email) as { id: string }).id, { boletim: false, contato_apolus: true }, em("2027-01-10"));
    const fora = retirados(b, "boletim", { desde: "2027-01-01", anterior: "email\n=2+2@exemplo.test\n" });
    expect(fora.linhas).toEqual([]);
    expect(fora.recusados).toBe(5);
  });

  test("o que é e-mail que pode sair, e como sai", () => {
    for (const bom of ["ana@exemplo.test", "ana.silva+boletim@exemplo.test", "o'brien@exemplo.test", "a|b@exemplo.test", "joão@exemplo.test", "-joao@exemplo.test", "+55lia@exemplo.test", "ana@exémplo.test"]) {
      expect([bom, emailSeguro(bom)]).toEqual([bom, true]);
    }
    for (const ruim of ["", "ana", "@exemplo.test", "=ana@exemplo.test", "ana@@exemplo.test", "ana@b@exemplo.test", "ana @exemplo.test", "\tana@exemplo.test", "ana@exemplo.test\n", "ana,bia@exemplo.test", "ana;bia@exemplo.test", 'a"na@exemplo.test', "-a(1)@exemplo.test", "+a|b@exemplo.test", "-a'b!c@exemplo.test", "ana@exemplo.test/x"]) {
      expect([ruim, emailSeguro(ruim)]).toEqual([ruim, false]);
    }
    expect(campoDoEmail("ana@exemplo.test")).toBe("ana@exemplo.test");
    expect(campoDoEmail("-joao@exemplo.test")).toBe('"-joao@exemplo.test"');
    // Os demais campos seguem protegidos: o nome que parece fórmula ganha o apóstrofo.
    expect(campo("-joao")).toBe("'-joao");
  });

  // --- Onde a lista pode ir ---

  test("sem --saida e com a saída redirecionada: recusa e manda usar --saida", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    let escrito = "";
    expect(() => principal(["boletim", "--banco", caminho], { aviso: () => {}, agora: AGORA, saidaEhTerminal: false, saidaPadrao: (t) => (escrito += t) })).toThrow("Use --saida");
    expect(escrito).toBe("");
    expect(b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao'").get()).toBeNull();
    // O padrão vem do processo: nos testes a saída padrão não é um terminal.
    expect(() => principal(["boletim", "--banco", caminho], { aviso: () => {}, saidaPadrao: (t) => (escrito += t) })).toThrow("Use --saida");
    expect(escrito).toBe("");
    // Com --saida não importa para onde a saída padrão vai.
    expect(principal(["boletim", "--banco", caminho, "--saida", join(raiz, "b.csv")], { aviso: () => {}, agora: AGORA, saidaEhTerminal: false }).linhas).toBe(1);
  });

  test("--saida dentro de um repositório git é recusada, e nada é escrito nem registrado", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const repositorio = join(raiz, "clone");
    mkdirSync(join(repositorio, ".git"), { recursive: true });
    mkdirSync(join(repositorio, "pasta", "funda"), { recursive: true });
    const dentro = join(repositorio, "pasta", "funda", "boletim.csv");
    expect(() => principal(["boletim", "--banco", caminho, "--saida", dentro], silencio)).toThrow("dentro de um repositório git");
    expect(existsSync(dentro)).toBe(false);
    // A lista de retirados também não pode cair lá.
    const fora = join(raiz, "boletim.csv");
    expect(() => principal(["boletim", "--banco", caminho, "--saida", fora, "--retirados-desde", "2027-01-01", "--saida-retirados", join(repositorio, "r.csv")], silencio)).toThrow("dentro de um repositório git");
    expect(existsSync(fora)).toBe(false);
    expect(b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao'").get()).toBeNull();

    expect(repositorioDe(dentro)).toBe(repositorio);
    expect(repositorioDe(fora)).toBeNull();
    // Árvore de trabalho separada: o `.git` é um arquivo, não uma pasta.
    const arvore = join(raiz, "arvore");
    mkdirSync(arvore);
    writeFileSync(join(arvore, ".git"), "gitdir: /outro/lugar\n");
    expect(repositorioDe(join(arvore, "x.csv"))).toBe(arvore);
    // Este próprio arquivo de teste mora num repositório.
    expect(repositorioDe(join(import.meta.dir, "lista.csv"))).not.toBeNull();
  });

  // --- Opção com o nome errado ---

  test("opção desconhecida ou com o nome errado é erro, não é ignorada", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const saida = join(raiz, "boletim.csv");
    // "--dede" ignorado daria a lista inteira em vez da lista desde a data.
    expect(() => principal(["boletim", "--banco", caminho, "--saida", saida, "--dede", "2027-01-10"], silencio)).toThrow("opção desconhecida: --dede");
    expect(() => principal(["boletim", "--banco", caminho, "--saida", saida, "--dede", "2027-01-10"], silencio)).toThrow("uso: bun run src/exportar.ts");
    expect(() => principal(["boletim", "--banco", caminho, "--said=x.csv"], silencio)).toThrow("opção desconhecida: --said");
    expect(() => principal(["boletim", "contato", "--banco", caminho, "--saida", saida], silencio)).toThrow("uso:");
    expect(() => principal(["boletim", "--banco", caminho, "--saida"], silencio)).toThrow("falta o valor de --saida");
    expect(existsSync(saida)).toBe(false);
    expect(b.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao'").get()).toBeNull();
  });

  // --- Os resumos e a escrita curta ---

  test("o resumo só é gravado para o e-mail que saiu na lista: o que ficou fora por segurança não ganha resumo", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    registrarAceites(b, await pessoa("Formula", "=cmd@exemplo.test"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const feito = exportar(b, { lista: "boletim", agora: AGORA });
    expect([feito.linhas, feito.recusados]).toEqual([1, 1]);
    expect((b.query("SELECT COUNT(*) AS n FROM exportacao_resumo").get() as { n: number }).n).toBe(1);
  });

  test("os resumos entram na mesma escrita curta do registro: durante a leitura e a entrega nada é gravado nem travado", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    const outro = abrirBanco(caminho, 0);
    abertos.push(outro);
    outro.run("CREATE TABLE IF NOT EXISTS escrita_de_fora (n INTEGER)");
    exportar(b, { lista: "boletim", agora: AGORA }, () => {
      // No meio da entrega: outro processo escreve sem esperar, e ainda não há resumo nem chave.
      expect(() => outro.run("INSERT INTO escrita_de_fora VALUES (1)")).not.toThrow();
      expect(outro.query("SELECT 1 FROM sqlite_master WHERE name = 'exportacao_resumo'").get()).toBeNull();
      expect(outro.query("SELECT 1 FROM configuracao_interna WHERE chave = 'segredo_dos_resumos'").get()).toBeNull();
    });
    expect((b.query("SELECT COUNT(*) AS n FROM exportacao_resumo").get() as { n: number }).n).toBe(1);
    expect(registro(b)).toHaveLength(1);
  });

  test("se a gravação dos resumos falha com a lista já entregue, não fica registro pela metade e o programa diz", async () => {
    const { b, pessoa } = await banco();
    registrarAceites(b, await pessoa("Ana"), { boletim: true, contato_apolus: false }, em("2027-01-05"));
    exportar(b, { lista: "boletim", agora: AGORA });
    b.run("CREATE TRIGGER falha BEFORE INSERT ON exportacao_resumo BEGIN SELECT RAISE(ABORT, 'falha de teste'); END");
    b.run("DELETE FROM exportacao_resumo");
    expect(() => exportar(b, { lista: "boletim", agora: AGORA })).toThrow(ListaSemRegistro);
    // A linha de exportacao da segunda lista não ficou: as duas gravações são uma só.
    expect(registro(b)).toHaveLength(1);
  });
});
