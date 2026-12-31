import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { lerRegistro } from "./novas_leis.js";
import { AREAS, idDaLei, lerArea, lerAreas, novidades, responderNovidades, type Pedido } from "./novidades.js";

const leis = lerRegistro()!;
const areas = lerAreas()!;
const HOJE = "2026-12-31";
const DEZEMBRO = { de: "2026-12-01", ate: "2026-12-31" };
const achar = (pedido: Pedido) => novidades(leis, areas, pedido);
const responder = (pedido: Pedido, limite?: number) => responderNovidades(leis, areas, pedido, limite, HOJE);

test("a lista de áreas do conector é a de areas.json, na mesma ordem", () => {
  const gravado = JSON.parse(readFileSync(new URL("../../../../../base-juridica/areas.json", import.meta.url), "utf8"));
  expect(Object.keys(gravado.areas)).toEqual([...AREAS]);
});

test("todo registro classificado existe na base e aparece uma vez", () => {
  const ids = achar({}).map((n) => n.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.toSorted()).toEqual(Object.keys(areas.registros).toSorted());
  expect(leis.resumos.every((l) => areas.registros[idDaLei(l.norma)])).toBe(true);
});

describe("filtros", () => {
  test("a área traz só o que é dela, das três fontes, da mais nova para a mais antiga", () => {
    for (const area of AREAS) {
      const achadas = achar({ area });
      const esperadas = Object.values(areas.registros).filter((r) => r.areas[area]);
      expect(achadas.length, area).toBe(esperadas.length);
      const datas = achadas.map((n) => n.data);
      expect(datas).toEqual(datas.toSorted().reverse());
    }
    expect(new Set(achar({ area: "Tributário" }).map((n) => n.fonte))).toEqual(new Set(["lei", "stj", "stf"]));
  });

  test("período e fonte cortam juntos", () => {
    const achadas = achar({ area: "Penal", fonte: "stj", ...DEZEMBRO });
    expect(achadas.length).toBeGreaterThan(0);
    expect(achadas.every((n) => n.fonte === "stj" && n.data >= DEZEMBRO.de && n.data <= DEZEMBRO.ate)).toBe(true);
  });

  test("quem nomeia a lei ou o diploma recebe lei, e não tema que o cita", () => {
    expect(achar({ query: "Lei 15.479/2026" }).map((n) => n.id)).toEqual(["lei-15479-de-2026"]);
    expect(achar({ query: "o que mudou no CPC" }).every((n) => n.fonte === "lei")).toBe(true);
    expect(achar({ query: "plano de saúde" }).some((n) => n.fonte === "stj")).toBe(true);
  });

  test("a área chega escrita de vários jeitos", () => {
    expect(["Direito do Trabalho", "trabalhista", "Processual do Trabalho"].map(lerArea)).toEqual(["Trabalho", "Trabalho", "Trabalho"]);
    expect(["Direito Processual Penal", "processual civil", "família", "Direito Civil"].map(lerArea))
      .toEqual(["Penal", "Processo civil", "Família e infância", "Civil"]);
    expect(AREAS.map(lerArea)).toEqual([...AREAS]);
    expect([lerArea("astrologia"), lerArea("")]).toEqual([null, null]);
  });
});

describe("resposta", () => {
  test("cada novidade sai com data, situação e link oficial", () => {
    const saida = responder({ ...DEZEMBRO, fonte: "stj" }, 100);
    const total = achar({ ...DEZEMBRO, fonte: "stj" }).length;
    expect(saida.match(/^### \[Tema \d+ do STJ \((?:relevância|repetitivo)\), (?:julgado|afetado) em \d\d\/\d\d\/2026\]\(https:\/\/processo\.stj\.jus\.br\//gm)).toHaveLength(total);
    expect(saida.match(/^\*\*Situação:\*\* /gm)).toHaveLength(total);
  });

  test("o aviso de acórdão pendente não sai como tese", () => {
    expect(responder({}, 1000)).not.toContain("**Tese firmada:** *");
  });

  test("sem novidade, diz o período, a cobertura e a anterior, sem concluir que nada mudou", () => {
    const saida = responder({ area: "Eleitoral", de: "2026-12-30", ate: "2026-12-31" });
    expect(saida).toMatch(/^Nenhuma novidade registrada para Eleitoral na lei federal, no STJ e no STF, de 30\/12\/2026 a 31\/12\/2026\./);
    expect(saida).toContain("A mais recente antes disso: [");
    expect(saida).toContain("O registro começa em 01/01/2026 e cobre:");
    expect(saida).toContain("pode ter mudado sem aparecer aqui");
  });

  test("a anterior é do mesmo assunto que a pessoa pediu", () => {
    const saida = responder({ query: "o que mudou no CPC em dezembro?" });
    const anterior = achar({ codigo: "CPC", ate: "2026-11-30" })[0];
    expect(saida).toContain(`A mais recente antes disso: [${anterior.nome}]`);
  });

  test("registro sem área é contado quando a pessoa filtra", () => {
    const sem = { ...areas, registros: { ...areas.registros, "stj-tema-1513": { ...areas.registros["stj-tema-1513"], areas: {} } } };
    expect(responderNovidades(leis, sem, { area: "Penal", de: "2026-12-22", ate: "2026-12-22" }, 5, HOJE)).toContain("Um registro do período está sem área e ficou fora deste filtro.");
  });
});
