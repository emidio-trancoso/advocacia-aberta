import { describe, expect, test } from "bun:test";

import { avisoDoArtigo, comNovoInicio, leiComNovoInicio, lerDecisoes, noIntervalo } from "./adiamentos.js";
import { buscarArtigo, CODIGOS_DISPONIVEIS, formatArtigo, type CodigoCodigo } from "./legislacao.js";
import { inicioDeVigencia, type ResumoDeLei } from "./novas_leis.js";
import { lerAreas, responderNovidades } from "./novidades.js";

const DECISAO = "downloadPeca.asp?id=15393317058";
const HOJE = "2027-01-01";
const areas = lerAreas()!;

// Leis montadas aqui: a rotina de hora em hora reescreve as do acervo.
const tema = (nome: string, onde: string, vale_desde = HOJE) => ({ tema: nome, onde, era: "a", ficou: "b", vale_desde });
const lei = (norma: string, comparacao: ResumoDeLei["comparacao"]): ResumoDeLei => ({
  norma, comparacao, url: "https://exemplo", publicada_em: "2026-12-18", promovido_em: "2026-12-19T12:00:00+00:00",
  vacatio_legis: "", titulo: "t", resumo: "r", vigencia: "Vale desde 1º de janeiro de 2027.", atencao: "", areas: [], noticias: [], artigos: {},
});
const mista = leiComNovoInicio(lei("Lei Complementar nº 242, de 2026", [
  tema("Cultura", "art. 2º da Lei Complementar nº 242"),
  tema("Bilhete", "art. 10-A da Lei Complementar nº 214"),
  tema("Resíduos", "art. 170 da LC 214"),
  tema("Depois", "art. 9º da LC 214", "2029-01-01"),
]));

describe("lei com data adiada pelo STF", () => {
  test("só o que mexe na LC 214 espera 01/03/2027", () => {
    expect(mista.comparacao.map((c) => c.vale_desde)).toEqual([HOJE, "2027-03-01", "2027-03-01", "2029-01-01"]);
    expect(inicioDeVigencia(mista, HOJE, HOJE, HOJE)).toBe("**Passou a valer em 01/01/2027:** Cultura.");
    expect(inicioDeVigencia(mista, "2027-03-01", "2027-03-01", HOJE)).toBe("**Passa a valer em 01/03/2027:** Bilhete; Resíduos.");
    expect(mista.adiado).toContain("só começa em 01/03/2027: Bilhete; Resíduos");
    expect(mista.adiado).toContain(DECISAO);
  });

  test("a lei do Imposto Seletivo diz a data nova; lei alheia à decisão fica como está", () => {
    expect(leiComNovoInicio(lei("Lei nº 15.588, de 2026", [])).adiado).toContain("Imposto Seletivo só começa em 01/03/2027");
    const alheia = lei("Lei nº 15.371, de 2026", [tema("Licença", "art. 392 da CLT")]);
    expect(leiComNovoInicio(alheia)).toBe(alheia);
  });

  test("mudança por artigo: PIS e Cofins esperam, a CLT não", () => {
    const m = (codigo: string, norma: string) => comNovoInicio({ codigo, norma, vale_desde: HOJE }).vale_desde;
    expect(m("L10833", "Lei Complementar 214/2025")).toBe("2027-03-01");
    expect(m("CLT", "Lei 15.371/2026")).toBe(HOJE);
  });
});

describe("artigo", () => {
  const sair = (codigo: CodigoCodigo, numero: string, hoje = HOJE) => formatArtigo(codigo, buscarArtigo(codigo, numero)!, hoje);

  test("a revogação suspensa diz até quando o artigo vale", () => {
    for (const [codigo, numero] of [["L10833", "1"], ["L10637", "5-A"], ["CF", "195"], ["LC123", "19"]] as const) {
      const saida = sair(codigo, numero);
      expect(saida).toContain("**Segue valendo até 28/02/2027:**");
      expect(saida).toContain(DECISAO);
    }
  });

  test("LC 214 e ADCT dizem o novo início", () => {
    for (const [codigo, numero] of [["LC214", "1"], ["ADCT", "126"], ["ADCT", "127"]] as const) {
      expect(sair(codigo, numero)).toContain("só começam em 01/03/2027");
    }
  });

  test("o aviso some fora do alcance e depois do prazo", () => {
    expect(sair("CF", "5")).not.toContain(DECISAO);
    expect(sair("L10833", "1", "2027-03-01")).not.toContain("Segue valendo até");
    expect(avisoDoArtigo("LC123", "16", ["Lei Complementar 214/2025"], HOJE)).toContain("suspensas até 28/02/2027");
  });

  test("intervalo de artigos com letra", () => {
    expect(["1", "2-A", "5", "5-A"].every((a) => noIntervalo(a, "1 a 5-A"))).toBe(true);
    expect(["5-B", "6", "50"].some((a) => noIntervalo(a, "1 a 5-A"))).toBe(false);
    expect(noIntervalo("40-A", "40")).toBe(false);
  });

  test("todo artigo nomeado no arquivo existe no acervo", () => {
    for (const d of lerDecisoes()) {
      for (const [codigo, { artigos }] of Object.entries(d.revogacoes_suspensas)) {
        expect(CODIGOS_DISPONIVEIS).toContain(codigo as CodigoCodigo);
        for (const ponta of artigos.flatMap((i) => i.split(" a "))) {
          expect(buscarArtigo(codigo as CodigoCodigo, ponta), `${codigo} ${ponta}`).not.toBeNull();
        }
      }
    }
  });
});

describe("novidades", () => {
  const registro = { resumos: [mista], faltam: [] };
  const responder = (pedido: Parameters<typeof responderNovidades>[2], hoje = HOJE) => responderNovidades(registro, areas, pedido, 20, hoje);

  for (const pedido of [{ query: "o que mudou hoje" }, { query: "quando começa a CBS?" }, { query: "adiamento da CBS" }, { area: "Tributário" as const }, { de: HOJE, ate: HOJE }, {}]) {
    test(`traz a decisão: ${JSON.stringify(pedido)}`, () => {
      const saida = responder(pedido);
      expect(saida).toContain("**STF adiou para 01/03/2027");
      expect(saida).toContain(DECISAO);
    });
  }

  test("não entra onde não cabe", () => {
    for (const pedido of [{ area: "Penal" as const }, { fonte: "stj" as const }, { query: "licença paternidade" }, { de: "2026-03-01", ate: "2026-03-31" }]) {
      expect(responder(pedido)).not.toContain("STF adiou");
    }
    expect(responder({}, "2027-06-01")).not.toContain("STF adiou");
    expect(responder({ query: "CBS" }, "2027-06-01")).toContain("STF adiou");
  });
});
