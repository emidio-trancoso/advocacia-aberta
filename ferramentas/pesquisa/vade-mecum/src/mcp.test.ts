import { expect, test } from "bun:test";

import { INSTRUCOES } from "./instrucoes.js";
import { CODIGOS_DISPONIVEIS } from "./search/legislacao.js";
import { normalizarTribunal } from "./search/sumulas.js";
import { FERRAMENTAS_MEDIDAS, FORA_DO_CATALOGO, categoriasDeUso } from "./server.js";

// Estes testes sobem o servidor de verdade, que carrega o acervo inteiro ao iniciar. Em máquina
// lenta isso passa do limite padrão de 5 s sem que haja defeito.
const TEMPO_PARA_SUBIR = 60_000;

interface ToolMCP {
  name: string;
  description: string;
  inputSchema: {
    properties?: {
      codigo?: { enum?: string[] };
    };
  };
  title?: string;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}

interface RespostaMCP {
  id?: number;
  result?: {
    tools?: ToolMCP[];
    instructions?: string;
    serverInfo?: { name?: string; version?: string };
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
}

test("MCP anuncia cobertura e contagens derivadas dos dados", async () => {
  const raizMotor = new URL("..", import.meta.url).pathname;
  const processo = Bun.spawn(["bun", "run", "src/index.ts"], {
    cwd: raizMotor,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const mensagens = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "teste", version: "1.0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ];

  processo.stdin.write(mensagens.map((item) => JSON.stringify(item)).join("\n"));
  processo.stdin.write("\n");
  processo.stdin.end();

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(processo.stdout).text(),
    new Response(processo.stderr).text(),
    processo.exited,
  ]);
  expect(exitCode, stderr).toBe(0);

  const respostas = stdout
    .trim()
    .split("\n")
    .map((linha) => JSON.parse(linha) as RespostaMCP);
  const tools = respostas.find((resposta) => resposta.id === 2)?.result?.tools;
  expect(tools).toBeDefined();

  // A soma diária só aceita os nomes desta lista; ferramenta nova tem de entrar nas duas.
  expect(tools!.map((tool) => tool.name).toSorted()).toEqual([...FERRAMENTAS_MEDIDAS].toSorted());

  // Toda ferramenta diz, para quem vai autorizá-la, o que é (título) e que só lê (anotação).
  // É também o que os diretórios de conectores conferem antes de listar o servidor.
  for (const tool of tools!) {
    expect(tool.title?.trim().length ?? 0, `sem título: ${tool.name}`).toBeGreaterThan(0);
    expect(tool.annotations?.readOnlyHint, `sem marca de leitura: ${tool.name}`).toBe(true);
    expect(tool.annotations?.title, `título fora das anotações: ${tool.name}`).toBe(tool.title);
    expect(tool.name.length, `nome longo demais: ${tool.name}`).toBeLessThanOrEqual(64);
  }

  const servidor = respostas.find((resposta) => resposta.id === 1)?.result?.serverInfo;
  expect(servidor?.name).toBe("vade-mecum");

  // O método vai junto da conexão, e o texto cabe inteiro no limite de tamanho (ver instrucoes.ts).
  const instrucoes = respostas.find((resposta) => resposta.id === 1)?.result?.instructions;
  expect(instrucoes).toBe(INSTRUCOES);
  expect(Buffer.byteLength(INSTRUCOES)).toBeLessThan(2048);

  const legislacao = tools!.find((tool) => tool.name === "buscar_legislacao");
  expect(legislacao?.inputSchema.properties?.codigo?.enum).toEqual([
    ...CODIGOS_DISPONIVEIS,
    "todos",
  ]);
  expect(legislacao?.description).toContain("277 diplomas");
  // A lista por extenso de todos os diplomas passava de 20 mil caracteres.
  expect(legislacao!.description!.length).toBeLessThan(5000);
  for (const codigo of CODIGOS_DISPONIVEIS) {
    if (!/^(L|LC|D|DL)\d+A?$/.test(codigo)) {
      expect(legislacao?.description, `sigla sem explicação: ${codigo}`).toContain(` ${codigo}: `);
    }
  }

  const teses = tools!.find((tool) => tool.name === "buscar_tese");
  expect(teses?.description).toContain("3.526 teses de 284 edições");
  expect(teses?.description).toContain("compilação institucional");
  expect(teses?.description).toContain("não é vinculante por si só");

  const sumulas = tools!.find((tool) => tool.name === "buscar_sumula");
  expect(sumulas?.description).toContain("não são vinculantes por si sós");

  const temas = tools!.find((tool) => tool.name === "buscar_tema");
  expect(temas?.description).toContain("art. 927, III, do CPC");

  const temasRG = tools!.find((tool) => tool.name === "buscar_tema_rg");
  expect(temasRG?.description).toContain("repercussão geral do STF");
  expect(temasRG?.description).toContain("art. 927, III, do CPC");

  const informativo = tools!.find((tool) => tool.name === "buscar_informativo");
  expect(informativo?.description).toMatch(/\d{2}\.\d{3} julgados/);
  expect(informativo?.description).toContain("compilação institucional");
  expect(informativo?.description).toContain("não é vinculante por si só");

  const espelho = tools!.find((tool) => tool.name === "buscar_espelho");
  expect(espelho?.description).toMatch(/\d{2}\.\d{3} acórdãos/);
  expect(espelho?.description).toContain("Secretaria de Jurisprudência do STJ");
  expect(espelho?.description).toContain("não é vinculante por si só");

  const cobertura = tools!.find((tool) => tool.name === "cobertura_da_base");
  expect(cobertura?.description).toContain("não cobre");
  expect(cobertura?.description).toContain("limitações conhecidas");

  const descricoes = tools!.map((tool) => tool.description).join("\n");
  expect(descricoes).not.toContain("fontes primárias");
  expect(descricoes).not.toContain("Força: ORIENTATIVA");
  expect(descricoes).not.toContain("força persuasiva");
}, TEMPO_PARA_SUBIR);

test("filtro de tribunal aceita qualquer caixa e recusa valor desconhecido", () => {
  expect(normalizarTribunal("stj")).toBe("STJ");
  expect(normalizarTribunal("STJ")).toBe("STJ");
  expect(normalizarTribunal(" Stj ")).toBe("STJ");
  expect(normalizarTribunal("stf")).toBe("STF");
  expect(normalizarTribunal("VINCULANTE")).toBe("vinculante");
  expect(normalizarTribunal("todos")).toBe("todos");
  expect(normalizarTribunal("")).toBe("todos");
  // Valor irreconhecível precisa virar erro explícito, não busca em tudo.
  expect(normalizarTribunal("tjpr")).toBeNull();
  expect(normalizarTribunal("supremo")).toBeNull();
});

test("buscar_sumula com tribunal em minúsculas devolve o mesmo que em maiúsculas", async () => {
  const raizMotor = new URL("..", import.meta.url).pathname;
  const processo = Bun.spawn(["bun", "run", "src/index.ts"], {
    cwd: raizMotor,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const chamada = (id: number, tribunal: string) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "buscar_sumula", arguments: { query: "dano moral", tribunal, limit: 1 } },
  });

  const mensagens = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "teste", version: "1.0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    chamada(2, "STJ"),
    chamada(3, "stj"),
    chamada(4, "tjpr"),
  ];

