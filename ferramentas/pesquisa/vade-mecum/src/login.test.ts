import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { caminhosDoDocumento, decidir, desafio, ferramentasChamadas, lerConfigDeLogin, resumoParaEnsaio } from "./autorizacao";
import { recadoDeReconexao } from "./cadastro-antigo";

// O servidor carrega o acervo antes de ouvir.
setDefaultTimeout(90_000);

// O padrão é login na conexão. O modo por ferramenta, em que a pesquisa continua aberta e só
// a ferramenta de conta pede login, fica como chave e é testado aqui também.
// O emissor aqui é de mentira: um servidor local que entrega a chave pública, e tokens
// assinados no próprio teste.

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
let EMISSOR = "";
let chavePrivada: CryptoKey;
let chaveAlheia: CryptoKey;
let emissor: ReturnType<typeof Bun.serve>;

interface Servidor {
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
    if (ok) return { url: `http://127.0.0.1:${porta}`, processo };
    await Bun.sleep(100);
  }
  throw new Error("o servidor HTTP não respondeu a tempo");
}

let porFerramenta: Servidor;
let porConexao: Servidor;
let desligado: Servidor;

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

function chamar(servidor: Servidor, corpo: unknown, cabecalhos: Record<string, string> = {}): Promise<Response> {
  return fetch(`${servidor.url}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...cabecalhos },
    body: JSON.stringify(corpo),
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "teste", version: "1.0" } },
};
const LISTAR = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
const ferramenta = (name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 3,
  method: "tools/call",
  params: { name, arguments: args },
});

/** A resposta vem como JSON ou como um evento SSE com o JSON dentro. */
async function resultado(resposta: Response): Promise<any> {
  const texto = await resposta.text();
  const json = texto.startsWith("{") ? texto : texto.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
  return JSON.parse(json);
}

beforeAll(async () => {
  const par = await generateKeyPair("EdDSA", { extractable: true });
  chavePrivada = par.privateKey;
  chaveAlheia = (await generateKeyPair("EdDSA", { extractable: true })).privateKey;
  const publica = { ...(await exportJWK(par.publicKey)), kid: "chave-1", alg: "EdDSA", use: "sig" };
  emissor = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const caminho = new URL(req.url).pathname;
      if (caminho === "/jwks") return Response.json({ keys: [publica] });
      // Token opaco: o emissor de mentira conhece um só.
      if (caminho === "/oauth2/userinfo") {
        return req.headers.get("authorization") === "Bearer opacoQueValeNoEmissorDeTeste"
          ? Response.json({ sub: "pessoa-2", email: "outra@exemplo.test", email_verified: true })
          : Response.json({ error: "invalid_token" }, { status: 401 });
      }
      return new Response("não", { status: 404 });
    },
  });
  EMISSOR = `http://127.0.0.1:${emissor.port}`;
  const base = { AUTH_EMISSOR: EMISSOR, AUTH_RECURSO: RECURSO };
  [porFerramenta, porConexao, desligado] = await Promise.all([
    subir({ ...base, AUTH_MODO: "ferramenta" }),
    subir({ ...base }),
    subir({ AUTH_EMISSOR: "" }),
  ]);
});

afterAll(() => {
  for (const s of [porFerramenta, porConexao, desligado]) s?.processo.kill();
  emissor?.stop(true);
});

describe("login desligado", () => {
  test("a ferramenta de conta não aparece e o documento de recurso não existe", async () => {
    const lista = await resultado(await chamar(desligado, LISTAR));
    expect(lista.result.tools.map((t: any) => t.name)).not.toContain("minha_conta");
    const doc = await fetch(`${desligado.url}/.well-known/oauth-protected-resource/mcp`);
    expect(doc.status).toBe(404);
  });
});

