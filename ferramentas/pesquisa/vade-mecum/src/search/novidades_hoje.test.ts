import { describe, expect, test } from "bun:test";

import { conferidoEm } from "./conferencia.js";
import { formatCobertura } from "./cobertura.js";
import { diasDaLei, lerRegistro, periodoNaPergunta } from "./novas_leis.js";
import { lerAreas, responderNovidades, type Pedido } from "./novidades.js";

// A rotina regrava o dia da inclusão quando a lei muda de novo; aqui ele fica fixo.
const registro = lerRegistro()!;
const leis = {
  ...registro,
  resumos: registro.resumos.map((l) => /nº (?:242|15\.498), de 2026/.test(l.norma) ? { ...l, promovido_em: "2027-01-01T21:28:29+00:00" } : l),
};
const areas = lerAreas()!;
const HOJE = "2027-01-01";
const responder = (pedido: Pedido, hoje = HOJE) => responderNovidades(leis, areas, pedido, 20, hoje);

describe("o que mudou na lei hoje", () => {
  for (const pedido of [{ de: HOJE, ate: HOJE }, { query: "o que mudou na lei hoje?" }, { query: "o q entrou na base hoje" }, { de: HOJE }]) {
    test(`traz a lei que passou a valer: ${JSON.stringify(pedido)}`, () => {
      const saida = responder(pedido);
      expect(saida).not.toContain("Nenhuma");
      for (const url of ["lcp/lcp242.htm", "lei/l15498.htm"]) expect(saida).toContain(url);
      expect(saida).toContain("**Passou a valer em 01/01/2027:**");
      expect(saida).toMatch(/Entrou na base neste período:\*\*\n- Leis: .*242.*/);
    });
  }

  test("sem data, a que começou a valer hoje vem antes da publicada ontem", () => {
    const saida = responder({});
    expect(saida.indexOf("lcp242")).toBeLessThan(saida.indexOf("l15619"));
    expect(saida).not.toContain("**Passa a valer em");
  });

  test("a vigência futura aparece só para quem pergunta pelo período dela", () => {
    expect(responder({ de: "2027-02-12", ate: "2027-02-12" })).toContain("**Passa a valer em 12/02/2027:**");
    expect(responder({ de: "2026-12-31" })).not.toContain("l15600.htm), publicada");
  });

  test("a inclusão conta pelo dia de Brasília", () => {
    // 02h47 UTC do dia 2 ainda é dia 1º em Brasília.
    const virada = { ...leis, resumos: leis.resumos.map((l) => ({ ...l, promovido_em: l.norma.includes("nº 242,") ? "2027-01-02T02:47:47+00:00" : "2026-06-01T12:00:00+00:00" })) };
    const dia = (d: string) => responderNovidades(virada, areas, { de: d, ate: d, fonte: "lei" }, 20, "2027-01-02");
    expect(dia("2027-01-01")).toContain("- Leis: [Lei Complementar nº 242");
    expect(dia("2027-01-02")).not.toContain("Entrou na base");
  });

  test("medida provisória encerrada não volta como vigência", () => {
    for (const lei of leis.resumos.filter((l) => /encerrada|perdeu a eficácia/i.test(l.vigencia))) expect(diasDaLei(lei)).toHaveLength(1);
  });

  test("hoje, ontem, semana e mês viram período", () => {
    expect(periodoNaPergunta("o que mudou ontem", HOJE)).toEqual({ de: "2026-12-31", ate: "2026-12-31" });
    expect(periodoNaPergunta("mudanças desta semana", HOJE)).toEqual({ de: "2026-12-26", ate: HOJE });
    expect(periodoNaPergunta("o que mudou neste mês?", "2026-12-20")).toEqual({ de: "2026-12-01", ate: "2026-12-20" });
  });
});

describe("conferido na fonte", () => {
  test("sai no dia de Brasília; na legislação vale o conjunto mais atrasado", () => {
    const c = { sumulas_stj: { conferido_em: "2027-01-02T01:00:00+00:00" }, legislacao: { conferido_em: "2027-01-01T12:00:00+00:00" }, legislacao_penal: { conferido_em: "2026-12-30T12:00:00+00:00" } };
    expect(conferidoEm("sumulas_stj", c)).toBe("01/01/2027");
    expect(conferidoEm("legislacao", c)).toBe("30/12/2026");
    expect(conferidoEm("temas_rg_stf", c)).toBeNull();
  });
  test("toda família da cobertura mostra a conferência", () => {
    expect(formatCobertura()).toContain("Conferido na fonte em |");
    expect(formatCobertura()).not.toContain("não declarada |");
  });
});
