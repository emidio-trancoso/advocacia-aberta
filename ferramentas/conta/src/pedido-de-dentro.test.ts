import { expect, test } from "bun:test";

import { pedidoDeDentro } from "./auth";

test("pedido direto ao serviço, sem passar pelo Caddy, é de dentro", () => {
  expect(pedidoDeDentro(new Request("http://127.0.0.1:3010/api/auth/oauth2/userinfo"))).toBe(true);
  expect(pedidoDeDentro(new Request("http://localhost:3010/api/auth/oauth2/userinfo"))).toBe(true);
});

test("pedido que passou pelo Caddy, ou com nome público, não é de dentro", () => {
  const comProxy = new Request("http://127.0.0.1:3010/api/auth/oauth2/userinfo", { headers: { "x-forwarded-for": "203.0.113.9" } });
  expect(pedidoDeDentro(comProxy)).toBe(false);
  const comNomeRepassado = new Request("http://127.0.0.1:3010/x", { headers: { "x-forwarded-host": "conta.exemplo.test" } });
  expect(pedidoDeDentro(comNomeRepassado)).toBe(false);
  expect(pedidoDeDentro(new Request("https://conta.exemplo.test/api/auth/oauth2/userinfo"))).toBe(false);
});