describe("login por ferramenta", () => {
  test("o documento de recurso aponta o emissor, no caminho do recurso e na raiz", async () => {
    for (const caminho of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const doc = await fetch(`${porFerramenta.url}${caminho}`);
      expect(doc.status).toBe(200);
      expect(await doc.json()).toMatchObject({ resource: RECURSO, authorization_servers: [EMISSOR] });
    }
  });

  test("conectar, listar e pesquisar continuam sem login", async () => {
    expect((await chamar(porFerramenta, INITIALIZE)).status).toBe(200);
    const lista = await resultado(await chamar(porFerramenta, LISTAR));
    const nomes = lista.result.tools.map((t: any) => t.name);
    expect(nomes).toContain("buscar_sumula");
    expect(nomes).toContain("minha_conta");
    const pesquisa = await chamar(porFerramenta, ferramenta("cobertura_da_base"));
    expect(pesquisa.status).toBe(200);
    expect((await resultado(pesquisa)).result.isError).not.toBe(true);
  });

  test("a ferramenta de conta sem login recebe 401 com o endereço do documento", async () => {
    const resposta = await chamar(porFerramenta, ferramenta("minha_conta"));
    expect(resposta.status).toBe(401);
    const cabecalho = resposta.headers.get("www-authenticate")!;
    expect(cabecalho).toStartWith("Bearer ");
    expect(cabecalho).toContain(`resource_metadata="https://mcp.exemplo.test/.well-known/oauth-protected-resource/mcp"`);
    expect(cabecalho).not.toContain("error=");
  });

  test("com token válido, a ferramenta de conta diz quem entrou", async () => {
    const resposta = await chamar(porFerramenta, ferramenta("minha_conta"), { authorization: `Bearer ${await token()}` });
    expect(resposta.status).toBe(200);
    const texto = (await resultado(resposta)).result.content[0].text;
    expect(texto).toContain("pessoa@exemplo.test (confirmado)");
    expect(texto).toContain("pessoa-1");
  });

  test("com token válido, a pesquisa continua respondendo", async () => {
    const resposta = await chamar(porFerramenta, ferramenta("cobertura_da_base"), { authorization: `Bearer ${await token()}` });
    expect(resposta.status).toBe(200);
  });

  test("token que não serve é 401 com invalid_token, mesmo em ferramenta aberta", async () => {
    const casos: Record<string, string> = {
      "de outro recurso": await token({ aud: "https://outro.exemplo.test/mcp" }),
      "de outro emissor": await token({ iss: "https://outro-emissor.test" }),
      "vencido": await token({ exp: "-1m" }),
      "assinado com outra chave": await token({ chave: chaveAlheia }),
      "que não é token": "abc.def.ghi",
      "opaco desconhecido": "opacoQueOEmissorNaoConhece",
      "opaco sem cara de token": "qualquer-coisa",
    };
    for (const [nome, valor] of Object.entries(casos)) {
      for (const chamada of [ferramenta("minha_conta"), ferramenta("cobertura_da_base")]) {
        const resposta = await chamar(porFerramenta, chamada, { authorization: `Bearer ${valor}` });
        expect(`${nome}: ${resposta.status}`).toBe(`${nome}: 401`);
        expect(resposta.headers.get("www-authenticate")).toContain(`error="invalid_token"`);
      }
    }
  });

  test("token opaco vale quando o emissor o reconhece, e só então", async () => {
    const boa = await chamar(porFerramenta, ferramenta("minha_conta"), { authorization: "Bearer opacoQueValeNoEmissorDeTeste" });
    expect(boa.status).toBe(200);
    expect((await resultado(boa)).result.content[0].text).toContain("outra@exemplo.test (confirmado)");
    const ruim = await chamar(porFerramenta, ferramenta("minha_conta"), { authorization: "Bearer opaco-inventado" });
    expect(ruim.status).toBe(401);
    expect(ruim.headers.get("www-authenticate")).toContain(`error="invalid_token"`);
  });

  test("token sem assinatura (alg none) é recusado", async () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const agora = Math.floor(Date.now() / 1000);
    const falso = `${b64({ alg: "none" })}.${b64({ iss: EMISSOR, aud: RECURSO, sub: "pessoa-1", exp: agora + 300 })}.`;
    const resposta = await chamar(porFerramenta, ferramenta("minha_conta"), { authorization: `Bearer ${falso}` });
    expect(resposta.status).toBe(401);
  });

  test("o ChatGPT recebe o aviso no resultado da ferramenta, não no 401", async () => {
    const resposta = await chamar(porFerramenta, ferramenta("minha_conta"), { "user-agent": "openai-mcp/1.0.0" });
    expect(resposta.status).toBe(200);
    const corpo = (await resultado(resposta)).result;
    expect(corpo.isError).toBe(true);
    expect(corpo._meta["mcp/www_authenticate"][0]).toContain(`error="insufficient_scope"`);
    expect(corpo._meta["mcp/www_authenticate"][0]).toContain("resource_metadata=");
  });

  test("a ferramenta de conta declara que pede login", async () => {
    const lista = await resultado(await chamar(porFerramenta, LISTAR));
    const conta = lista.result.tools.find((t: any) => t.name === "minha_conta");
    expect(conta.securitySchemes[0].type).toBe("oauth2");
    expect(conta._meta.securitySchemes[0].type).toBe("oauth2");
  });
});

