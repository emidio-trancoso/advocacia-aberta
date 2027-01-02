import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getMigrations } from "better-auth/db/migration";
import { prepararAceites, registrarAceites, VERSAO_DO_TEXTO } from "./aceites";
import { apagarConta, prepararApagadas } from "./apagar";
import { criarAuth } from "./auth";
import { abrirBanco, campo, campoDoEmail, emailSeguro, ListaSemRegistro, repositorioDe, colunasDaLista, emailsDaLista, exportar, lerCsv, linhasDaLista, MOTIVO_DESLIGOU, MOTIVO_FORA_DA_LISTA, principal, retirados, USO_NA_LISTA_DE_CONTATO_DESDE } from "./exportar";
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

  test("conta apagada: o banco não diz o e-mail; a lista anterior diz", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("Ana");
    const bia = await pessoa("Bia");
    const caio = await pessoa("Caio");
    for (const id of [ana, bia, caio]) registrarAceites(b, id, { boletim: false, contato_apolus: true }, em("2027-01-02"));
    const antiga = join(raiz, "contato-antiga.csv");
    principal(["contato", "--banco", caminho, "--saida", antiga], silencio);

    apagarConta(b, ana);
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

    // Com a lista anterior: saem as duas, e quem continua ligado não sai.
    const nova = join(raiz, "contato-nova.csv");
    principal(["contato", "--banco", caminho, "--saida", nova, "--retirados-desde", "2027-01-01", "--anterior", antiga], silencio);
    const arquivo = join(raiz, "contato-nova.retirados.csv");
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    expect(lerCsv(readFileSync(arquivo, "utf8"))).toEqual([
      ["email", "motivo", "quando"],
      ["bia@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"],
      ["ana@exemplo.test", MOTIVO_FORA_DA_LISTA, ""],
    ]);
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
    apagarConta(b, lia);
    const depois = exportar(b, { lista: "boletim", agora: AGORA, retiradosDesde: "2027-01-01", anterior: antes.csv });
    expect(lerCsv(depois.retirados!.csv)).toEqual([
      ["email", "motivo", "quando"],
      ["-joao@exemplo.test", MOTIVO_DESLIGOU, "2027-01-10T15:00:00.000Z"],
      ["+lia@exemplo.test", MOTIVO_FORA_DA_LISTA, ""],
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
});
