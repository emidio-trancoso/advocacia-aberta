// A forma de entrada é gravada pelo gancho que a biblioteca de login roda ao criar a
// pessoa. Aqui o login é o de verdade, pelas rotas da biblioteca; só o Google é de
// mentira: a troca do código por identidade é respondida pelo próprio teste.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { apagarConta } from "./apagar";
import { criarAuth } from "./auth";
import { formaDaEntrada, prepararEntrada, registrarEntrada } from "./entrada";

const URL_DO_SERVICO = "http://localhost:3013";
const fetchDeVerdade = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchDeVerdade;
});

// Cada pedido vem de um endereço de rede, por causa do limite de pedidos da biblioteca.
let rede = 0;

async function servico(comTabela = true) {
  const b = new Database(":memory:");
  const auth = criarAuth(
    { url: URL_DO_SERVICO, segredo: "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste", recursos: ["http://localhost:8099/mcp"], banco: ":memory:", porta: 0, google: { id: "cliente-de-teste", segredo: "segredo-de-teste" }, customerio: null, remetente: "teste", codigoNoRegistro: true },
    b,
  );
  await (await getMigrations(auth.options)).runMigrations();
  if (comTabela) prepararEntrada(b);
  const pedir = (caminho: string, corpo?: unknown, cookie = "") => {
    rede += 1;
    return auth.handler(
      new Request(`${URL_DO_SERVICO}/api/auth${caminho}`, {
        method: corpo === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", origin: URL_DO_SERVICO, cookie, "x-forwarded-for": `10.1.0.${rede}` },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
      }),
    );
  };
  const cookies = (resposta: Response) => resposta.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  /** Entra pelo código: o código sai no registro, de onde o teste o lê. */
  const peloCodigo = async (email: string) => {
    const registro = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect((await pedir("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
      const linha = registro.mock.calls.map((c) => String(c[0])).find((l) => l.includes("codigo_de_entrada"));
      const codigo = String((JSON.parse(linha!) as { codigo: unknown }).codigo);
      expect((await pedir("/sign-in/email-otp", { email, otp: codigo })).status).toBe(200);
    } finally {
      registro.mockRestore();
    }
  };

  /** Entra pelo Google: o teste responde no lugar do Google com a identidade dada. */
  const peloGoogle = async (email: string) => {
    const parte = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const identidade = `${parte({ alg: "none" })}.${parte({ sub: `g-${email}`, email, email_verified: true, name: "Pessoa de Teste", iss: "https://accounts.google.com", aud: "cliente-de-teste", exp: Math.floor(Date.now() / 1000) + 600 })}.x`;
    globalThis.fetch = (async () => Response.json({ access_token: "a", id_token: identidade, token_type: "Bearer", expires_in: 3600 })) as unknown as typeof fetch;
    const inicio = await pedir("/sign-in/social", { provider: "google", callbackURL: "/conta" });
    expect(inicio.status).toBe(200);
    const estado = new URL(((await inicio.json()) as { url: string }).url).searchParams.get("state");
    const volta = await pedir(`/callback/google?code=abc&state=${estado}`, undefined, cookies(inicio));
    globalThis.fetch = fetchDeVerdade;
    expect(volta.headers.get("location")).toBe("/conta");
  };

  const formas = () =>
    b.query<{ email: string; forma: string | null }, []>("SELECT u.email AS email, e.forma AS forma FROM user u LEFT JOIN entrada_original e ON e.user_id = u.id ORDER BY u.email").all();
  return { b, peloCodigo, peloGoogle, formas };
}

describe("forma de entrada original", () => {
  test("o pedido em que a conta nasce diz a forma; pedido que não diz com segurança não grava nada", () => {
    expect(formaDaEntrada({ path: "/sign-in/email-otp" })).toBe("codigo_por_email");
    expect(formaDaEntrada({ path: "/callback/:id", params: { id: "google" } })).toBe("google");
    expect(formaDaEntrada({ path: "/sign-in/social", body: { provider: "google" } })).toBe("google");
    expect(formaDaEntrada({ path: "/callback/:id", params: { id: "outro" } })).toBeNull();
    expect(formaDaEntrada({ path: "/sign-in/social", body: {} })).toBeNull();
    expect(formaDaEntrada({ path: "/oauth2/token" })).toBeNull();
    expect(formaDaEntrada({})).toBeNull();
    expect(formaDaEntrada(null)).toBeNull();
  });

  test("conta criada pelo código por e-mail fica como código; pela conta Google, como Google", async () => {
    const { peloCodigo, peloGoogle, formas } = await servico();
    await peloCodigo("ana@exemplo.test");
    await peloGoogle("gil@exemplo.test");
    expect(formas()).toEqual([
      { email: "ana@exemplo.test", forma: "codigo_por_email" },
      { email: "gil@exemplo.test", forma: "google" },
    ]);
  });

  test("é gravada uma vez só: quem criou pelo código e depois entra pelo Google continua como código, e vice-versa", async () => {
    const { b, peloCodigo, peloGoogle, formas } = await servico();
    await peloCodigo("ana@exemplo.test");
    await peloGoogle("gil@exemplo.test");
    await peloGoogle("ana@exemplo.test");
    await peloCodigo("gil@exemplo.test");
    await peloCodigo("ana@exemplo.test");
    expect(formas()).toEqual([
      { email: "ana@exemplo.test", forma: "codigo_por_email" },
      { email: "gil@exemplo.test", forma: "google" },
    ]);
    // A Ana passou a ter vínculo com o Google: o método antigo a contaria como Google.
    expect((b.query("SELECT COUNT(*) AS n FROM account WHERE providerId = 'google'").get() as { n: number }).n).toBe(2);
    const ana = b.query<{ id: string }, []>("SELECT id FROM user WHERE email = 'ana@exemplo.test'").get()!.id;
    expect(registrarEntrada(b, ana, "google")).toBe(false);
    expect(formas()[0]).toEqual({ email: "ana@exemplo.test", forma: "codigo_por_email" });
  });

  test("sai junto com a conta", async () => {
    const { b, peloCodigo, formas } = await servico();
    await peloCodigo("ana@exemplo.test");
    await peloCodigo("bia@exemplo.test");
    const ana = b.query<{ id: string }, []>("SELECT id FROM user WHERE email = 'ana@exemplo.test'").get()!.id;
    expect(apagarConta(b, ana).tabelas).toContain("entrada_original");
    expect(b.query("SELECT user_id FROM entrada_original").all()).toHaveLength(1);
    expect(formas()).toEqual([{ email: "bia@exemplo.test", forma: "codigo_por_email" }]);
  });

  test("se a gravação falha, o login segue e a conta fica sem o registro", async () => {
    const { b, peloCodigo } = await servico(false);
    const erro = spyOn(console, "error").mockImplementation(() => {});
    try {
      await peloCodigo("ana@exemplo.test");
      expect(erro.mock.calls.map((c) => String(c[0])).join("\n")).toContain("entrada_nao_registrada");
      expect(erro.mock.calls.map((c) => String(c[0])).join("\n")).not.toContain("@");
    } finally {
      erro.mockRestore();
    }
    expect((b.query("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n).toBe(1);
    expect((b.query("SELECT COUNT(*) AS n FROM session").get() as { n: number }).n).toBe(1);
  });
});
