import { describe, expect, test } from "bun:test";
import { lerJson, TETO_DA_PAGINA, TETO_DO_USO } from "./corpo";
import { MAX_LINHAS_POR_LOTE } from "./uso";

const pedido = (corpo: BodyInit | null, cabecalhos: Record<string, string> = {}) =>
  new Request("http://localhost:3013/aceites", { method: "POST", body: corpo, headers: { "content-type": "application/json", ...cabecalhos } });

/** Corpo em pedaços, sem tamanho declarado: é o caso que só a contagem do que foi lido pega. */
const emPedacos = (pedaco: Uint8Array, vezes: number) => {
  let faltam = vezes;
  return new ReadableStream<Uint8Array>({
    pull(controle) {
      if (faltam-- > 0) controle.enqueue(pedaco);
      else controle.close();
    },
  });
};

describe("corpo com teto", () => {
  test("corpo dentro do teto é lido", async () => {
    expect(await lerJson(pedido(JSON.stringify({ boletim: true })), TETO_DA_PAGINA)).toEqual({ grande: false, valor: { boletim: true } });
  });

  test("tamanho declarado acima do teto é recusado sem ler", async () => {
    const req = pedido("{}", { "content-length": String(TETO_DA_PAGINA + 1) });
    expect(await lerJson(req, TETO_DA_PAGINA)).toEqual({ grande: true });
    expect(await lerJson(pedido("{}", { "content-length": "muito" }), TETO_DA_PAGINA)).toEqual({ grande: true });
  });

  test("corpo maior que o teto é recusado pelo que foi lido, mesmo sem tamanho declarado", async () => {
    const req = new Request("http://localhost:3013/aceites", { method: "POST", body: emPedacos(new Uint8Array(1024).fill(32), 17) });
    expect(req.headers.get("content-length")).toBeNull();
    expect(await lerJson(req, TETO_DA_PAGINA)).toEqual({ grande: true });
  });

  test("no limite exato passa", async () => {
    const corpo = JSON.stringify({ x: "a".repeat(TETO_DA_PAGINA - 8) });
    expect(new TextEncoder().encode(corpo).byteLength).toBe(TETO_DA_PAGINA);
    expect((await lerJson(pedido(corpo), TETO_DA_PAGINA)).grande).toBe(false);
    expect((await lerJson(pedido(`${corpo} `), TETO_DA_PAGINA)).grande).toBe(true);
  });

  test("corpo vazio ou que não é JSON vira nulo, como antes", async () => {
    expect(await lerJson(pedido(null), TETO_DA_PAGINA)).toEqual({ grande: false, valor: null });
    expect(await lerJson(pedido("{isto não"), TETO_DA_PAGINA)).toEqual({ grande: false, valor: null });
  });

  test("o maior lote de uso que o serviço aceita cabe no teto da rota interna", () => {
    // A linha mais larga que uso.ts aceita: conta de 64, ferramenta de 40, programa de 60 com acento.
    const linha = { conta: "c".repeat(64), dia: "2027-01-02", ferramenta: "b".repeat(40), programa: "é".repeat(60), chamadas: 20_000 };
    const umaLinha = new TextEncoder().encode(`${JSON.stringify(linha)},`).byteLength;
    const envelope = new TextEncoder().encode(JSON.stringify({ lote: "x".repeat(64), linhas: [] })).byteLength;
    expect(umaLinha * MAX_LINHAS_POR_LOTE + envelope).toBeLessThanOrEqual(TETO_DO_USO);
  });
});
