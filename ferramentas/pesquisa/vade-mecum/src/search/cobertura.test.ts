import { describe, expect, test } from "bun:test";

import { TOTAL_EDICOES_JT, TOTAL_TESES_STJ } from "./jt.js";
import {
  CODIGOS_DISPONIVEIS,
  listarLegislacaoDisponivel,
  normalizarCodigo,
  resolverCodigos,
  type CodigoCodigo,
} from "./legislacao.js";
import { TOTAIS_SUMULAS } from "./sumulas.js";
import { TOTAL_TEMAS_STJ } from "./temas.js";
import { TEMAS_RG_OMITIDOS, TOTAL_TEMAS_RG_STF } from "./temas_rg_stf.js";
import {
  TOTAL_EDICOES_INFORMATIVO,
  TOTAL_INFORMATIVOS_STF,
} from "./informativo_stf.js";
import {
  TOTAL_ESPELHOS_STJ,
  TOTAL_ORGAOS_ESPELHOS,
} from "./espelhos_stj.js";
import {
  formatCobertura,
  LIMITACOES_DECLARADAS,
  listarFamilias,
  rodapeSnapshot,
  rodapeSnapshotLegislacao,
} from "./cobertura.js";

const CODIGOS_ESPERADOS: CodigoCodigo[] = [
  "ADCT",
  "CAG",
  "CBA",
  "CBT",
  "CC",
  "CCOM",
  "CDC",
  "CE",
  "CF",
  "CFLO",
  "CLT",
  "CMIN",
  "CP",
  "CPC",
  "CPM",
  "CPP",
  "CPPM",
  "CTB",
  "CTN",
  "D10278",
  "D11034",
  "D2044",
  "D2181",
  "D3413",
  "D4311",
  "D70235",
  "D7962",
  "D8660",
  "D9039",
  "D9734",
  "D9936",
  "DL1598",
  "DL167",
  "DL3365",
  "DL73",
  "DL911",
  "ECA",
  "ECID",
  "ED",
  "EDT",
  "EI",
  "EIND",
  "EIR",
  "EJUV",
  "EMET",
  "EMIL",
  "EMUS",
  "EOAB",
  "EPC",
  "EPD",
  "EREF",
  "ET",
  "FGTS",
  "L10101",
  "L10185",
  "L10233",
  "L10259",
  "L10522",
  "L10637",
  "L10666",
  "L10684",
  "L10779",
  "L10820",
  "L10833",
  "L10865",
  "L10887",
  "L10931",
  "L10962",
  "L11076",
  "L11079",
  "L11107",
  "L11417",
  "L11419",
  "L11441",
  "L11445",
  "L11598",
  "L11638",
  "L11770",
  "L11788",
  "L11795",
  "L11804",
  "L11977",
  "L12010",
  "L12030",
  "L12037",
  "L12153",
  "L12305",
  "L12318",
  "L12414",
  "L12506",
  "L12529",
  "L12618",
  "L12741",
  "L12815",
  "L12846",
  "L12850",
  "L12865",
  "L13019",
  "L13058",
  "L13103",
  "L13116",
  "L13140",
  "L13165",
  "L13257",
  "L13260",
  "L13300",
  "L13303",
  "L13431",
  "L13455",
  "L13460",
  "L13465",
  "L13487",
  "L13488",
  "L13726",
  "L13775",
  "L13777",
  "L13786",
  "L13848",
  "L13869",
  "L13874",
  "L13966",
  "L13988",
  "L14026",
  "L14063",
  "L14113",
  "L14129",
  "L14181",
  "L14192",
  "L14195",
  "L14208",
  "L14211",
  "L14286",
  "L14344",
  "L14382",
  "L14430",
  "L14442",
  "L14478",
  "L14611",
  "L14711",
  "L15040",
  "L1521",
  "L3207",
  "L4090",
  "L4320",
  "L4591",
  "L4595",
  "L4717",
  "L4728",
  "L4749",
  "L4886",
  "L4950A",
  "L5474",
  "L5478",
  "L5584",
  "L5764",
  "L5889",
  "L6019",
  "L605",
  "L6091",
  "L6099",
  "L6321",
  "L6360",
  "L6385",
  "L6515",
  "L6533",
  "L6615",
  "L6729",
  "L6766",
  "L6858",
  "L6938",
  "L6996",
  "L7064",
  "L7357",
  "L7418",
  "L7444",
  "L7492",
  "L7689",
  "L7713",
  "L7716",
  "L7783",
  "L7960",
  "L7998",
  "L8009",
  "L8038",
  "L8072",
  "L8080",
  "L8112",
  "L8137",
  "L8142",
  "L8212",
  "L8245",
  "L8437",
  "L8560",
  "L8629",
  "L8929",
  "L8934",
  "L8935",
  "L8971",
  "L8987",
  "L8989",
  "L9029",
  "L9096",
  "L9249",
  "L9278",
  "L9279",
  "L9289",
  "L9296",
  "L9307",
  "L9427",
  "L9430",
  "L9434",
  "L9455",
  "L9478",
  "L9492",
  "L9494",
  "L9504",
  "L9507",
  "L9514",
  "L9537",
  "L9601",
  "L9605",
  "L9609",
  "L9610",
  "L9613",
  "L9656",
  "L9709",
  "L9717",
  "L9782",
  "L9784",
  "L9787",
  "L9790",
  "L9796",
  "L9807",
  "L9868",
  "L9882",
  "L9961",
  "L9985",
  "L9986",
  "LACP",
  "LAI",
  "LBPS",
  "LC105",
  "LC108",
  "LC109",
  "LC116",
  "LC123",
  "LC135",
  "LC142",
  "LC150",
  "LC182",
  "LC214",
  "LC220",
  "LC225",
  "LC227",
  "LC64",
  "LC80",
  "LC87",
  "LCP",
  "LD",
  "LDB",
  "LEF",
  "LEP",
  "LGPD",
  "LGT",
  "LIA",
  "LINDB",
  "LJE",
  "LLC",
  "LMIG",
  "LMP",
  "LMS",
  "LOAS",
  "LREF",
  "LRF",
  "LRP",
  "LSA",
  "MCI",
];

