import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { connect, createServer, type AddressInfo } from "node:net";

// O servidor carrega o acervo antes de ouvir.
setDefaultTimeout(90_000);

// O corpo é lido antes de conferir o login. Sem teto, uma requisição anônima grande ocupava
// a memória da máquina, que também roda o serviço de login. Aqui sobem dois servidores de
// verdade: um com o teto padrão e sem login, outro com teto pequeno e login na conexão,
// para mostrar que o 413 sai antes do login e que o corpo no limite segue o caminho normal.

const PADRAO = 256 * 1024;
const PEQUENO = 2048;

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

interface Servidor {
  porta: number;
  url: string;
  processo: ReturnType<typeof Bun.spawn>;
}

async function subir(extra: Record<string, string>): Promise<Servidor> {
  const porta = await portaLivre();
  const processo = Bun.spawn(["bun", "run", "src/http.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(porta), MCP_PATH: "/mcp", VADE_MECUM_SEM_AQUECIMENTO: "1", ...extra },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 600; i++) {
    if (processo.exitCode !== null) throw new Error(`o servidor HTTP saiu com código ${processo.exitCode}`);
    const ok = await fetch(`http://127.0.0.1:${porta}/health`).then((r) => r.ok, () => false);
    if (ok) return { porta, url: `http://127.0.0.1:${porta}/mcp`, processo };
    await Bun.sleep(100);
  }
  throw new Error("o servidor HTTP não respondeu a tempo");
}

/** Um `tools/list` válido com exatamente `bytes` bytes: o recheio vai no `id`, que pode ser texto. */
function pedidoDe(bytes: number): string {
  const molde = { jsonrpc: "2.0", id: "", method: "tools/list", params: {} };
  const corpo = JSON.stringify({ ...molde, id: "a".repeat(bytes - JSON.stringify(molde).length) });
  expect(Buffer.byteLength(corpo)).toBe(bytes);
  return corpo;
}

function chamar(servidor: Servidor, corpo: string): Promise<Response> {
  return fetch(servidor.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: corpo,
    // O 413 fecha a conexão; sem isto o cliente do Bun às vezes a reaproveita na chamada seguinte.
    keepalive: false,
  });
}

/**
 * Manda bytes crus e devolve o que o servidor respondeu até fechar a conexão. Se ele não
 * fechar, a promessa não resolve e o teste cai por tempo: fechar faz parte do que se confere.
 */
function cru(servidor: Servidor, pedido: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const soquete = connect(servidor.porta, "127.0.0.1", () => soquete.write(pedido));
    let resposta = "";
    soquete.on("data", (c) => (resposta += c.toString("utf8")));
    soquete.on("error", reject);
    soquete.on("close", () => resolve(resposta));
  });
}

const cabecalhos = (servidor: Servidor, extra: string) =>
  `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${servidor.porta}\r\nContent-Type: application/json\r\n` +
  `Accept: application/json, text/event-stream\r\n${extra}\r\n\r\n`;

let padrao: Servidor;
let pequeno: Servidor;

beforeAll(async () => {
  [padrao, pequeno] = await Promise.all([
    subir({ AUTH_EMISSOR: "", CORPO_MAX_BYTES: "" }),
    // O emissor não precisa existir: sem token, a recusa sai sem consultar ninguém.
    subir({ AUTH_EMISSOR: "http://127.0.0.1:9", AUTH_RECURSO: "https://mcp.exemplo.test/mcp", CORPO_MAX_BYTES: String(PEQUENO) }),
  ]);
});

afterAll(() => {
  for (const s of [padrao, pequeno]) s?.processo.kill();
});

describe("teto padrão, de 256 KiB", () => {
  test("o corpo no limite é atendido", async () => {
    const resposta = await chamar(padrao, pedidoDe(PADRAO));
    expect(resposta.status).toBe(200);
    const texto = await resposta.text();
    expect(texto).toContain("buscar_legislacao");
  });

  test("um byte acima do limite é 413, com erro JSON-RPC", async () => {
    const resposta = await chamar(padrao, pedidoDe(PADRAO + 1));
    expect(resposta.status).toBe(413);
    const erro = await resposta.json();
    expect(erro).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32000 } });
    expect(erro.error.message).toContain(String(PADRAO));
  });

  test("o servidor segue atendendo depois de recusar", async () => {
    // O servidor fecha a conexão depois do 413. O cliente do teste pode ainda ter esse
    // soquete guardado e tentar reaproveitá-lo: a primeira tentativa cai com "conexão
    // fechada" sem que o servidor tenha parado. O que se confere é que ele atende.
    let resposta: Response | null = null;
    for (let tentativa = 0; tentativa < 3 && !resposta; tentativa += 1) {
      resposta = await chamar(padrao, pedidoDe(300)).catch(() => null);
    }
    expect(resposta?.status).toBe(200);
    await resposta?.text();
  });
});

describe("teto configurado e login na conexão", () => {
  test("o corpo no limite segue para o login: 401 sem token", async () => {
    const resposta = await chamar(pequeno, pedidoDe(PEQUENO));
    expect(resposta.status).toBe(401);
    expect(resposta.headers.get("www-authenticate")).toBeTruthy();
    await resposta.text();
  });

  test("acima do limite é 413 antes do login", async () => {
    const resposta = await chamar(pequeno, pedidoDe(PEQUENO + 1));
    expect(resposta.status).toBe(413);
    expect(resposta.headers.get("www-authenticate")).toBeNull();
    await resposta.text();
  });

  test("Content-Length acima do limite é 413 sem esperar o corpo, e a conexão fecha", async () => {
    // Nenhum byte de corpo é enviado: se o servidor esperasse por ele, não responderia.
    const resposta = await cru(pequeno, cabecalhos(pequeno, "Content-Length: 1000000000"));
    expect(resposta).toStartWith("HTTP/1.1 413");
    expect(resposta).toContain('"jsonrpc":"2.0"');
  });

  test("corpo em pedaços, sem Content-Length, para de ser lido ao passar do limite", async () => {
    // Um pedaço só, maior que o teto, e o corpo nunca termina (falta o pedaço final, de
    // tamanho zero): a resposta tem de sair mesmo assim, e a conexão, fechar.
    const pedaco = "a".repeat(PEQUENO * 2);
    const pedido = cabecalhos(pequeno, "Transfer-Encoding: chunked") + `${pedaco.length.toString(16)}\r\n${pedaco}\r\n`;
    const resposta = await cru(pequeno, pedido);
    expect(resposta).toStartWith("HTTP/1.1 413");
  });
});
