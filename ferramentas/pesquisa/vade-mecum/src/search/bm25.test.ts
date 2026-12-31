import { describe, expect, test } from "bun:test";

import { IndiceBM25, radicais, radicaisDaConsulta, radical } from "./bm25.js";

describe("radical", () => {
  test("flexões do mesmo verbo e do mesmo nome se encontram", () => {
    expect(radical("contestacao")).toBe(radical("contestar"));
    expect(radical("apelacao")).toBe(radical("apelado"));
    expect(radical("prazos")).toBe(radical("prazo"));
    expect(radical("recursos")).toBe(radical("recursal"));
    expect(radical("contratual")).toBe(radical("contrato"));
  });

  test("palavras que só dividem as quatro primeiras letras não se encontram", () => {
    // O defeito do BASE-060: "contestação" casava com tudo isto.
    const alvo = radical("contestacao");
    for (const outra of ["contra", "contrato", "contas", "contrafe", "contraria"]) {
      expect(radical(outra)).not.toBe(alvo);
    }
    expect(radical("compensacao")).not.toBe(radical("compra"));
  });

  test("número fica como está e palavra curta só perde o plural", () => {
    expect(radical("15")).toBe("15");
    expect(radical("lei")).toBe("lei");
    expect(radical("leis")).toBe("lei");
    expect(radical("dano")).toBe("dano");
    expect(radical("danos")).toBe(radical("dano"));
  });
});

describe("radicais da consulta", () => {
  test("palavra funcional não entra na conta", () => {
    expect(radicaisDaConsulta("prazo para contestar")).toEqual(
      radicais("prazo contestar"),
    );
  });

  test("acento escrito em duas partes casa igual ao escrito numa só", () => {
    expect(radicaisDaConsulta("contestação".normalize("NFD"))).toEqual(
      radicaisDaConsulta("contestação".normalize("NFC")),
    );
  });

  test("plural irregular e a palavra que não pode perder o s", () => {
    expect(radical("meses")).toBe(radical("mes"));
    expect(radical("paises")).toBe(radical("pais"));
    expect(radical("pais")).not.toBe(radical("pai"));
  });
});

describe("ordenação", () => {
  const indice = new IndiceBM25([
    { id: "1", texto: "Art. 1º O contrato será firmado contra a entrega das contas, no prazo legal." },
    { id: "2", texto: "Art. 2º O réu poderá oferecer contestação no prazo de quinze dias." },
    { id: "3", texto: "Art. 3º O prazo será contado em dias úteis." },
    { id: "4", texto: "Art. 4º O prazo é contínuo." },
  ]);

  test("a palavra rara decide, e parente de quatro letras não pontua", () => {
    const ids = indice.buscar("prazo contestação", 5).map((r) => r.id);
    expect(ids[0]).toBe("2");
  });

  test("empate não cai na ordem do documento: vence o dispositivo mais curto", () => {
    const ids = indice.buscar("prazo", 5).map((r) => r.id);
    expect(ids.indexOf("4")).toBeLessThan(ids.indexOf("1"));
  });

  test("consulta sem palavra do acervo volta vazia", () => {
    expect(indice.buscar("usucapião", 5)).toEqual([]);
  });
});

test("palavra que o objeto de exceções herdaria continua sendo texto", () => {
  expect(typeof radical("constructor")).toBe("string");
  expect(typeof radical("__proto__")).toBe("string");
});

test("plural em -eis de cinco letras e número curto", () => {
  expect(radical("uteis")).toBe(radical("util"));
  expect(radical("leis")).toBe(radical("lei"));
  expect(radicais("prazo de 15 dias")).toContain("15");
});
