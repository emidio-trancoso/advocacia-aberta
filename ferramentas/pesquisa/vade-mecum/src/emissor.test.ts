import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

// O servidor carrega o acervo antes de ouvir.
setDefaultTimeout(90_000);

// O que o conector aceita do emissor, e o que faz quando o emissor some. O emissor aqui é
// de mentira: um servidor local com dois endereços de chaves e de dados da pessoa, um que
// responde sempre ("fixo") e um que o teste tira do ar e põe de volta ("oscila").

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

const RECURSO = "https://mcp.exemplo.test/mcp";
const OPACO = "opacoQueValeNoEmissorDeTeste";
const OUTRO_OPACO = "opacoQueTambemValeNoEmissor";
let EMISSOR = "";
let chavePrivada: CryptoKey;
let chaveAlheia: CryptoKey;
let emissor: ReturnType<typeof Bun.serve>;
let foraDoAr = false;

interface Servidor {
  url: string;
  processo: ReturnType<typeof Bun.spawn>;
}

// Todo processo que o teste abriu, para nenhum ficar vivo se a subida falhar no meio.
const abertos: Array<ReturnType<typeof Bun.spawn>> = [];

async function subir(extra: Record<string, string>): Promise<Servidor> {
  const porta = await portaLivre();
  const processo = Bun.spawn(["bun", "run", "src/http.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(porta), MCP_PATH: "/mcp", VADE_MECUM_SEM_AQUECIMENTO: "1", AUTH_RECURSO: RECURSO, ...extra },
    stdout: "pipe",
    stderr: "inherit",
  });
  abertos.push(processo);
  for (let i = 0; i < 600; i++) {
    if (processo.exitCode !== null) throw new Error(`o servidor HTTP saiu com código ${processo.exitCode}`);
    const ok = await fetch(`http://127.0.0.1:${porta}/health`).then((r) => r.ok, () => false);
    if (ok) return { url: `http://127.0.0.1:${porta}`, processo };
    await Bun.sleep(100);
  }
  throw new Error("o servidor HTTP não respondeu a tempo");
}

/** Para o servidor e devolve o que ele escreveu na saída padrão. */
async function parar(servidor: Servidor): Promise<string> {
  servidor.processo.kill();
  return new Response(servidor.processo.stdout as ReadableStream).text();
}

async function token(mudancas: { aud?: string; iss?: string; exp?: string; chave?: CryptoKey; sub?: string } = {}): Promise<string> {
  return new SignJWT({ scope: "openid email", email: "pessoa@exemplo.test", email_verified: true, azp: "cliente-de-teste" })
    .setProtectedHeader({ alg: "EdDSA", kid: "chave-1" })
    .setIssuer(mudancas.iss ?? EMISSOR)
    .setAudience(mudancas.aud ?? RECURSO)
    .setSubject(mudancas.sub ?? "pessoa-1")
    .setIssuedAt()
    .setExpirationTime(mudancas.exp ?? "5m")
    .sign(mudancas.chave ?? chavePrivada);
}

const LISTAR = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

function chamar(servidor: Servidor, credencial?: string, cabecalhos: Record<string, string> = {}): Promise<Response> {
  return fetch(`${servidor.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(credencial ? { authorization: `Bearer ${credencial}` } : {}),
      ...cabecalhos,
    },
    body: JSON.stringify(LISTAR),
  });
}

/** 503 de emissor fora do ar: pede para tentar de novo e não manda a pessoa entrar de novo. */
function esperarEmissor(resposta: Response): void {
  expect(resposta.status).toBe(503);
  expect(Number(resposta.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(resposta.headers.get("www-authenticate")).toBeNull();
}

function recusar(resposta: Response): void {
  expect(resposta.status).toBe(401);
  expect(resposta.headers.get("www-authenticate")).toContain(`error="invalid_token"`);
  expect(resposta.headers.get("www-authenticate")).toContain("resource_metadata=");
}

let oscila: Servidor;
let semEmissor: Servidor;
let cotaCurta: Servidor;

beforeAll(async () => {
  const par = await generateKeyPair("EdDSA", { extractable: true });
  chavePrivada = par.privateKey;
  chaveAlheia = (await generateKeyPair("EdDSA", { extractable: true })).privateKey;
  const publica = { ...(await exportJWK(par.publicKey)), kid: "chave-1", alg: "EdDSA", use: "sig" };
  const opacos: Record<string, string> = { [`Bearer ${OPACO}`]: "pessoa-2", [`Bearer ${OUTRO_OPACO}`]: "pessoa-3" };
  emissor = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const [, qual, ...resto] = new URL(req.url).pathname.split("/");
      if (qual === "oscila" && foraDoAr) return new Response("fora do ar", { status: 503 });
      const caminho = resto.join("/");
      if (caminho === "jwks") return Response.json({ keys: [publica] });
      if (caminho === "userinfo") {
        const sub = opacos[req.headers.get("authorization") ?? ""];
        return sub ? Response.json({ sub, email: "outra@exemplo.test", email_verified: true }) : Response.json({ error: "invalid_token" }, { status: 401 });
      }
      return new Response("não", { status: 404 });
    },
  });
  EMISSOR = `http://127.0.0.1:${emissor.port}`;
  const enderecos = (qual: string) => ({ AUTH_EMISSOR: EMISSOR, AUTH_JWKS: `${EMISSOR}/${qual}/jwks`, AUTH_USERINFO: `${EMISSOR}/${qual}/userinfo` });
  // Porta em que ninguém ouve: a conexão é recusada na hora.
  const fechada = `http://127.0.0.1:${await portaLivre()}`;
  [oscila, semEmissor, cotaCurta] = await Promise.all([
    subir(enderecos("oscila")),
    subir({ AUTH_EMISSOR: EMISSOR, AUTH_JWKS: `${fechada}/jwks`, AUTH_USERINFO: `${fechada}/userinfo` }),
    subir({ ...enderecos("fixo"), RATE_LIMIT_RPM: "3", RATE_LIMIT_IP_RPM: "5" }),
  ]);
});