  processo.stdin.write(mensagens.map((item) => JSON.stringify(item)).join("\n"));
  processo.stdin.write("\n");
  processo.stdin.end();

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(processo.stdout).text(),
    new Response(processo.stderr).text(),
    processo.exited,
  ]);
  expect(exitCode, stderr).toBe(0);

  const respostas = stdout
    .trim()
    .split("\n")
    .map((linha) => JSON.parse(linha) as RespostaMCP);
  const texto = (id: number) => respostas.find((r) => r.id === id)?.result?.content?.[0]?.text ?? "";

  expect(texto(2)).toContain("SÚMULA STJ");
  expect(texto(3)).toBe(texto(2));
  expect(texto(3)).not.toContain("Nenhuma súmula");

  // Tribunal inexistente avisa, em vez de devolver busca vazia como se nada existisse.
  expect(texto(4)).toContain("Tribunal indisponível");
  expect(respostas.find((r) => r.id === 4)?.result?.isError).toBe(true);

  // A telemetria vai para stderr, somada por dia e gravada ao encerrar; o stdout do stdio
  // é só protocolo.
  const somas = stderr.split("\n").filter((l) => l.includes('"uso_diario"')).map((l) => JSON.parse(l));
  expect(somas.length).toBeGreaterThan(0);
  expect(somas.every((s) => !("ts" in s) && /^\d{4}-\d{2}-\d{2}$/.test(s.dia))).toBe(true);
  expect(somas.reduce((n, s) => n + s.chamadas, 0)).toBe(3);
}, TEMPO_PARA_SUBIR);

test("a soma diária só guarda ferramenta e filtros que o catálogo reconhece", () => {
  expect(categoriasDeUso("buscar_sumula", { query: "depositário infiel", tribunal: " stj " })).toEqual({
    tool: "buscar_sumula",
    tribunal: "STJ",
    codigo: undefined,
  });
  expect(categoriasDeUso("buscar_legislacao", { codigo: "cc" }).codigo).toBe("CC");

  // Texto livre no lugar do filtro, ou no nome da ferramenta, não chega ao registro.
  const livre = categoriasDeUso("ferramenta inventada pelo cliente", {
    tribunal: "o nome do meu cliente",
    codigo: "o caso dele",
  });
  expect(livre).toEqual({ tool: FORA_DO_CATALOGO, tribunal: FORA_DO_CATALOGO, codigo: FORA_DO_CATALOGO });
  expect(categoriasDeUso("buscar_sumula", { tribunal: 42, codigo: "" })).toEqual({
    tool: "buscar_sumula",
    tribunal: undefined,
    codigo: undefined,
  });
});
