import { beforeAll, describe, expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import { SignJWT, createLocalJWKSet, errors, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { criarAvisoDeEmissorFora, criarConferencia, decidir, lerConfigDeLogin } from "./autorizacao";

// A conferência do token sem servidor: as chaves e o endereço de dados da pessoa são
// entregues pelo teste, que conta quantas vezes o emissor foi chamado.

const RECURSO = "https://mcp.exemplo.test/mcp";
const EMISSOR = "https://id.exemplo.test/api/auth";
const config = lerConfigDeLogin({ AUTH_EMISSOR: EMISSOR, AUTH_RECURSO: RECURSO })!;
const OPACO = "opacoQueValeNoEmissorDeTeste";

let chavePrivada: CryptoKey;
let chaveAlheia: CryptoKey;
let chavesLocais: JWTVerifyGetKey;

beforeAll(async () => {
  const par = await generateKeyPair("EdDSA", { extractable: true });
  chavePrivada = par.privateKey;
  chaveAlheia = (await generateKeyPair("EdDSA", { extractable: true })).privateKey;
  chavesLocais = createLocalJWKSet({ keys: [{ ...(await exportJWK(par.publicKey)), kid: "chave-1", alg: "EdDSA", use: "sig" }] });
});

function jwt(mudancas: { aud?: string | string[]; iss?: string; exp?: string; chave?: CryptoKey; kid?: string } = {}): Promise<string> {
  return new SignJWT({ scope: "openid email" })
    .setProtectedHeader({ alg: "EdDSA", kid: mudancas.kid ?? "chave-1" })
    .setIssuer(mudancas.iss ?? EMISSOR)
    .setAudience(mudancas.aud ?? RECURSO)
    .setSubject("pessoa-1")
    .setIssuedAt()
    .setExpirationTime(mudancas.exp ?? "5m")
    .sign(mudancas.chave ?? chavePrivada);
}

const pedido = (token?: string) => ({ headers: token === undefined ? {} : { authorization: `Bearer ${token}` } }) as IncomingMessage;

/** Monta a conferência com um emissor de mentira e diz quantas vezes ele foi chamado. */
function montar(opcoes: { chaves?: JWTVerifyGetKey; userinfo?: (req: { token: string }) => Response | Promise<Response>; teto?: number } = {}) {
  const chamadas = { chaves: 0, userinfo: 0 };
  const chaves: JWTVerifyGetKey = (cabecalho, token) => {
    chamadas.chaves += 1;
    return (opcoes.chaves ?? chavesLocais)(cabecalho, token);
  };
  const buscar = (async (_endereco: string, pedido: { headers: { authorization: string } }) => {
    chamadas.userinfo += 1;
    return (opcoes.userinfo ?? (() => Response.json({ sub: "pessoa-2" })))({ token: pedido.headers.authorization.slice(7) });
  }) as unknown as typeof fetch;
  return { conferir: criarConferencia(config, chaves, buscar, opcoes.teto), chamadas };
}

describe("token que não tem como valer é recusado sem chamar o emissor", () => {
  test("nem as chaves nem o endereço de dados são consultados", async () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const casos: Record<string, string> = {
      "texto com dois pontos": "abc.def.ghi",
      "sem assinatura": `${b64({ alg: "none" })}.${b64({ iss: EMISSOR, aud: RECURSO, sub: "p", exp: 9_999_999_999 })}.`,
      "algoritmo fora da lista": `${b64({ alg: "HS256" })}.${b64({ iss: EMISSOR, aud: RECURSO, exp: 9_999_999_999 })}.abc`,
      "de outro emissor": await jwt({ iss: "https://outro-emissor.test" }),
      "de outro recurso": await jwt({ aud: "https://outro.exemplo.test/mcp" }),
      "vencido": await jwt({ exp: "-1m" }),
      "opaco curto": "lixo",
      "opaco com caractere de fora": "isto não é um token de verdade",
      "opaco comprido demais": "a".repeat(600),
    };
    const { conferir, chamadas } = montar();
    for (const [nome, token] of Object.entries(casos)) {
      expect(`${nome}: ${(await conferir(pedido(token))).estado}`).toBe(`${nome}: invalido`);
      expect(conferir.consultaOEmissor(pedido(token))).toBe(false);
    }
    expect(chamadas).toEqual({ chaves: 0, userinfo: 0 });
  });

  test("sem cabeçalho é ausente; cabeçalho que não é Bearer é inválido", async () => {
    const { conferir, chamadas } = montar();
    expect((await conferir(pedido())).estado).toBe("ausente");
    expect((await conferir({ headers: { authorization: "Basic abc" } } as IncomingMessage)).estado).toBe("invalido");
    expect(chamadas).toEqual({ chaves: 0, userinfo: 0 });
  });
});

describe("JWT", () => {
  test("válido passa; com `aud` em lista, basta este recurso estar nela", async () => {
    const { conferir } = montar();
    expect(await conferir(pedido(await jwt()))).toMatchObject({ estado: "valido", formato: "jwt", pessoa: { sub: "pessoa-1" } });
    const comDois = await jwt({ aud: [RECURSO, `${EMISSOR}/oauth2/userinfo`] });
    expect((await conferir(pedido(comDois))).estado).toBe("valido");
  });

  test("assinado com outra chave, ou pedindo chave que o emissor não tem, é inválido", async () => {
    const { conferir } = montar();
    expect(await conferir(pedido(await jwt({ chave: chaveAlheia })))).toMatchObject({ estado: "invalido" });
    expect(await conferir(pedido(await jwt({ kid: "chave-9" })))).toEqual({ estado: "invalido", motivo: "ERR_JWKS_NO_MATCHING_KEY" });
  });

  test("chaves fora do alcance: o token fica sem conferência, não inválido", async () => {
    const falhas: Array<[unknown, string]> = [
      [new TypeError("fetch failed"), "sem resposta"],
      [Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" }), "sem resposta"],
      [new errors.JWKSTimeout(), "tempo esgotado"],
      [new errors.JOSEError("Expected 200 OK from the JSON Web Key Set HTTP response"), "resposta inesperada"],
      [new errors.JWKSInvalid("JSON Web Key Set malformed"), "resposta inesperada"],
    ];
    for (const [falha, motivo] of falhas) {
      const { conferir } = montar({ chaves: () => Promise.reject(falha) });
      expect(await conferir(pedido(await jwt()))).toEqual({ estado: "indisponivel", via: "chaves", motivo });
    }
  });
});

describe("token opaco", () => {
  test("vale quando o emissor diz quem é, e a resposta fica guardada", async () => {
    const { conferir, chamadas } = montar();
    expect(conferir.consultaOEmissor(pedido(OPACO))).toBe(true);
    expect(await conferir(pedido(OPACO))).toMatchObject({ estado: "valido", formato: "opaco", pessoa: { sub: "pessoa-2" } });
    expect(conferir.consultaOEmissor(pedido(OPACO))).toBe(false);
    expect((await conferir(pedido(OPACO))).estado).toBe("valido");
    expect(chamadas.userinfo).toBe(1);
  });

  test("recusado pelo emissor (400, 401, 403) é inválido", async () => {
    for (const status of [400, 401, 403]) {
      const { conferir } = montar({ userinfo: () => Response.json({ error: "invalid_token" }, { status }) });
      expect(`${status}: ${(await conferir(pedido(OPACO))).estado}`).toBe(`${status}: invalido`);
    }
  });

  test("emissor que não responde, responde erro ou outra coisa: sem conferência, e nada fica guardado", async () => {
    const falhas: Array<[() => Response | Promise<Response>, string]> = [
      [() => Promise.reject(new TypeError("fetch failed")), "sem resposta"],
      [() => Promise.reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })), "tempo esgotado"],
      [() => new Response("erro", { status: 500 }), "emissor respondeu 500"],
      [() => new Response("erro", { status: 503 }), "emissor respondeu 503"],
      [() => new Response("devagar", { status: 429 }), "emissor respondeu 429"],
      [() => new Response("não", { status: 404 }), "emissor respondeu 404"],
      [() => new Response("<html>fora do ar</html>", { status: 200 }), "resposta inesperada"],
      [() => new Response("null", { status: 200 }), "resposta inesperada"],
    ];
    for (const [userinfo, motivo] of falhas) {
      let fora = true;
      const { conferir, chamadas } = montar({ userinfo: () => (fora ? userinfo() : Response.json({ sub: "pessoa-2" })) });
      expect(await conferir(pedido(OPACO))).toEqual({ estado: "indisponivel", via: "userinfo", motivo });
      // O emissor voltou: o mesmo token é conferido de novo, e passa.
      fora = false;
      expect((await conferir(pedido(OPACO))).estado).toBe("valido");
      expect(chamadas.userinfo).toBe(2);
    }
  });
});