describe("login na conexão", () => {
  test("sem token, nem conectar passa", async () => {
    for (const corpo of [INITIALIZE, LISTAR, ferramenta("cobertura_da_base")]) {
      const resposta = await chamar(porConexao, corpo);
      expect(resposta.status).toBe(401);
      expect(resposta.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
  });

  // Em conversa, o ChatGPT manda o identificador da pessoa; ao conectar, não manda.
  const EM_CONVERSA = { "user-agent": "openai-mcp/1.0.0 (Codex)", "x-openai-subject": "v1/pessoa" };

  test("cadastro anterior ao login recebe o recado em toda ferramenta, e nenhuma pesquisa", async () => {
    const inicio = await chamar(porConexao, INITIALIZE, EM_CONVERSA);
    expect(inicio.status).toBe(200);
    expect(inicio.headers.get("mcp-session-id")).toBeNull();
    const lista = await resultado(await chamar(porConexao, LISTAR, EM_CONVERSA));
    expect(lista.result.tools.length).toBeGreaterThan(5);
    for (const { name } of [...lista.result.tools, { name: "nao_existe" }]) {
      const { result } = await resultado(await chamar(porConexao, ferramenta(name, { query: "7" }), EM_CONVERSA));
      expect(result.isError).toBe(true);
      expect(result.content).toHaveLength(1);
      expect(result.content[0].text).toBe(recadoDeReconexao("ChatGPT", RECURSO));
    }
  });

  test("o recado não alcança sessão de quem entrou", async () => {
    const entrou = await chamar(porConexao, INITIALIZE, { authorization: `Bearer ${await token()}` });
    const sessao = { "mcp-session-id": entrou.headers.get("mcp-session-id")! };
    expect(sessao["mcp-session-id"]).toBeTruthy();
    const { result } = await resultado(await chamar(porConexao, ferramenta("cobertura_da_base"), { ...EM_CONVERSA, ...sessao }));
    expect(result.content[0].text).toBe(recadoDeReconexao("ChatGPT", RECURSO));
    for (const method of ["GET", "DELETE"]) {
      const r = await fetch(`${porConexao.url}/mcp`, { method, headers: { ...EM_CONVERSA, ...sessao, "mcp-protocol-version": "2025-06-18", accept: "text/event-stream" } });
      expect(r.status).toBe(405);
    }
  });

  // Em conversa, o Gemini se apresenta como "Gemini"; ao conectar, como "mcp".
  const GEMINI = { "user-agent": "Google", "mcp-protocol-version": "2025-11-25" };
  const apresentar = (name: string) => ({ ...INITIALIZE, params: { ...INITIALIZE.params, protocolVersion: "2025-11-25", clientInfo: { name, version: "1.0.0" } } });

  test("cadastro antigo do Gemini conecta em conversa e recebe o recado dele", async () => {
    const inicio = await chamar(porConexao, apresentar("Gemini"), GEMINI);
    expect(inicio.status).toBe(200);
    expect(inicio.headers.get("mcp-session-id")).toBeNull();
    expect((await chamar(porConexao, { jsonrpc: "2.0", method: "notifications/initialized" }, GEMINI)).status).toBe(202);
    const lista = await resultado(await chamar(porConexao, LISTAR, GEMINI));
    for (const { name } of lista.result.tools) {
      const { result } = await resultado(await chamar(porConexao, ferramenta(name, { query: "7" }), GEMINI));
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: recadoDeReconexao("Gemini", RECURSO) }]);
    }
    expect((await fetch(`${porConexao.url}/mcp`, { headers: { ...GEMINI, accept: "text/event-stream" } })).status).toBe(405);
  });

  test("lote e método que o recado não usa ficam em 401", async () => {
    for (const cabecalhos of [EM_CONVERSA, GEMINI]) {
      for (const corpo of [[LISTAR], [LISTAR, LISTAR], [], { ...LISTAR, method: "resources/list" }, { ...LISTAR, method: 3 }, {}]) {
        expect((await chamar(porConexao, corpo, cabecalhos)).status).toBe(401);
      }
    }
  });

  test("a primeira conexão do Gemini continua em 401", async () => {
    expect((await fetch(`${porConexao.url}/mcp`, { method: "HEAD", headers: { "user-agent": "Google" } })).status).toBe(401);
    for (const corpo of [apresentar("mcp"), [apresentar("Gemini")], { ...apresentar("Gemini"), params: {} }]) {
      expect((await chamar(porConexao, corpo, GEMINI)).status).toBe(401);
    }
    expect((await chamar(porConexao, apresentar("Gemini"), { ...GEMINI, authorization: "Bearer lixo" })).status).toBe(401);
  });

  test("conectar pela primeira vez e token que não serve continuam em 401", async () => {
    const casos: Record<string, string>[] = [
      { "user-agent": "openai-mcp/1.0.0" },
      { "user-agent": "openai-mcp/1.0.0", "x-openai-subject": "" },
      { "user-agent": "Claude-User", "x-openai-subject": "v1/pessoa" },
      { "user-agent": "Google" },
      { ...EM_CONVERSA, authorization: `Bearer ${await token({ exp: "-1m" })}` },
      { ...EM_CONVERSA, authorization: "Bearer lixo" },
      { ...EM_CONVERSA, authorization: "Basic abc" },
    ];
    for (const cabecalhos of casos) {
      const resposta = await chamar(porConexao, INITIALIZE, cabecalhos);
      expect(resposta.status).toBe(401);
      expect(resposta.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
  });

  test("com token, em conversa, o ChatGPT pesquisa de verdade", async () => {
    const { result } = await resultado(
      await chamar(porConexao, ferramenta("cobertura_da_base"), { ...EM_CONVERSA, authorization: `Bearer ${await token()}` }),
    );
    expect(result.isError).not.toBe(true);
    expect(result.content[0].text).not.toBe(recadoDeReconexao("ChatGPT", RECURSO));
  });

  test("com token, conecta e pesquisa", async () => {
    const cabecalho = { authorization: `Bearer ${await token()}` };
    expect((await chamar(porConexao, INITIALIZE, cabecalho)).status).toBe(200);
    expect((await chamar(porConexao, ferramenta("cobertura_da_base"), cabecalho)).status).toBe(200);
  });

  test("a saúde e o documento de recurso continuam abertos", async () => {
    expect((await fetch(`${porConexao.url}/health`)).status).toBe(200);
    expect((await fetch(`${porConexao.url}/.well-known/oauth-protected-resource/mcp`)).status).toBe(200);
  });
});

describe("regras, sem servidor", () => {
  const config = lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test/api/auth", AUTH_RECURSO: RECURSO, AUTH_MODO: "ferramenta" })!;

  test("sem AUTH_MODO, o login é na conexão", () => {
    expect(lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: RECURSO })!.modo).toBe("conexao");
  });

  test("sem emissor o login fica desligado; emissor sem recurso é erro de configuração", () => {
    expect(lerConfigDeLogin({})).toBeNull();
    expect(() => lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test" })).toThrow();
    expect(() => lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: RECURSO, AUTH_MODO: "talvez" })).toThrow();
  });

  test("as chaves públicas saem do emissor, salvo endereço próprio", () => {
    expect(config.jwks).toBe("https://id.test/api/auth/jwks");
    expect(lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: RECURSO, AUTH_JWKS: "https://k.test/j" })!.jwks).toBe("https://k.test/j");
  });

  test("recurso na raiz tem um caminho só para o documento", () => {
    const naRaiz = lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: "https://mcp.exemplo.test" })!;
    expect(caminhosDoDocumento(naRaiz)).toEqual(["/.well-known/oauth-protected-resource"]);
  });

  test("lote com uma ferramenta de conta no meio pede login", () => {
    const lote = [ferramenta("buscar_sumula"), ferramenta("minha_conta")];
    expect(ferramentasChamadas(lote)).toEqual(["buscar_sumula", "minha_conta"]);
    expect(decidir(config, { estado: "ausente" }, lote, "claude.ai").acao).toBe("recusar");
    expect(decidir(config, { estado: "ausente" }, [ferramenta("buscar_sumula")], "claude.ai").acao).toBe("seguir");
  });

  test("corpo que não é chamada não derruba a leitura", () => {
    for (const corpo of [undefined, null, "texto", 7, [null, 3], { method: "tools/call" }, { method: "tools/call", params: { name: 9 } }]) {
      expect(ferramentasChamadas(corpo)).toEqual([]);
    }
  });

  test("o registro do ensaio não guarda texto livre de quem chama", () => {
    const segredo = "segredo-123";
    const sujo = {
      method: segredo,
      [segredo]: 1,
      params: { name: segredo, [segredo]: 1, protocolVersion: segredo, clientInfo: { name: segredo, version: segredo }, _meta: { [segredo]: segredo } },
    };
    const catalogo = new Set(["buscar_sumula"]);
    for (const corpo of [sujo, [sujo], { ...sujo, method: "tools/call" }]) {
      expect(JSON.stringify(resumoParaEnsaio(corpo, catalogo))).not.toContain(segredo);
    }
    expect(resumoParaEnsaio(ferramenta("buscar_sumula"), catalogo)).toEqual({ metodos: ["tools/call"], ferramentas: ["buscar_sumula"], programas: [] });
    for (const corpo of [undefined, null, "texto", 7, [null, 3], { params: null }, { params: 4 }]) {
      expect(resumoParaEnsaio(corpo, catalogo)).toEqual({ metodos: [], ferramentas: [], programas: [] });
    }
  });

  test("o sinal pode ser forçado para o ensaio", () => {
    const so401 = lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: RECURSO, AUTH_SINAL: "401", AUTH_MODO: "ferramenta" })!;
    expect(decidir(so401, { estado: "ausente" }, ferramenta("minha_conta"), "ChatGPT").acao).toBe("recusar");
    const soResultado = lerConfigDeLogin({ AUTH_EMISSOR: "https://id.test", AUTH_RECURSO: RECURSO, AUTH_SINAL: "resultado", AUTH_MODO: "ferramenta" })!;
    expect(decidir(soResultado, { estado: "ausente" }, ferramenta("minha_conta"), "claude.ai").acao).toBe("seguir");
  });

  test("a descrição do erro não quebra o cabeçalho", () => {
    expect(desafio(config, { codigo: "invalid_token", descricao: 'a "b"\r\nc' })).not.toMatch(/[\r\n]/);
  });
});