// A base se atualiza sozinha de hora em hora: a contagem esperada vem do manifesto
// publicado, e não de um número escrito aqui.
const SNAPSHOTS = (await Bun.file(
  new URL("../../../../../base-juridica/snapshots.json", import.meta.url).pathname,
).json()) as { arquivos: Record<string, { registros: number }> };
const publicados = (arquivo: string) => SNAPSHOTS.arquivos[arquivo]!.registros;

describe("cobertura declarada pelo motor", () => {
  test("expõe exatamente os 277 diplomas que possuem arquivo", () => {
    expect([...CODIGOS_DISPONIVEIS].sort()).toEqual(CODIGOS_ESPERADOS);
    expect(resolverCodigos("todos").toSorted()).toEqual(CODIGOS_ESPERADOS);
  });

  test("aceita EI agora que o Estatuto da Pessoa Idosa tem base", () => {
    // Até a expansão de julho de 2026, EI era anunciado sem arquivo (BASE-003)
    // e precisava ser recusado; hoje o código resolve para a base promovida.
    expect(normalizarCodigo("EI")).toBe("EI");
    expect(normalizarCodigo("ei")).toBe("EI");
  });

  test("código desconhecido continua produzindo null", () => {
    expect(normalizarCodigo("XYZ")).toBeNull();
    expect(normalizarCodigo("E I")).toBeNull();
  });

  test("carrega e descreve todos os diplomas disponíveis", () => {
    const legislacoes = listarLegislacaoDisponivel();
    expect(legislacoes).toHaveLength(277);
    expect(legislacoes.reduce((total, item) => total + item.registros, 0)).toBe(
      Object.entries(SNAPSHOTS.arquivos)
        .filter(([arquivo]) => arquivo.startsWith("lei_"))
        .reduce((total, [, item]) => total + item.registros, 0),
    );
    for (const item of legislacoes) {
      expect(item.registros).toBeGreaterThan(0);
      expect(item.urlBase).toStartWith("https://www.planalto.gov.br/");
    }
  });

  test("deriva as quantidades das bases carregadas", () => {
    expect(TOTAIS_SUMULAS).toEqual({
      STJ: publicados("sumulas_stj.json"),
      STF: publicados("sumulas_stf.json"),
      vinculantes: publicados("sumulas_vinculantes.json"),
    });
    expect(TOTAL_TESES_STJ).toBe(publicados("jt_stj.json"));
    expect(TOTAL_EDICOES_JT).toBeGreaterThanOrEqual(284);
    expect(TOTAL_TEMAS_STJ).toBe(publicados("flash_temas_stj.json"));
    expect(TOTAL_TEMAS_RG_STF).toBe(publicados("temas_rg_stf.json"));
    expect(TOTAL_INFORMATIVOS_STF).toBe(publicados("informativo_stf.json"));
    expect(TOTAL_EDICOES_INFORMATIVO).toBeGreaterThanOrEqual(1229);
    expect(TOTAL_ESPELHOS_STJ).toBe(publicados("espelhos_stj.json"));
    expect(TOTAL_ORGAOS_ESPELHOS).toBe(4);
  });
});

