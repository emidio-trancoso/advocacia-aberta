import { describe, expect, test } from "bun:test";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { ConfigDeLogin, Pessoa } from "./autorizacao.js";
import { responderMinhaConta } from "./conta.js";

// Com pessoa identificada a configuração do login não é consultada.
const CONFIG = {} as ConfigDeLogin;
const responder = (pessoa: Pessoa): string => {
  const authInfo = { token: "t", clientId: "cliente-de-teste", scopes: [...pessoa.escopos], extra: { pessoa } } as unknown as AuthInfo;
  const resposta = responderMinhaConta(CONFIG, authInfo);
  expect(resposta.isError).toBeUndefined();
  return (resposta.content[0] as { text: string }).text;
};
const base = { sub: "pessoa-1", emissor: "https://conta.exemplo.test/api/auth" };

describe("minha_conta e o que o token traz", () => {
  test("com e-mail e nome, mostra os dois", () => {
    const texto = responder({ ...base, email: "pessoa@exemplo.test", emailVerificado: true, nome: "Pessoa de Teste", escopos: ["openid", "profile", "email"] });
    expect(texto).toContain("- E-mail: pessoa@exemplo.test (confirmado)");
    expect(texto).toContain("- Nome: Pessoa de Teste");
  });

  test("aplicativo que não pediu o e-mail: a resposta diz isso, sem quebrar e sem linha de nome", () => {
    const texto = responder({ ...base, escopos: ["openid", "offline_access"] });
    expect(texto).toContain("- E-mail: o aplicativo não pediu essa informação ao conectar");
    expect(texto).not.toContain("- Nome:");
    expect(texto).not.toContain("undefined");
    expect(texto).toContain("- Identificador da conta: pessoa-1");
  });

  test("token opaco, sem lista de permissões: não afirma o motivo da falta", () => {
    expect(responder({ ...base, escopos: [] })).toContain("- E-mail: o login não informou");
  });
});
