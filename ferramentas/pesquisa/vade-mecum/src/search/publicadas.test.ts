import { describe, expect, test } from "bun:test";

import dados from "../../data/leis_publicadas.json";
import { buscarArtigo, buscarLegislacao, formatArtigo, isCodigoDisponivel } from "./legislacao.js";
import { formatarMudancas, resumirMudancas, type MudancaPublicada } from "./publicadas.js";

const MUDANCA: MudancaPublicada = {
  codigo: "CPC",
  artigo: "913",
  tipo: "redacao",
  norma: "Lei 15.479/2026",
  url: "https://www.planalto.gov.br/l15479.htm",
  publicada_em: "2026-07-30",
  prazo: "1 ano",
  vale_desde: "2027-07-31",
  clausula: "Art. 4º Esta Lei entra em vigor após decorrido 1 (um) ano de sua publicação oficial.",
  texto: "Art. 913. [...]\n\nParágrafo único. Texto novo.",
};

describe("formatarMudancas", () => {
  test("diz até quando o artigo vale e o que entra depois", () => {
    const saida = formatarMudancas([MUDANCA], "Art. 913. Texto atual.", "2026-12-31");
    expect(saida).toContain("Vale como está até 30/07/2027. A partir de 31/07/2027, entra o texto novo");
    expect(saida).toContain("[Lei 15.479/2026](https://www.planalto.gov.br/l15479.htm), publicada em 30/07/2026");
    expect(saida).toContain("após decorrido 1 (um) ano");
    expect(saida).toContain("> Parágrafo único. Texto novo.");
  });

  test("o aviso muda sozinho no dia em que a lei passa a valer", () => {
    expect(formatarMudancas([MUDANCA], "Texto atual.", "2027-07-30")).toContain("Vale como está até");
    expect(formatarMudancas([MUDANCA], "Texto atual.", "2027-07-31")).toContain("Já mudou em 31/07/2027");
    expect(resumirMudancas([MUDANCA], "2027-07-31")).toContain("este artigo já mudou");
  });

  test("com duas mudanças, só a mais próxima diz até quando o artigo fica como está", () => {
    const depois = { ...MUDANCA, norma: "Lei 1/2026", vale_desde: "2033-01-01", ajustada_por: ["Lei 2/2026"] };
    const saida = formatarMudancas([depois, MUDANCA], "Texto atual.", "2026-12-31");
    expect(saida.match(/Vale como está até/g)).toHaveLength(1);
    expect(saida.indexOf("30/07/2027")).toBeLessThan(saida.indexOf("A partir de 01/01/2033, também"));
    expect(saida).toContain("com ajustes da Lei 2/2026");
  });

  test("artigo que só existe na lei nova ainda não vale", () => {
    expect(formatarMudancas([MUDANCA], "", "2026-12-31")).toContain("Ainda não vale. Entra em vigor em 31/07/2027");
  });

  test("sem data calculável, mostra a cláusula e nenhuma data de início", () => {
    const saida = formatarMudancas([{ ...MUDANCA, vale_desde: "", prazo: "" }], "Texto.", "2026-12-31");
    expect(saida).toContain("depende da cláusula abaixo");
    expect(saida).toContain(MUDANCA.clausula);
    expect(saida).not.toContain("2027");
  });

  test("avisa quando o texto compilado já mistura o que ainda não vale", () => {
    expect(formatarMudancas([MUDANCA], "Texto (Lei nº 15.479, de 2026)", "2026-12-31")).toContain(
      "pode trazer trechos que ainda não valem",
    );
  });

  test("o número da lei solto no texto não conta como citação dela", () => {
    const lc = { ...MUDANCA, norma: "Lei Complementar 214/2025" };
    const aviso = "pode trazer trechos que ainda não valem";
    for (const texto of ["Na forma do art. 214.", "Multa de R$ 214,00.", "Lei nº 14.214, de 2021.", "Lei Complementar nº 2145"]) {
      expect(formatarMudancas([lc], texto, "2026-12-31")).not.toContain(aviso);
    }
    expect(formatarMudancas([lc], "(Lei Complementar nº 214, de 2025)", "2026-12-31")).toContain(aviso);
  });

  test("artigo que só é revogado não promete texto novo", () => {
    const revoga: MudancaPublicada = { ...MUDANCA, tipo: "revogacao", texto: "o art. 913" };
    const saida = resumirMudancas([revoga], "2026-12-31") + formatarMudancas([revoga], "Texto.", "2026-12-31");
    expect(saida).toContain("O que a lei revoga está depois do texto atual.");
    expect(saida).toContain("ficam revogados");
    expect(saida.toLowerCase()).not.toContain("texto novo");
  });

  test("artigo sem mudança publicada sai sem aviso", () => {
    expect(formatarMudancas([], "Texto.", "2026-12-31")).toBe("");
    expect(resumirMudancas([], "2026-12-31")).toBe("");
  });
});

describe("leis_publicadas.json na consulta", () => {
  const alteracoes = dados.alteracoes as MudancaPublicada[];

  test("toda mudança do arquivo aparece na consulta do artigo que ela atinge", () => {
    for (const { codigo, artigo, norma } of alteracoes) {
      expect(isCodigoDisponivel(codigo)).toBe(true);
      if (!isCodigoDisponivel(codigo)) continue;
      const [achado] = buscarLegislacao(`art. ${artigo}`, codigo);
      expect(achado?.artigo.numero).toBe(artigo);
      expect(formatArtigo(codigo, achado.artigo)).toContain(norma);
    }
  });

  test("busca por palavras acha o artigo que ainda não está no texto compilado", () => {
    const nova = alteracoes.find(
      (m) => m.tipo === "redacao" && isCodigoDisponivel(m.codigo) && !buscarArtigo(m.codigo, m.artigo),
    );
    if (!nova || !isCodigoDisponivel(nova.codigo)) return;
    const consulta = nova.texto.split(/\s+/).slice(2, 14).join(" ");
    const numeros = buscarLegislacao(consulta, nova.codigo).map(({ artigo }) => artigo.numero);
    expect(numeros).toContain(nova.artigo);
  });
});
