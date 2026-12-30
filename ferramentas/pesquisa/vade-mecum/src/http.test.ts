import { afterAll, beforeAll, expect, test } from "bun:test";

// Sessão vencida tem de responder 404 (spec MCP, Streamable HTTP): é o 404 que faz o
// cliente abrir uma sessão nova. Com 400, o connector fica preso ao id morto.

const PORTA = 20_000 + Math.floor(Math.random() * 20_000);
const URL_MCP = `http://127.0.0.1:${PORTA}/mcp`;
let processo: ReturnType<typeof Bun.spawn>;

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "teste", version: "1.0" },
  },
};
const LISTAR = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

function chamar(corpo: unknown, sessao?: string, method = "POST"): Promise<Response> {
  return fetch(URL_MCP, {
    method,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessao ? { "mcp-session-id": sessao } : {}),
    },
    body: method === "POST" ? JSON.stringify(corpo) : undefined,
  });
}

async function abrirSessao(sessaoAntiga?: string): Promise<string> {
  const resposta = await chamar(INITIALIZE, sessaoAntiga);
  expect(resposta.status).toBe(200);
  await resposta.text();
  const id = resposta.headers.get("mcp-session-id");
  expect(id).toBeTruthy();
  return id!;
}

beforeAll(async () => {
  processo = Bun.spawn(["bun", "run", "src/http.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORTA), MCP_PATH: "/mcp" },
    stdout: "ignore",
    stderr: "inherit",
  });
  // O acervo carrega no import; "está ouvindo" já quer dizer "está pronto".
  for (let i = 0; i < 200; i++) {
    const ok = await fetch(`http://127.0.0.1:${PORTA}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await Bun.sleep(100);
  }
  throw new Error("o servidor HTTP não subiu");
}, 30_000);

afterAll(async () => {
  processo.kill();
  await processo.exited;
});

test("sessão encerrada responde 404 e o cliente consegue recomeçar", async () => {
  const antiga = await abrirSessao();
  const viva = await chamar(LISTAR, antiga);
  expect(viva.status).toBe(200);
  await viva.text();

  const encerrada = await chamar(undefined, antiga, "DELETE");
  expect(encerrada.status).toBe(200);

  const vencida = await chamar(LISTAR, antiga);
  expect(vencida.status).toBe(404);
  expect((await vencida.json()).error.code).toBe(-32001);

  // `initialize` com o id morto ainda no cabeçalho também precisa funcionar.
  const nova = await abrirSessao(antiga);
  expect(nova).not.toBe(antiga);
  const depois = await chamar(LISTAR, nova);
  expect(depois.status).toBe(200);
  expect(await depois.text()).toContain("buscar_legislacao");
});

test("GET e DELETE com sessão desconhecida respondem 404 com o código de sessão não encontrada", async () => {
  const id = crypto.randomUUID();
  for (const metodo of ["GET", "DELETE"]) {
    const resposta = await chamar(undefined, id, metodo);
    expect(resposta.status).toBe(404);
    expect((await resposta.json()).error.code).toBe(-32001);
  }
});

test("GET e DELETE sem sessão nenhuma respondem 400", async () => {
  for (const metodo of ["GET", "DELETE"]) {
    const resposta = await chamar(undefined, undefined, metodo);
    expect(resposta.status).toBe(400);
    expect((await resposta.json()).error.code).toBe(-32000);
  }
});

test("método que o transporte não atende responde 405, com ou sem sessão", async () => {
  for (const sessao of [crypto.randomUUID(), undefined]) {
    const resposta = await chamar(undefined, sessao, "PUT");
    expect(resposta.status).toBe(405);
    expect(resposta.headers.get("allow")).toBe("POST, GET, DELETE");
    await resposta.text();
  }
});

test("requisição sem sessão nenhuma continua 400", async () => {
  const resposta = await chamar(LISTAR);
  expect(resposta.status).toBe(400);
  expect((await resposta.json()).error.code).toBe(-32000);
});