describe("enchente de token opaco inventado", () => {
  const inventado = (i: number) => `opacoInventadoParaEncher${String(i).padStart(4, "0")}`;
  const userinfo = ({ token }: { token: string }) =>
    token.startsWith("opacoQueVale") ? Response.json({ sub: `pessoa-${token.slice(-1)}` }) : Response.json({ error: "invalid_token" }, { status: 401 });

  test("não tira do lugar a conferência de quem tem token que vale", async () => {
    const { conferir, chamadas } = montar({ userinfo, teto: 4 });
    const validos = ["opacoQueValeNoEmissorDeTeste1", "opacoQueValeNoEmissorDeTeste2"];
    for (const token of validos) expect((await conferir(pedido(token))).estado).toBe("valido");
    for (let i = 0; i < 50; i++) expect((await conferir(pedido(inventado(i)))).estado).toBe("invalido");
    expect(chamadas.userinfo).toBe(52);
    // Os dois continuam guardados: nem chamada ao emissor, nem contagem na origem de rede.
    for (const token of validos) {
      expect(conferir.consultaOEmissor(pedido(token))).toBe(false);
      expect(await conferir(pedido(token))).toMatchObject({ estado: "valido", pessoa: { sub: `pessoa-${token.slice(-1)}` } });
    }
    expect(chamadas.userinfo).toBe(52);
  });

  test("o inválido mais recente continua guardado, e o guardado de inválidos não cresce além do teto", async () => {
    const { conferir, chamadas } = montar({ userinfo, teto: 4 });
    for (let i = 0; i < 50; i++) await conferir(pedido(inventado(i)));
    await conferir(pedido(inventado(49)));
    expect(chamadas.userinfo).toBe(50);
    expect(Array.from({ length: 50 }, (_, i) => conferir.consultaOEmissor(pedido(inventado(i)))).filter((c) => !c).length).toBeLessThanOrEqual(4);
  });

  test("válidos além do teto próprio não são guardados, e os já guardados ficam", async () => {
    const { conferir, chamadas } = montar({ userinfo, teto: 2 });
    for (const n of [1, 2, 3]) await conferir(pedido(`opacoQueValeNoEmissorDeTeste${n}`));
    expect(conferir.consultaOEmissor(pedido("opacoQueValeNoEmissorDeTeste1"))).toBe(false);
    expect(conferir.consultaOEmissor(pedido("opacoQueValeNoEmissorDeTeste2"))).toBe(false);
    expect(conferir.consultaOEmissor(pedido("opacoQueValeNoEmissorDeTeste3"))).toBe(true);
    expect((await conferir(pedido("opacoQueValeNoEmissorDeTeste3"))).estado).toBe("valido");
    expect(chamadas.userinfo).toBe(4);
  });
});