describe("cobertura e limitações chegam a quem consulta", () => {
  test("declara data de captura para toda família anunciada", () => {
    const familias = listarFamilias();
    expect(familias.length).toBeGreaterThan(0);
    for (const familia of familias) {
      expect(familia.registros).toBeGreaterThan(0);
      // dd/mm/aaaa, ou "dd/mm/aaaa a dd/mm/aaaa" quando a família tem diplomas
      // promovidos em datas diferentes.
      expect(familia.geradoEm).toMatch(
        /^\d{2}\/\d{2}\/\d{4}( a \d{2}\/\d{2}\/\d{4})?$/,
      );
    }
  });

  test("todo item aberto do backlog está declarado nas limitações", async () => {
    // A base tem limitações reais e conhecidas; o risco não é tê-las, é quem
    // consulta não saber delas. Este teste impede que um item aberto no backlog
    // fique invisível para o MCP — omissão silenciosa é o defeito, não a lacuna.
    const backlog = await Bun.file(
      new URL("../../../../../base-juridica/BACKLOG.md", import.meta.url).pathname,
    ).text();
    const abertos = backlog
      .split("\n")
      // Dois formatos de estado convivem no backlog: "| aberto |" (itens
      // antigos) e "| **aberto em <data>** ... |" (itens recentes, com o
      // histórico na própria célula). Ignorar o segundo deixou o BASE-048
      // fora das limitações por três semanas sem que este teste acusasse.
      .filter((linha) => /\|\s*(aberto|\*\*aberto em [^*]+\*\*)[^|]*\|\s*$/.test(linha))
      .map((linha) => linha.match(/`(BASE-\d+)`/)?.[1])
      .filter((id): id is string => Boolean(id));

    expect(abertos.length).toBeGreaterThan(0);
    const declarados = new Set(LIMITACOES_DECLARADAS.map((item) => item.id));
    for (const id of abertos) expect(declarados).toContain(id);
  });

  test("temas de RG omitidos por lacuna da fonte aparecem na cobertura", () => {
    // BASE-048: tema sem título na exportação fica fora da coleção, mas quem
    // busca por ele precisa saber que existe. Sem omitidos, o detalhe é o
    // padrão; com omitidos, cada número aparece com o leading case.
    const familia = listarFamilias().find((f) => f.chave === "temas_rg_stf");
    expect(familia).toBeDefined();
    if (TEMAS_RG_OMITIDOS.length === 0) {
      expect(familia?.detalhe).toBe("precedentes qualificados");
      return;
    }
    expect(familia?.detalhe).toContain("sem título na exportação oficial");
    for (const tema of TEMAS_RG_OMITIDOS) {
      expect(familia?.detalhe).toContain(`${tema.numero} (${tema.leadingCase}`);
      expect(formatCobertura()).toContain(String(tema.numero));
    }
  });

  test("o relatório mostra cada limitação que afeta cobertura", () => {
    const relatorio = formatCobertura();
    for (const item of LIMITACOES_DECLARADAS) {
      if (item.afetaCobertura) expect(relatorio).toContain(item.id);
    }
    expect(relatorio).toContain("não é prova de");
  });

  test("o rodapé de proveniência traz a data da captura consultada", () => {
    const rodape = rodapeSnapshot("temas_rg_stf");
    const rg = listarFamilias().find((item) => item.chave === "temas_rg_stf")!;
    expect(rodape).toContain(rg.geradoEm);
    expect(rodape).toContain("cobertura_da_base");

    const legislacao = rodapeSnapshotLegislacao(["CF", "CC", "CF"]);
    expect(legislacao).toContain("CF em ");
    expect(legislacao).toContain("CC em ");
    // Código repetido não repete o trecho.
    expect(legislacao.match(/CF em /g)).toHaveLength(1);
  });
});
