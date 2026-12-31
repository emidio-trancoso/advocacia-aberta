import { describe, expect, test } from "bun:test";

import { artigosCitados, consultarLegislacao, diplomaNaPergunta } from "./pergunta.js";
import { buscarLegislacao, listarLegislacaoDisponivel, type CodigoCodigo } from "./legislacao.js";

const achar = (pergunta: string, codigo: CodigoCodigo | "todos" = "todos") =>
  consultarLegislacao(pergunta, codigo).resultados.map((r) => `${r.codigo} ${r.artigo.numero}`);

describe("a pergunta diz a lei e o artigo", () => {
  test.each([
    ["CPC art. 913", ["CPC 913"]],
    ["art. 186 do Código Civil", ["CC 186"]],
    ["artigo 1.003, § 5º, do CPC", ["CPC 1003"]],
    ["art. 1.022 do CPC/2015", ["CPC 1022"]],
    ["arts. 186 e 927 do Código Civil", ["CC 186", "CC 927"]],
    ["art. 186 c/c art. 927 do CC", ["CC 186", "CC 927"]],
    ["CPC 913", ["CPC 913"]],
    ["clt 392", ["CLT 392"]],
    ["art. 5º, XI, da CF/88", ["CF 5"]],
    ["art. 5º da Constituição", ["CF 5"]],
    ["art. 100 do ADCT da Constituição Federal", ["ADCT 100"]],
    ["art. 1º da Lei 10.833/2003", ["L10833 1"]],
    ["Lei nº 8.213/91, art. 20", ["LBPS 20"]],
    ["LC 123 art. 18-A", ["LC123 18-A"]],
    ["art. 15 do Estatuto do Idoso", ["EI 15"]],
    ["art. 22 da Lei Maria da Penha", ["LMP 22"]],
    ["art. 47 da Lei do Inquilinato", ["L8245 47"]],
    ["art. 9º do Código Penal Militar", ["CPM 9"]],
    ["art. 14 do Código de Defesa do Consumidor (Lei 8.078/1990)", ["CDC 14"]],
    ["CPC art. 529-A", ["CPC 529-A"]],
  ])("%s", (pergunta, esperado) => expect(achar(pergunta)).toEqual(esperado));

  test("com o código informado, o ponto de milhar não vira art. 1º", () => {
    expect(achar("art. 1.003", "CPC")).toEqual(["CPC 1003"]);
    expect(achar("1.003", "CPC")).toEqual(["CPC 1003"]);
    expect(achar("art. 5 da CF", "CC")).toEqual(["CC 5"]);
  });

  test("artigo que não existe na lei nomeada volta vazio, nunca outro", () => {
    expect(achar("art. 9.999 do CPC")).toEqual([]);
  });

  test("lei de outro ano, duas leis ou nenhuma: não escolhe por conta", () => {
    for (const p of ["art. 20 do CPC/73", "art. 159 do Código Civil de 1916", "art. 5º da CF e art. 186 do CC",
      "cf. art. 186", "art. 5º da Constituição do Estado de São Paulo", "art. 7 et seq.", "art. 5 da Lei 99.999"]) {
      expect(diplomaNaPergunta(p), p).toBeNull();
    }
  });

  test("artigo com duas letras no fim não vira o de uma letra", () => {
    expect(artigosCitados("art. 10-AA da Lei 9.613")).toEqual(["10-AA"]);
    expect(achar("art. 10-A da Lei 9.613")).toEqual(["L9613 10-A"]);
    expect(achar("art. 10-AA da Lei 9.613")).toEqual([]);
    expect(buscarLegislacao("art. 10-AA", "L9613").map((r) => r.artigo.numero)).not.toContain("10-A");
  });

  test("pergunta por palavras segue para a mesma busca de antes", () => {
    for (const p of ["responsabilidade civil dano", "aviso prévio de 30 dias", "prazo para contestação CPC"]) {
      expect(consultarLegislacao(p, "todos", 5).resultados).toEqual(buscarLegislacao(p, "todos", 5));
    }
  });

  test("todo diploma da base se acha pela sigla e pelo rótulo", () => {
    for (const { codigo, rotulo } of listarLegislacaoDisponivel()) {
      expect(diplomaNaPergunta(`art. 1 ${codigo}`)?.codigo, codigo).toBe(codigo as CodigoCodigo);
      if (/\d\)$/.test(rotulo)) expect(diplomaNaPergunta(`art. 1 da ${rotulo.match(/\(([^()]+)\)$/)![1]}`)?.codigo, rotulo).toBe(codigo as CodigoCodigo);
    }
  });

  test("citação de artigo não confunde inciso, dia ou parágrafo", () => {
    expect(artigosCitados("art. 1.036, § 5º, e artigo 48-a")).toEqual(["1036", "48-A"]);
    expect(artigosCitados("arts. 5º, 6º e 1.010")).toEqual(["5", "6", "1010"]);
    expect(artigosCitados("prazo de 30 dias")).toEqual([]);
    expect(artigosCitados("art. 5o, art. 22A, art. 6ºA e art. 359-M-A")).toEqual(["5", "22-A", "6-A", "359-M-A"]);
    expect(artigosCitados("art. 5 e o art. 7 da lei")).toEqual(["5", "7"]);
  });
});
