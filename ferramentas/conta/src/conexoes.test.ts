import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { criarAuth } from "./auth";
import { conexoesDaPessoa, desconectar, MAX_NOME, nomeLimpo } from "./conexoes";
import { paginaConta } from "./paginas";
import { prepararUso, registrarUso, resumoDoUso } from "./uso";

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
  prepararUso(b);
  const { adapter } = await auth.$context;
  const criar = (model: string, data: Record<string, unknown>) => adapter.create<Record<string, unknown>, { id: string }>({ model, data });

  const pessoa = async (nome: string) =>
    (await criar("user", { name: nome, email: `${nome}@exemplo.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })).id;
  const programa = (clientId: string, nome: string | null) =>
    criar("oauthClient", { clientId, name: nome, redirectUris: ["http://localhost:9999/volta"], createdAt: new Date(), updatedAt: new Date() });
  /** Autoriza e entrega os dois tokens, como fica depois de uma conexão completa. */
  const conectar = async (userId: string, clientId: string, quando: Date, renovou: Date = quando) => {
    const escopos = ["openid", "email", "offline_access"];
    await criar("oauthConsent", { clientId, userId, scopes: escopos, createdAt: quando, updatedAt: quando });
    const renovacao = await criar("oauthRefreshToken", { token: `r-${userId}-${clientId}`, clientId, userId, scopes: escopos, createdAt: renovou, expiresAt: new Date(renovou.getTime() + 30 * 86_400_000) });
    await criar("oauthAccessToken", { token: `a-${userId}-${clientId}`, clientId, userId, scopes: escopos, refreshId: renovacao.id, createdAt: renovou, expiresAt: new Date(renovou.getTime() + 3_600_000) });
  };
  const codigoPendente = (userId: string, clientId: string) =>
    criar("verification", {
      identifier: `codigo-${userId}-${clientId}`,
      value: JSON.stringify({ type: "authorization_code", query: { client_id: clientId, redirect_uri: "http://localhost:9999/volta" }, userId }),
      expiresAt: new Date(Date.now() + 600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return { b, pessoa, programa, conectar, codigoPendente };
}

const quantas = (b: Database, tabela: string, userId: string, clientId: string) =>
  (b.query(`SELECT COUNT(*) AS n FROM ${tabela} WHERE userId = ? AND clientId = ?`).get(userId, clientId) as { n: number }).n;
const TABELAS = ["oauthConsent", "oauthRefreshToken", "oauthAccessToken"] as const;

describe("conexões da pessoa", () => {
  test("lista um item por programa, com o dia de Brasília da autorização e da última renovação", async () => {
    const { b, pessoa, programa, conectar } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", "Claude");
    await programa("codex", "Codex");
    // 01:30 UTC do dia 2 ainda é dia 1º em Brasília.
    await conectar(ana, "claude", new Date("2027-01-02T01:30:00Z"), new Date("2027-01-05T15:00:00Z"));
    await conectar(ana, "codex", new Date("2026-12-20T12:00:00Z"));
    expect(conexoesDaPessoa(b, ana)).toEqual([
      { id: "codex", nome: "Codex", desde: "2026-12-20", ultimoUso: "2026-12-20" },
      { id: "claude", nome: "Claude", desde: "2027-01-01", ultimoUso: "2027-01-05" },
    ]);
  });

  test("quem não conectou nada tem lista vazia", async () => {
    const { b, pessoa, programa } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", "Claude");
    expect(conexoesDaPessoa(b, ana)).toEqual([]);
  });

  test("dois registros com o mesmo nome são duas conexões", async () => {
    const { b, pessoa, programa, conectar } = await banco();
    const ana = await pessoa("ana");
    await programa("claude-1", "Claude");
    await programa("claude-2", "Claude");
    await conectar(ana, "claude-1", new Date("2026-12-01T12:00:00Z"));
    await conectar(ana, "claude-2", new Date("2026-12-02T12:00:00Z"));
    expect(conexoesDaPessoa(b, ana).map((c) => [c.id, c.nome])).toEqual([["claude-1", "Claude"], ["claude-2", "Claude"]]);
  });

  test("desconectar uma pessoa não mexe na outra, nem no outro programa dela, nem no registro do programa", async () => {
    const { b, pessoa, programa, conectar, codigoPendente } = await banco();
    const [ana, bia] = [await pessoa("ana"), await pessoa("bia")];
    await programa("claude", "Claude");
    await programa("codex", "Codex");
    const dia = new Date("2026-12-20T12:00:00Z");
    await conectar(ana, "claude", dia);
    await conectar(ana, "codex", dia);
    await conectar(bia, "claude", dia);
    await codigoPendente(ana, "claude");
    await codigoPendente(ana, "codex");
    await codigoPendente(bia, "claude");
    registrarUso(b, [{ conta: ana, dia: "2026-12-20", ferramenta: "buscar_sumula", programa: "claude.ai", chamadas: 4 }]);

    expect(desconectar(b, ana, "claude")).toBe(true);

    for (const tabela of TABELAS) {
      expect(quantas(b, tabela, ana, "claude")).toBe(0);
      expect(quantas(b, tabela, ana, "codex")).toBe(1);
      expect(quantas(b, tabela, bia, "claude")).toBe(1);
    }
    expect(conexoesDaPessoa(b, ana).map((c) => c.id)).toEqual(["codex"]);
    expect(conexoesDaPessoa(b, bia).map((c) => c.id)).toEqual(["claude"]);
    expect((b.query("SELECT COUNT(*) AS n FROM oauthClient").get() as { n: number }).n).toBe(2);
    // O código de autorização ainda não trocado sai junto; os outros dois ficam.
    const codigos = (b.query("SELECT identifier FROM verification ORDER BY identifier").all() as { identifier: string }[]).map((l) => l.identifier);
    // Os identificadores das pessoas são sorteados: a ordem esperada acompanha a do banco.
    expect(codigos).toEqual([`codigo-${ana}-codex`, `codigo-${bia}-claude`].sort());
    // A contagem de uso é da conta: fica.
    expect(resumoDoUso(b, ana).total).toBe(4);
    // Já desconectado: não há mais o que remover.
    expect(desconectar(b, ana, "claude")).toBe(false);
  });

  test("programa que não existe, ou que a pessoa nunca conectou: nada acontece", async () => {
    const { b, pessoa, programa, conectar } = await banco();
    const [ana, bia] = [await pessoa("ana"), await pessoa("bia")];
    await programa("claude", "Claude");
    await conectar(bia, "claude", new Date("2026-12-20T12:00:00Z"));
    expect(desconectar(b, ana, "nao-existe")).toBe(false);
    expect(desconectar(b, ana, "claude")).toBe(false);
    expect(desconectar(b, ana, "' OR 1=1 --")).toBe(false);
    for (const tabela of TABELAS) expect(quantas(b, tabela, bia, "claude")).toBe(1);
  });

  test("só o token de renovação, sem autorização, ainda é conexão e pode ser desfeita", async () => {
    const { b, pessoa, programa, conectar } = await banco();
    const ana = await pessoa("ana");
    await programa("claude", "Claude");
    await conectar(ana, "claude", new Date("2026-12-20T12:00:00Z"));
    b.run("DELETE FROM oauthConsent");
    expect(conexoesDaPessoa(b, ana).map((c) => c.id)).toEqual(["claude"]);
    expect(desconectar(b, ana, "claude")).toBe(true);
    expect(conexoesDaPessoa(b, ana)).toEqual([]);
  });

  test("o nome é autodeclarado: sai cortado, numa linha, sem caractere de controle, e escapado na tela", async () => {
    const { b, pessoa, programa, conectar } = await banco();
    const ana = await pessoa("ana");
    const estranho = `  <script>alert("x")</script>\n\u202Eedualc\u200B & 'cia' ${"é".repeat(200)}`;
    await programa("estranho", estranho);
    await programa("sem-nome", null);
    await programa("so-espaco", " \n\t ");
    const dia = new Date("2026-12-20T12:00:00Z");
    for (const id of ["estranho", "sem-nome", "so-espaco"]) await conectar(ana, id, dia);
    const nomes = Object.fromEntries(conexoesDaPessoa(b, ana).map((c) => [c.id, c.nome]));
    expect(nomes["sem-nome"]).toBe("");
    expect(nomes["so-espaco"]).toBe("");
    expect([...nomes.estranho!].length).toBe(MAX_NOME);
    expect(nomes.estranho).toEndWith("…");
    expect(nomes.estranho).toStartWith(`<script>alert("x")</script> edualc & 'cia' ééé`);
    expect(nomes.estranho).not.toMatch(/[\n\u202E\u200B]/);

    const html = paginaConta({ email: "ana@exemplo.test", aceites: { boletim: false, contato_apolus: false }, uso: resumoDoUso(b, ana), conexoes: conexoesDaPessoa(b, ana) });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain('data-desconectar="estranho"');
    expect(html).toContain('id="conexoes-vazio" class="vazio" hidden');
  });

  test("o corte do nome não parte um caractere ao meio", () => {
    expect(nomeLimpo("😀".repeat(100))).toBe(`${"😀".repeat(MAX_NOME - 1)}…`);
    expect(nomeLimpo("a".repeat(MAX_NOME))).toBe("a".repeat(MAX_NOME));
    expect(nomeLimpo(`${"a".repeat(MAX_NOME - 2)} bcd`)).toBe(`${"a".repeat(MAX_NOME - 2)}…`);
    expect(nomeLimpo(42)).toBe("");
  });

  test("a página sem conexão nasce com o estado vazio à vista e sem a lista", async () => {
    const { b, pessoa } = await banco();
    const ana = await pessoa("ana");
    const html = paginaConta({ email: "ana@exemplo.test", aceites: { boletim: false, contato_apolus: false }, uso: resumoDoUso(b, ana), conexoes: [] });
    expect(html).toContain('id="conexoes-vazio" class="vazio">');
    expect(html).not.toContain('id="lista-conexoes"');
  });
});
