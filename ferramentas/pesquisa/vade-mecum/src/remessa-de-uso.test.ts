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
    expect(remessa.quantas).toBe(1);
    no_ar = true;
    expect(await remessa.enviar()).toBe(true);
    expect(recebidas).toEqual([expect.objectContaining({ chamadas: 2 })]);
  });

  test("resposta de erro também devolve o lote para a fila", async () => {
    const remessa = new RemessaDeUso("http://127.0.0.1:1/interno/uso", async () => ({ ok: false }));
    remessa.anotar("a", "2027-01-02", "buscar_sumula", "Claude");
    expect(await remessa.enviar()).toBe(false);
    expect(remessa.quantas).toBe(1);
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