afterAll(() => {
  for (const processo of abertos) processo.kill();
  emissor?.stop(true);
});

// Os testes deste bloco correm na ordem: o emissor começa fora do ar, volta, e cai de novo.
describe("emissor que sai do ar e volta", () => {
  test("fora do ar e sem chave guardada: 503 para token que poderia valer, 401 para o que não poderia", async () => {
    foraDoAr = true;
    esperarEmissor(await chamar(oscila, await token()));
    esperarEmissor(await chamar(oscila, OPACO));
    // Nada disto chega ao emissor: quem manda lixo não consegue o 503.
    for (const lixo of ["lixo", "abc.def.ghi", await token({ exp: "-1m" }), await token({ aud: "https://outro.exemplo.test/mcp" })]) {
      recusar(await chamar(oscila, lixo));
    }
    // Sem token, continua sendo o convite a entrar.
    const semToken = await chamar(oscila);
    expect(semToken.status).toBe(401);
    expect(semToken.headers.get("www-authenticate")).not.toContain("error=");
  });

  test("o emissor voltou: o mesmo login passa, sem autorizar de novo", async () => {
    foraDoAr = false;
    expect((await chamar(oscila, await token())).status).toBe(200);
    expect((await chamar(oscila, OPACO)).status).toBe(200);
  });

  test("com o emissor no ar: vencido, de outro emissor, de outra chave e de outro recurso são 401", async () => {
    const casos: Record<string, string> = {
      "vencido": await token({ exp: "-1m" }),
      "de outro emissor": await token({ iss: "https://outro-emissor.test" }),
      "de outro emissor e de outra chave": await token({ iss: "https://outro-emissor.test", chave: chaveAlheia }),
      "assinado com outra chave": await token({ chave: chaveAlheia }),
      "de outro recurso": await token({ aud: "https://outro.exemplo.test/mcp" }),
      "opaco que o emissor não conhece": "opacoQueOEmissorNaoConhece",
    };
    for (const [nome, valor] of Object.entries(casos)) {
      const resposta = await chamar(oscila, valor);
      expect(`${nome}: ${resposta.status}`).toBe(`${nome}: 401`);
      recusar(resposta);
    }
  });

  test("fora do ar com a chave guardada: o JWT válido segue passando", async () => {
    foraDoAr = true;
    expect((await chamar(oscila, await token())).status).toBe(200);
    expect((await chamar(oscila, await token({ sub: "pessoa-9" }))).status).toBe(200);
    // O JWT que não serve continua recusado: a chave guardada basta para dizer isso.
    recusar(await chamar(oscila, await token({ chave: chaveAlheia })));
    recusar(await chamar(oscila, await token({ exp: "-1m" })));
  });

  test("fora do ar: token opaco ainda não conferido é 503; o conferido há pouco segue", async () => {
    esperarEmissor(await chamar(oscila, OUTRO_OPACO));
    expect((await chamar(oscila, OPACO)).status).toBe(200);
    foraDoAr = false;
    expect((await chamar(oscila, OUTRO_OPACO)).status).toBe(200);
  });

  test("a queda fica no registro, sem token nem e-mail", async () => {
    const saida = await parar(oscila);
    const eventos = saida.split("\n").filter((l) => l.includes(`"emissor_fora"`)).map((l) => JSON.parse(l));
    expect(eventos.length).toBeGreaterThan(0);
    expect(eventos[0]).toMatchObject({ evento: "emissor_fora", via: "chaves", motivo: "resposta inesperada", ocorrencias: 1 });
    for (const evento of eventos) expect(Object.keys(evento).sort()).toEqual(["evento", "motivo", "ocorrencias", "ts", "via"]);
    expect(saida).not.toContain(OPACO);
    expect(saida).not.toContain(OUTRO_OPACO);
    expect(saida).not.toContain("exemplo.test");
  });
});