describe("o que fazer com o token sem conferência", () => {
  const sem = { estado: "indisponivel", via: "userinfo", motivo: "sem resposta" } as const;
  const chamada = (name: string) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });

  test("na conexão, é esperar: nunca recusar", () => {
    expect(decidir(config, sem, chamada("buscar_sumula"), "claude.ai")).toEqual({ acao: "aguardar", via: "userinfo", motivo: "sem resposta" });
  });

  test("por ferramenta, a pesquisa segue sem pessoa e a ferramenta de conta espera", () => {
    const porFerramenta = lerConfigDeLogin({ AUTH_EMISSOR: EMISSOR, AUTH_RECURSO: RECURSO, AUTH_MODO: "ferramenta" })!;
    expect(decidir(porFerramenta, sem, chamada("buscar_sumula"), "claude.ai")).toEqual({ acao: "seguir" });
    expect(decidir(porFerramenta, sem, chamada("minha_conta"), "claude.ai").acao).toBe("aguardar");
    expect(decidir(porFerramenta, sem, chamada("minha_conta"), "ChatGPT").acao).toBe("aguardar");
  });
});

describe("registro do emissor fora do ar", () => {
  test("uma linha por intervalo, com quantas conferências ficaram sem resposta", () => {
    const linhas: string[] = [];
    let agora = Date.parse("2027-01-02T12:00:00Z");
    const avisar = criarAvisoDeEmissorFora((l) => linhas.push(l), () => agora, 10_000);
    avisar("chaves", "sem resposta");
    for (let i = 0; i < 5; i++) avisar("userinfo", "emissor respondeu 503");
    expect(linhas.map((l) => JSON.parse(l))).toEqual([
      { evento: "emissor_fora", ts: "2027-01-02T12:00:00.000Z", via: "chaves", motivo: "sem resposta", ocorrencias: 1 },
    ]);
    agora += 10_000;
    avisar("userinfo", "tempo esgotado");
    expect(JSON.parse(linhas[1]!)).toEqual({ evento: "emissor_fora", ts: "2027-01-02T12:00:10.000Z", via: "userinfo", motivo: "tempo esgotado", ocorrencias: 6 });
    expect(linhas).toHaveLength(2);
  });
});
