import { afterEach, expect, spyOn, test } from "bun:test";
import { lerConfig } from "./config";
import { enviarCodigo } from "./email";

const AMBIENTE = {
  CONTA_URL: "https://conta.exemplo.test",
  CONTA_SEGREDO: "x".repeat(32),
  CONTA_RECURSOS: "https://mcp.exemplo.test/mcp",
};
const COM_ENVIO = { ...AMBIENTE, CUSTOMERIO_TOKEN: "token-de-teste", CUSTOMERIO_ESPACO: "123" };

const registro = spyOn(console, "error").mockImplementation(() => {});
afterEach(() => registro.mockClear());

function servidor(resposta: () => Promise<Response>) {
  const pedidos: { url: string; init: RequestInit }[] = [];
  const enviar = (async (url: string, init: RequestInit) => {
    pedidos.push({ url, init });
    return resposta();
  }) as unknown as typeof fetch;
  return { pedidos, enviar };
}

test("o envio só liga com o token e o espaço de trabalho", () => {
  expect(lerConfig(AMBIENTE).customerio).toBeNull();
  expect(lerConfig({ ...AMBIENTE, CUSTOMERIO_TOKEN: "t" }).customerio).toBeNull();
  expect(lerConfig({ ...AMBIENTE, CUSTOMERIO_ESPACO: "123" }).customerio).toBeNull();
  expect(lerConfig(COM_ENVIO).customerio).toEqual({ token: "token-de-teste", espaco: "123" });
});

test("o pedido leva o código só no corpo, sem perfil da pessoa, rastreio nem guarda", async () => {
  const { pedidos, enviar } = servidor(async () => Response.json({ delivery_id: "1" }));
  await enviarCodigo(lerConfig(COM_ENVIO), "pessoa@exemplo.test", "482913", enviar);
  expect(pedidos).toHaveLength(1);
  expect(pedidos[0]!.url).toBe("https://api.customer.io/v1/send/email");
  const cabecalhos = new Headers(pedidos[0]!.init.headers);
  expect(cabecalhos.get("authorization")).toBe("Bearer token-de-teste");
  expect(cabecalhos.get("x-workspace-id")).toBe("123");
  const corpo = JSON.parse(String(pedidos[0]!.init.body));
  expect(corpo.to).toBe("pessoa@exemplo.test");
  expect(corpo.body).toContain("482913");
  expect(corpo.body_plain).toContain("482913");
  expect(corpo.subject).not.toContain("482913");
  expect(corpo.identifiers).toEqual({ id: "advocacia-aberta-codigo-de-entrada" });
  expect(corpo).toMatchObject({ disable_message_retention: true, tracked: false, send_to_unsubscribed: true });
});

test("recusa e queda do provedor viram erro, sem e-mail nem código no registro", async () => {
  const quedas = [
    async () => new Response("pessoa@exemplo.test 482913", { status: 400 }),
    async (): Promise<Response> => { throw new Error("pessoa@exemplo.test 482913"); },
  ];
  for (const queda of quedas) {
    await expect(enviarCodigo(lerConfig(COM_ENVIO), "pessoa@exemplo.test", "482913", servidor(queda).enviar))
      .rejects.toThrow("Não foi possível enviar o código agora.");
  }
  const escrito = JSON.stringify(registro.mock.calls);
  expect(registro).toHaveBeenCalledTimes(2);
  expect(escrito).not.toContain("pessoa@exemplo.test");
  expect(escrito).not.toContain("482913");
});

test("sem provedor, o pedido de código é recusado e nada sai", async () => {
  const { pedidos, enviar } = servidor(async () => Response.json({}));
  await expect(enviarCodigo(lerConfig(AMBIENTE), "pessoa@exemplo.test", "482913", enviar)).rejects.toThrow("não está configurado");
  expect(pedidos).toHaveLength(0);
});
