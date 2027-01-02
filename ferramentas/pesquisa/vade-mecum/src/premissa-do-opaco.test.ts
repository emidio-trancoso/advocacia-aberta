import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { criarConferencia, lerConfigDeLogin } from "./autorizacao";

// O token opaco não traz destinatário, e o conector o aceita pelo que o emissor responde.
// Isso só é seguro enquanto valerem as premissas abaixo (ver o comentário da conferência de
// opaco, em autorizacao.ts). Se um destes testes quebrar, a resposta não é ajustar o teste:
// é rever a conferência do token opaco antes de publicar.

const raiz = new URL("../../../../", import.meta.url);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");
const variavel = (unidade: string, nome: string): string | undefined =>
  new RegExp(`^Environment=${nome}=(.*)$`, "m").exec(unidade)?.[1]?.trim();

test("o emissor serve um recurso só, e é este conector", () => {
  const recursos = variavel(ler("implantacao/conta.service"), "CONTA_RECURSOS")?.split(",").map((r) => r.trim()).filter(Boolean);
  const recurso = variavel(ler("implantacao/vade-mecum-mcp.service"), "AUTH_RECURSO");
  expect(recurso).toBeTruthy();
  // Com um segundo recurso, um token sem destinatário pedido por um programa do outro MCP
  // passaria aqui: é a hora de exigir `resource` ou de conferir de quem é o token.
  expect(recursos).toEqual([recurso!]);
});

test("o emissor continua emitindo JWT para todo token pedido com recurso", () => {
  const emissor = ler("ferramentas/conta/src/auth.ts");
  expect(emissor).toContain("resources: [...config.recursos]");
  // Com o JWT desligado, o token de outro recurso também sairia opaco.
  expect(emissor).not.toContain("disableJwtPlugin");
  // Token opaco com outro formato deixaria de ter a cara que o conector espera.
  expect(emissor).not.toContain("generateOpaqueAccessToken");
  expect(emissor).not.toContain("opaqueAccessToken");
});

test("token de três partes nunca vai ao endereço de dados da pessoa", async () => {
  // O endereço de dados da pessoa aceita qualquer token do emissor com `openid`, inclusive o
  // JWT emitido para outro recurso. Se um JWT pudesse ser conferido por ali, o `aud` não
  // valeria nada. Aqui o emissor de mentira diz sim a tudo, e mesmo assim não é consultado.
  const config = lerConfigDeLogin({ AUTH_EMISSOR: "https://id.exemplo.test/api/auth", AUTH_RECURSO: "https://mcp.exemplo.test/mcp" })!;
  const par = await generateKeyPair("EdDSA", { extractable: true });
  const chaves = createLocalJWKSet({ keys: [{ ...(await exportJWK(par.publicKey)), kid: "chave-1", alg: "EdDSA" }] });
  let consultas = 0;
  const buscar = (async () => {
    consultas += 1;
    return Response.json({ sub: "pessoa-1" });
  }) as unknown as typeof fetch;
  const conferir = criarConferencia(config, chaves, buscar);

  const deOutroRecurso = await new SignJWT({ scope: "openid" })
    .setProtectedHeader({ alg: "EdDSA", kid: "chave-1" })
    .setIssuer(config.emissor)
    .setAudience(["https://outro.exemplo.test/mcp", `${config.emissor}/oauth2/userinfo`])
    .setSubject("pessoa-1")
    .setExpirationTime("5m")
    .sign(par.privateKey);
  for (const token of [deOutroRecurso, "a.b.c", `${"a".repeat(30)}.${"b".repeat(30)}.${"c".repeat(30)}`]) {
    const pedido = { headers: { authorization: `Bearer ${token}` } } as IncomingMessage;
    expect((await conferir(pedido)).estado).toBe("invalido");
    expect(conferir.consultaOEmissor(pedido)).toBe(false);
  }
  expect(consultas).toBe(0);
});
