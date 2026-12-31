import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";

// O Bun 1.3.0 recusa o tempo como segundo argumento do beforeAll; o limite vale
// para o arquivo inteiro, porque o servidor carrega o acervo antes de ouvir.
setDefaultTimeout(90_000);

// Consulta (POST) que chega com sessão vencida, ou sem sessão, é atendida assim mesmo: o
// serviço reinicia a cada mudança da base, e há cliente que recebe o 404, abre sessão nova
// e não repete a chamada. GET e DELETE com sessão vencida seguem 404 (spec MCP).

// A porta vem do sistema: sortear um número esbarrava, de vez em quando, numa porta já
// ocupada na máquina da CI, e o servidor saía com erro antes de qualquer teste.
let PORTA = 0;
let URL_MCP = "";

function portaLivre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const sonda = createServer();
    sonda.once("error", reject);
    sonda.listen(0, "127.0.0.1", () => {
      const { port } = sonda.address() as AddressInfo;
      sonda.close(() => resolve(port));
    });
  });
}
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
  PORTA = await portaLivre();
  URL_MCP = `http://127.0.0.1:${PORTA}/mcp`;
  processo = Bun.spawn(["bun", "run", "src/http.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    // O teto por IP baixo só alcança quem manda X-Openai-Subject: os outros testes não mandam.
    env: { ...process.env, PORT: String(PORTA), MCP_PATH: "/mcp", RATE_LIMIT_RPM: "60", RATE_LIMIT_IP_RPM: "6", VADE_MECUM_SEM_AQUECIMENTO: "1" },
    stdout: "ignore",
    stderr: "inherit",
  });
  // O acervo carrega no import; "está ouvindo" já quer dizer "está pronto".
  for (let i = 0; i < 600; i++) {
    if (processo.exitCode !== null) throw new Error(`o servidor HTTP saiu com código ${processo.exitCode}`);
    const ok = await fetch(`http://127.0.0.1:${PORTA}/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await Bun.sleep(100);
  }
  throw new Error("o servidor HTTP não subiu em 60 s");
});

afterAll(async () => {
  processo.kill();
  await processo.exited;
});

test("consulta com a sessão encerrada é atendida, e o cliente também consegue recomeçar", async () => {
  const antiga = await abrirSessao();
  const viva = await chamar(LISTAR, antiga);
  expect(viva.status).toBe(200);
  await viva.text();

  const encerrada = await chamar(undefined, antiga, "DELETE");
  expect(encerrada.status).toBe(200);

  const vencida = await chamar(LISTAR, antiga);
  expect(vencida.status).toBe(200);
  expect(vencida.headers.get("mcp-session-id")).toBeNull();
  expect(await vencida.text()).toContain("buscar_legislacao");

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
    for (const metodo of ["PUT", "PATCH"]) {
      const resposta = await chamar(undefined, sessao, metodo);
      expect(resposta.status).toBe(405);
      expect(resposta.headers.get("allow")).toBe("POST, GET, DELETE");
      await resposta.text();
    }
  }
});

test("método que o transporte não atende, com a sessão viva, responde 405 e a sessão continua", async () => {
  const sessao = await abrirSessao();
  for (const metodo of ["PUT", "PATCH"]) {
    const resposta = await chamar(undefined, sessao, metodo);
    expect(resposta.status).toBe(405);
    expect(resposta.headers.get("allow")).toContain("POST");
    await resposta.text();
  }
  const depois = await chamar(LISTAR, sessao);
  expect(depois.status).toBe(200);
  expect(await depois.text()).toContain("buscar_legislacao");
});

test("consulta sem sessão nenhuma é atendida", async () => {
  const resposta = await chamar(LISTAR);
  expect(resposta.status).toBe(200);
  expect(await resposta.text()).toContain("buscar_legislacao");
});

test("ferramenta chamada com sessão que o servidor não conhece devolve o resultado", async () => {
  // O que o conector do Gemini fazia depois de cada reinício do serviço.
  const morta = crypto.randomUUID();
  const chamada = {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "buscar_sumula", arguments: { query: "7", tribunal: "STJ" } },
  };
  for (let i = 0; i < 2; i++) {
    const resposta = await chamar(chamada, morta);
    expect(resposta.status).toBe(200);
    const texto = await resposta.text();
    expect(texto).toContain('"id":7');
    expect(texto).toContain("reexame de prova");
  }
  const aviso = await chamar({ jsonrpc: "2.0", method: "notifications/initialized" }, morta);
  expect(aviso.status).toBe(202);
});

test("trocar o X-Openai-Subject a cada chamada esbarra no teto do IP", async () => {
  const estados: number[] = [];
  for (let i = 0; i < 9; i++) {
    const resposta = await fetch(URL_MCP, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": "openai-mcp/1.0.0",
        "x-openai-subject": `v1/rotativo-${i}`,
      },
      body: JSON.stringify(INITIALIZE),
    });
    estados.push(resposta.status);
    await resposta.text();
  }
  expect(estados.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
  expect(estados.slice(6)).toEqual([429, 429, 429]);

  // Quem não manda o identificador segue na cota própria.
  const semIdentificador = await chamar(INITIALIZE);
  expect(semIdentificador.status).toBe(200);
  await semIdentificador.text();
});
