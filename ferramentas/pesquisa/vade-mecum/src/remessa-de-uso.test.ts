import { describe, expect, test } from "bun:test";
import { destinoDaRemessa, RemessaDeUso } from "./remessa-de-uso";

describe("remessa do uso por conta", () => {
  test("soma por conta, dia, ferramenta e programa, e entrega num lote só", async () => {
    const lotes: unknown[] = [];
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async (_e, init) => {
      lotes.push(JSON.parse(String(init.body)));
      return { ok: true };
    });
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("a", "2027-01-02", "buscar_tese", "Claude");
    remessa.anotar("b", "2027-01-02", "buscar_sumula", "Codex");
    expect(await remessa.enviar()).toBe(true);
    expect(lotes).toHaveLength(1);
    expect((lotes[0] as { linhas: unknown[] }).linhas).toEqual([
      { conta: "a", dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Claude", chamadas: 2 },
      { conta: "a", dia: "2027-01-02", ferramenta: "buscar_tese", programa: "Claude", chamadas: 1 },
      { conta: "b", dia: "2027-01-02", ferramenta: "buscar_sumula", programa: "Codex", chamadas: 1 },
    ]);
    expect(remessa.quantas).toBe(0);
  });

  test("serviço de conta fora do ar: nada se perde e nada lança", async () => {
    let no_ar = false;
    const recebidas: { chamadas: number }[] = [];
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async (_e, init) => {
      if (!no_ar) throw new Error("recusado");
      recebidas.push(...(JSON.parse(String(init.body)).linhas as { chamadas: number }[]));
      return { ok: true };
    });
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    expect(await remessa.enviar()).toBe(false);
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    // O lote que falhou espera intacto; a chamada nova vai num lote seguinte.
    expect(remessa.quantas).toBe(2);
    no_ar = true;
    expect(await remessa.enviar()).toBe(true);
    expect(recebidas).toEqual([expect.objectContaining({ chamadas: 1 }), expect.objectContaining({ chamadas: 1 })]);
    expect(remessa.quantas).toBe(0);
  });

  test("resposta de erro também devolve o lote para a fila", async () => {
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async () => ({ ok: false }));
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    expect(await remessa.enviar()).toBe(false);
    expect(remessa.quantas).toBe(1);
  });

  test("conta que o serviço não conhece mais passa a ser recusada", async () => {
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async () => ({
      ok: true,
      json: async () => ({ ok: true, linhas: 1, desconhecidas: ["foi", 7] }),
    }));
    remessa.anotar("foi", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("fica", "2027-01-02", "buscar_sumula", "Claude");
    expect(remessa.apagada("foi")).toBe(false);
    expect(await remessa.enviar()).toBe(true);
    expect(remessa.apagada("foi")).toBe(true);
    expect(remessa.apagada("fica")).toBe(false);
  });

  test("ao parar, o que chegou durante um envio também é entregue", async () => {
    const lotes: number[] = [];
    let soltar: () => void = () => {};
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async (_e, init) => {
      if (lotes.length === 0) await new Promise<void>((resolver) => (soltar = resolver));
      lotes.push((JSON.parse(String(init.body)).linhas as unknown[]).length);
      return { ok: true };
    });
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    void remessa.enviar();
    remessa.anotar("a", "2027-01-02", "buscar_tese", "Claude");
    const fim = remessa.esvaziar();
    soltar();
    await fim;
    expect(lotes).toEqual([1, 1]);
    expect(remessa.quantas).toBe(0);
  });

  test("pergunta pelas apagadas mesmo sem uso, manda o segredo, e esquece a conta depois de 65 minutos", async () => {
    let relogio = 1_000_000;
    const pedidos: { linhas: number; segredo: string | undefined }[] = [];
    const remessa = new RemessaDeUso(
      "http://127.0.0.1:1/interno/uso",
      async (_e, init) => {
        pedidos.push({ linhas: (JSON.parse(String(init.body)).linhas as unknown[]).length, segredo: (init.headers as Record<string, string>)["x-aa-interno"] });
        return { ok: true, json: async () => ({ ok: true, linhas: 0, desconhecidas: [], apagadas: ["foi"] }) };
      },
      undefined,
      "segredo-de-teste",
      () => relogio,
    );
    expect(await remessa.enviar()).toBe(true);
    expect(pedidos).toEqual([]);
    expect(await remessa.enviar(true)).toBe(true);
    expect(pedidos).toEqual([{ linhas: 0, segredo: "segredo-de-teste" }]);
    expect(remessa.apagada("foi")).toBe(true);
    relogio += 64 * 60 * 1000;
    expect(remessa.apagada("foi")).toBe(true);
    relogio += 2 * 60 * 1000;
    expect(remessa.apagada("foi")).toBe(false);
  });

  test("o lote que não foi confirmado é repetido igual, com o mesmo identificador", async () => {
    const vistos: { lote: string; linhas: number }[] = [];
    let falhar = true;
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async (_e, init) => {
      const corpo = JSON.parse(String(init.body)) as { lote: string; linhas: unknown[] };
      vistos.push({ lote: corpo.lote, linhas: corpo.linhas.length });
      // O serviço gravou, mas a resposta se perdeu.
      if (falhar) throw new Error("resposta perdida");
      return { ok: true };
    });
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    expect(await remessa.enviar()).toBe(false);
    remessa.anotar("a", "2027-01-02", "buscar_tese", "Claude");
    falhar = false;
    expect(await remessa.enviar()).toBe(true);
    expect(vistos.map((v) => v.linhas)).toEqual([1, 1, 1]);
    expect(vistos[1]!.lote).toBe(vistos[0]!.lote);
    expect(vistos[2]!.lote).not.toBe(vistos[0]!.lote);
  });

  test("teto de linhas pendentes", () => {
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async () => ({ ok: true }), 2);
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("b", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("c", "2027-01-02", "buscar_sumula", "Claude");
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    expect(remessa.quantas).toBe(2);
  });

  test("o destino só vale na própria máquina", () => {
    const base = { AUTH_EMISSOR: "https://conta.exemplo.test/api/auth" };
    expect(destinoDaRemessa({})).toBeNull();
    expect(destinoDaRemessa({ ...base, AUTH_JWKS: "http://127.0.0.1:3010/api/auth/jwks" })).toBe("http://127.0.0.1:3010/interno/uso");
    expect(destinoDaRemessa({ ...base, AUTH_JWKS: "https://conta.exemplo.test/api/auth/jwks" })).toBeNull();
    expect(destinoDaRemessa({ ...base, AUTH_USO: "http://localhost:9/x", AUTH_JWKS: "https://conta.exemplo.test/jwks" })).toBe("http://localhost:9/x");
    expect(destinoDaRemessa({ ...base, AUTH_USO: "https://fora.exemplo.test/x" })).toBeNull();
  });
});
