import { describe, expect, test } from "bun:test";
import { dadosDaPessoaNoToken } from "./auth";

const ana = { id: "ana", email: "ana@exemplo.test", emailVerified: true, name: "Ana" };

describe("nome e e-mail no token de acesso", () => {
  test("com os dois escopos vão os três campos", () => {
    expect(dadosDaPessoaNoToken({ user: ana, scopes: ["openid", "profile", "email", "offline_access"] })).toEqual({ email: "ana@exemplo.test", email_verified: true, name: "Ana" });
  });

  test("só `email`: vai o e-mail, não o nome", () => {
    expect(dadosDaPessoaNoToken({ user: ana, scopes: ["openid", "email"] })).toEqual({ email: "ana@exemplo.test", email_verified: true });
  });

  test("só `profile`: vai o nome, não o e-mail", () => {
    expect(dadosDaPessoaNoToken({ user: ana, scopes: ["openid", "profile"] })).toEqual({ name: "Ana" });
  });

  test("sem os escopos, ou sem escopo nenhum, não vai nada da pessoa", () => {
    expect(dadosDaPessoaNoToken({ user: ana, scopes: ["openid", "offline_access"] })).toEqual({});
    expect(dadosDaPessoaNoToken({ user: ana, scopes: [] })).toEqual({});
    expect(dadosDaPessoaNoToken({ user: ana })).toEqual({});
  });

  test("token sem pessoa não leva nada", () => {
    expect(dadosDaPessoaNoToken({ user: null, scopes: ["email", "profile"] })).toEqual({});
    expect(dadosDaPessoaNoToken({ scopes: ["email", "profile"] })).toEqual({});
  });
});
