import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { criarAuth } from "./auth";
import { lerConfig } from "./config";
import { lerInteiro } from "./corpo";
import { atenderPedidoDeCodigo, CAMINHO_DO_CODIGO, LimiteDeEnvio, MAX_NO_TOTAL, MAX_POR_PESSOA } from "./pedido-de-codigo";

spyOn(console, "error").mockImplementation(() => {});
const HORA = 3_600_000;

test("limite por pessoa vale para o endereço com + e passa depois de uma hora", () => {
  const limite = new LimiteDeEnvio();
  for (let i = 0; i < MAX_POR_PESSOA; i++) expect(limite.permite(`Pessoa+${i}@exemplo.test`, 1000 + i)).toBe(true);
  expect(limite.permite("pessoa@exemplo.test", 2000)).toBe(false);
  expect(limite.permite("outra@exemplo.test", 2000)).toBe(true);
  expect(limite.permite("pessoa@exemplo.test", 2000 + HORA)).toBe(true);
});

test("limite total segura o disparo em massa", () => {
  const limite = new LimiteDeEnvio();
  for (let i = 0; i < MAX_NO_TOTAL; i++) expect(limite.permite(`p${i}@exemplo.test`, 1000)).toBe(true);
  expect(limite.permite("mais-uma@exemplo.test", 1000)).toBe(false);
});

test("envio que falhou não gasta a cota da pessoa", () => {
  const limite = new LimiteDeEnvio();
  for (let i = 0; i < MAX_POR_PESSOA * 2; i++) {
    expect(limite.permite("pessoa@exemplo.test", 1000)).toBe(true);
    limite.devolver("pessoa+x@exemplo.test");
  }
});

async function pedirCodigo(resposta: () => Promise<Response>) {
  const config = lerConfig({
    CONTA_URL: "https://conta.exemplo.test", CONTA_SEGREDO: "x".repeat(32), CONTA_RECURSOS: "https://mcp.exemplo.test/mcp",
    CUSTOMERIO_TOKEN: "t", CUSTOMERIO_ESPACO: "1",
  });
  const limite = new LimiteDeEnvio();
  const auth = criarAuth(config, new Database(":memory:"), limite);
  await (await getMigrations(auth.options)).runMigrations();
  const rede = spyOn(globalThis, "fetch").mockImplementation(resposta as unknown as typeof fetch);
  try {
    return await atenderPedidoDeCodigo(new Request(`${config.url}${CAMINHO_DO_CODIGO}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: config.url },
      body: JSON.stringify({ email: "pessoa@exemplo.test", type: "sign-in" }),
    }), limite, (req) => auth.handler(req));
  } finally {
    rede.mockRestore();
  }
}

test("a tela só ouve que deu certo quando o provedor aceitou", async () => {
  expect((await pedirCodigo(async () => Response.json({ delivery_id: "1" }))).status).toBe(200);
  expect((await pedirCodigo(async () => new Response("", { status: 500 }))).status).toBe(502);
  expect((await pedirCodigo(async () => { throw new Error("fora do ar"); })).status).toBe(502);
});

test("pedido acima do limite não chega à biblioteca, que trocaria o código já recebido", async () => {
  const limite = new LimiteDeEnvio();
  const pedir = async () => {
    let chegou = "";
    const resposta = await atenderPedidoDeCodigo(new Request(`https://conta.exemplo.test${CAMINHO_DO_CODIGO}`, {
      method: "POST", body: JSON.stringify({ email: "Pessoa+1@exemplo.test", type: "sign-in" }),
    }), limite, async (req) => { chegou = await req.text(); return new Response(); });
    return [resposta.status, chegou.includes("Pessoa+1@exemplo.test")];
  };
  for (let i = 1; i < MAX_POR_PESSOA; i++) limite.permite("pessoa@exemplo.test");
  expect(await pedir()).toEqual([200, true]);
  limite.permite("pessoa@exemplo.test");
  expect(await pedir()).toEqual([429, false]);
});

test("o corpo do pedido de token chega inteiro, e o grande demais é recusado", async () => {
  const novo = (corpo: string) => new Request("https://conta.exemplo.test/api/auth/oauth2/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic abc" }, body: corpo,
  });
  const inteiro = await lerInteiro(novo("grant_type=refresh_token"), 64);
  expect(await inteiro!.text()).toBe("grant_type=refresh_token");
  expect(inteiro!.headers.get("authorization")).toBe("Basic abc");
  expect(await lerInteiro(novo("x".repeat(65)), 64)).toBeNull();
});