describe("emissor que não atende", () => {
  test("JWT e token opaco recebem 503 com Retry-After, sem WWW-Authenticate", async () => {
    esperarEmissor(await chamar(semEmissor, await token()));
    esperarEmissor(await chamar(semEmissor, OPACO));
  });

  test("token que não tem como valer e falta de token continuam em 401", async () => {
    recusar(await chamar(semEmissor, "lixo"));
    recusar(await chamar(semEmissor, await token({ exp: "-1m" })));
    expect((await chamar(semEmissor)).status).toBe(401);
  });

  test("a saúde e o documento de recurso não dependem do emissor", async () => {
    expect((await fetch(`${semEmissor.url}/health`)).status).toBe(200);
    expect((await fetch(`${semEmissor.url}/.well-known/oauth-protected-resource/mcp`)).status).toBe(200);
  });
});

describe("limite por conta", () => {
  // A cota é de 3 por minuto por ator, e o teto do IP, de 5.
  const de = (ip: string, programa: string) => ({ "x-forwarded-for": ip, "user-agent": programa });

  test("a mesma conta, de vários IPs e vários assistentes, para na cota dela", async () => {
    const origens = [
      de("203.0.113.7", "Claude-User"),
      de("198.51.100.9", "openai-mcp/1.0.0"),
      de("192.0.2.44", "claude-code/2.0"),
      de("203.0.113.99", "Google"),
      de("198.51.100.77", "Claude-User"),
    ];
    const respostas: number[] = [];
    // Um token novo a cada chamada, como depois de uma renovação: a chave é a conta.
    for (const origem of origens) respostas.push((await chamar(cotaCurta, await token({ sub: "conta-a" }), origem)).status);
    expect(respostas).toEqual([200, 200, 200, 429, 429]);
  });

  test("outra conta, do mesmo IP, tem a cota dela", async () => {
    expect((await chamar(cotaCurta, await token({ sub: "conta-b" }), de("203.0.113.7", "Claude-User"))).status).toBe(200);
  });

  test("várias contas pelo mesmo IP não esbarram no teto do IP", async () => {
    const respostas: number[] = [];
    for (let i = 0; i < 8; i++) {
      respostas.push((await chamar(cotaCurta, await token({ sub: `conta-do-mesmo-ip-${i}` }), de("192.0.2.200", "Claude-User"))).status);
    }
    expect(respostas).toEqual(Array(8).fill(200));
  });

  test("com token opaco a chave também é a conta", async () => {
    const respostas: number[] = [];
    for (const ip of ["203.0.113.21", "203.0.113.22", "203.0.113.23", "203.0.113.24"]) {
      respostas.push((await chamar(cotaCurta, OPACO, de(ip, "Claude-User"))).status);
    }
    expect(respostas).toEqual([200, 200, 200, 429]);
  });

  test("sem login que valha, a chave continua sendo a origem de rede", async () => {
    const respostas: number[] = [];
    for (let i = 0; i < 5; i++) respostas.push((await chamar(cotaCurta, "lixo", de("192.0.2.150", "Claude-User"))).status);
    expect(respostas).toEqual([401, 401, 401, 429, 429]);
  });
});

describe("assinatura forjada e teto das contas, no servidor", () => {
  const de = (ip: string) => ({ "x-forwarded-for": ip, "user-agent": "Claude-User" });

  test("JWT de campos certos e assinatura errada: 401 até a cota do IP, depois 429, sem barrar quem chega por outro IP", async () => {
    const respostas: number[] = [];
    for (let i = 0; i < 6; i++) respostas.push((await chamar(cotaCurta, await token({ chave: chaveAlheia }), de("192.0.2.77"))).status);
    expect(respostas).toEqual([401, 401, 401, 429, 429, 429]);
    // Com a cota do IP cheia, nenhuma assinatura vinda dele é conferida, nem a boa.
    expect((await chamar(cotaCurta, await token({ sub: "conta-do-ip-barrado" }), de("192.0.2.77"))).status).toBe(429);
    expect((await chamar(cotaCurta, await token({ sub: "conta-do-ip-barrado" }), de("192.0.2.78"))).status).toBe(200);
  });

  test("as contas somadas param no teto do processo, com Retry-After", async () => {
    const enderecos = { AUTH_EMISSOR: EMISSOR, AUTH_JWKS: `${EMISSOR}/fixo/jwks`, AUTH_USERINFO: `${EMISSOR}/fixo/userinfo` };
    const servidor = await subir({ ...enderecos, RATE_LIMIT_CONTAS_RPM: "4" });
    {
      const respostas: Response[] = [];
      for (let i = 0; i < 6; i++) respostas.push(await chamar(servidor, await token({ sub: `conta-${i}` }), de(`198.51.100.${i}`)));
      expect(respostas.map((r) => r.status)).toEqual([200, 200, 200, 200, 429, 429]);
      const espera = Number(respostas[4]!.headers.get("retry-after"));
      expect(espera).toBeGreaterThan(0);
      expect(espera).toBeLessThanOrEqual(60);
      // Quem não entrou não esbarra nele: recebe o convite a entrar, não 429.
      expect((await chamar(servidor, undefined, de("198.51.100.200"))).status).toBe(401);
      const saida = await parar(servidor);
      const avisos = saida.split("\n").filter((l) => l.includes(`"teto_das_contas"`));
      expect(avisos).toHaveLength(1);
      expect(JSON.parse(avisos[0]!)).toMatchObject({ evento: "teto_das_contas", teto: 4 });
    }
  });
});
