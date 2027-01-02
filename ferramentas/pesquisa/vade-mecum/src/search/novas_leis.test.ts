import { describe, expect, test } from "bun:test";

import { diasDaLei, aindaNaoVale, leisNovas, lerData, lerRegistro, periodoNaPergunta, type PedidoDeLeis } from "./novas_leis.js";
import { lerAreas, responderNovidades } from "./novidades.js";

const registro = lerRegistro()!;
const areas = lerAreas()!;
const HOJE = "2026-12-31";
const normas = (pedido: PedidoDeLeis) => leisNovas(registro, pedido).map((l) => l.norma);
const responder = (pedido: PedidoDeLeis, limite?: number, hoje = HOJE) => responderNovidades(registro, areas, { ...pedido, fonte: "lei" }, limite, hoje);
const JULHO_30 = { de: "2026-07-30", ate: "2026-07-30" };

describe("leis novas por data", () => {
  test("30/07/2026 traz a lei da pensão automática e diz que ela ainda não vale", () => {
    const saida = responder(JULHO_30);
    expect(saida).toContain("[Lei nº 15.479, de 2026](https://www.planalto.gov.br/");
    expect(saida).toContain("publicada em 30/07/2026");
    expect(saida).toContain("**Ainda não vale. Começa em 31/07/2027.**");
    expect(saida).toContain("Vacatio legis: 1 (um) ano");
    expect(saida).toContain("- Era: não havia regra");
    expect(saida).toContain("[art. 913](https://www.planalto.gov.br/");
    expect(saida).toContain("escritos por IA");
    // O aviso sai sozinho no dia em que ela passa a valer.
    expect(responder(JULHO_30, 5, "2027-07-31")).not.toContain("Ainda não vale");
  });

  test("sem datas, começa pela mais nova; com datas, não sai do período", () => {
    const todas = leisNovas(registro, {});
    expect(todas).toHaveLength(registro.resumos.length);
    const datas = todas.map((l) => l.publicada_em);
    expect(datas).toEqual(datas.toSorted().reverse());
    const dezembro = leisNovas(registro, { de: "2026-12-01", ate: "2026-12-31" });
    expect(dezembro.length).toBe(registro.resumos.filter((l) => diasDaLei(l).some((d) => d.startsWith("2026-12"))).length);
  });

  test("acha pelo diploma, pelo número e pelo assunto", () => {
    expect(normas({ codigo: "CPC" })).toContain("Lei nº 15.479, de 2026");
    expect(normas({ query: "o que mudou no CPC" })).toEqual(normas({ codigo: "CPC" }));
    expect(normas({ query: "Lei 15.479/2026" })).toEqual(["Lei nº 15.479, de 2026"]);
    expect(normas({ query: "pensão alimentícia" })).toContain("Lei nº 15.479, de 2026");
    expect(normas({ query: "quais são as últimas leis?" })).toHaveLength(registro.resumos.length);
    expect(normas({ query: "criptozoologia" })).toEqual([]);
  });

  test("data sem lei diz isso, desde quando há registro e qual foi a anterior", () => {
    const saida = responder({ de: "2026-08-02", ate: "2026-08-02" });
    expect(saida).toMatch(/^Nenhuma novidade registrada na lei federal, em 02\/08\/2026/);
    expect(saida).toContain("O registro começa em 01/01/2026");
    expect(saida).toContain("A mais recente antes disso: [");
  });

  test("lista longa vem resumida, com o total e o caminho para o resto", () => {
    const saida = responder({}, 20);
    expect(saida).toContain(`${registro.resumos.length} novidades na lei federal`);
    expect(saida.match(/^### /gm)).toHaveLength(20);
    expect(saida).toContain("Aqui estão 20");
    expect(saida).not.toContain("Como era e como ficou");
  });

  test("lei que espera resumo aparece pelo nome", () => {
    const falta = { norma: "Lei nº 99.999, de 2026", promovido_em: "2026-12-31T05:00:00+00:00", url: "https://www.planalto.gov.br/x" };
    expect(responderNovidades({ ...registro, faltam: [falta] }, areas, { de: "2026-12-31" }, 5, HOJE)).toContain("ainda sem resumo:** [Lei nº 99.999");
  });

  test("lei com parte já valendo não sai como se nada valesse", () => {
    const lc242 = registro.resumos.find((l) => l.norma.startsWith("Lei Complementar nº 242"))!;
    expect(aindaNaoVale(lc242, HOJE)).toBe("**Há mudança que ainda não vale: começa em 01/01/2027, 01/03/2027.** ");
  });

  test("a data escrita na pergunta vale como filtro", () => {
    expect(periodoNaPergunta("o que tem de 30 de julho aí de lei?", HOJE)).toEqual({ de: "2026-07-30", ate: "2026-07-30" });
    expect(periodoNaPergunta("o que mudou em fevereiro", HOJE)).toEqual({ de: "2026-02-01", ate: "2026-02-28" });
    expect(periodoNaPergunta("dezembro", "2027-01-05")).toEqual({ de: "2026-12-01", ate: "2026-12-31" });
    expect(periodoNaPergunta("1º de março de 2026", HOJE)).toEqual({ de: "2026-03-01", ate: "2026-03-01" });
    expect(periodoNaPergunta("pensão alimentícia", HOJE)).toBeNull();
    expect(responder({ query: "o que saiu em 30 de julho?" })).toContain("Lei nº 15.479");
    expect(responder({ query: "o que mudou no CPC em dezembro?" })).toMatch(/de 01\/12\/2026 a 31\/12\/2026/);
  });

  test("medida provisória encerrada não aparece como se ainda fosse valer", () => {
    for (const lei of registro.resumos.filter((l) => /encerrada|sem vigência/i.test(l.vigencia))) {
      expect(aindaNaoVale(lei, "2026-01-01"), lei.norma).toBe("");
    }
  });
});

test("a data entra nos formatos de quem pergunta", () => {
  expect(lerData("2026-07-30")).toBe("2026-07-30");
  expect(lerData("30/07/2026")).toBe("2026-07-30");
  expect([lerData("2026-02"), lerData("02/2026", true)]).toEqual(["2026-02-01", "2026-02-28"]);
  for (const ruim of ["ontem", "2026-13-01", "31/02/2026", ""]) expect(lerData(ruim), ruim).toBeNull();
});
