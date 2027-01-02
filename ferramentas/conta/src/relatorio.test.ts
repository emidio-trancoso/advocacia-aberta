import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { prepararAceites, registrarAceites } from "./aceites";
import { apagarConta, prepararApagadas } from "./apagar";
import { criarAuth } from "./auth";
import { desconectar } from "./conexoes";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abrirParaLeitura, emTexto, lerOpcoes, mediana, montarRelatorio, percentil, principal, rotuloDaConta, segundaDaSemana, somarDias } from "./relatorio";
import { prepararUso, registrarUso } from "./uso";

// 2027-01-15 é uma sexta-feira; meio-dia em Brasília.
const AGORA = new Date("2027-01-15T15:00:00Z");

// As tabelas são as que a biblioteca de login cria, e as linhas entram pelo adaptador dela.
async function banco() {
  const b = new Database(":memory:");
  b.run("PRAGMA foreign_keys = ON");
  const auth = criarAuth(
    { url: "http://localhost:3013", segredo: "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste", recursos: ["http://localhost:8099/mcp"], banco: ":memory:", porta: 0, google: null, customerio: null, remetente: "teste", codigoNoRegistro: false },
    b,
  );
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  prepararUso(b);
  prepararAceites(b);
  prepararApagadas(b);
  const { adapter } = await auth.$context;
  const criar = (model: string, data: Record<string, unknown>) => adapter.create<Record<string, unknown>, { id: string }>({ model, data });
  /** Conta criada no instante dado; `google` cria também o vínculo com o Google. */
  const pessoa = async (nome: string, quando: string, google = false) => {
    const criada = new Date(quando);
    const { id } = await criar("user", { name: nome, email: `${nome}@exemplo.test`, emailVerified: true, createdAt: criada, updatedAt: criada });
    if (google) await criar("account", { accountId: `g-${nome}`, providerId: "google", userId: id, createdAt: criada, updatedAt: criada });
    return id;
  };
  const conectar = async (userId: string, clientId: string) => {
    if (!b.query("SELECT 1 FROM oauthClient WHERE clientId = ?").get(clientId)) {
      await criar("oauthClient", { clientId, name: clientId, redirectUris: ["http://localhost:9999/volta"], createdAt: AGORA, updatedAt: AGORA });
    }
    await criar("oauthConsent", { clientId, userId, scopes: ["openid"], createdAt: AGORA, updatedAt: AGORA });
  };
  const usar = (conta: string, dia: string, ferramenta: string, programa: string, chamadas: number) =>
    expect(registrarUso(b, [{ conta, dia, ferramenta, programa, chamadas }])).toBe(1);
  return { b, pessoa, conectar, usar };
}

/** Cinco contas fictícias, com um pouco de cada situação. */
async function cenario() {
  const c = await banco();
  const ana = await c.pessoa("ana", "2027-01-04T12:00:00Z", true);
  const bia = await c.pessoa("bia", "2027-01-12T12:00:00Z", true);
  // 01:30 UTC do dia 13 ainda é dia 12 em Brasília.
  const caio = await c.pessoa("caio", "2027-01-13T01:30:00Z");
  const davi = await c.pessoa("davi", "2027-01-15T12:00:00Z");
  const eva = await c.pessoa("eva", "2026-11-01T12:00:00Z");
  await c.conectar(ana, "claude");
  await c.conectar(bia, "claude");
  await c.conectar(caio, "chatgpt");
  await c.conectar(eva, "claude");
  c.usar(ana, "2027-01-06", "buscar_sumula", "Claude", 10);
  c.usar(ana, "2027-01-14", "buscar_tema", "Claude", 5);
  c.usar(ana, "2027-01-15", "buscar_sumula", "Claude", 5);
  c.usar(bia, "2027-01-12", "buscar_sumula", "Claude", 3);
  c.usar(caio, "2027-01-15", "buscar_legislacao", "ChatGPT", 1);
  c.usar(eva, "2026-11-20", "buscar_sumula", "Claude", 40);
  return { ...c, ana, bia, caio, davi, eva };
}

describe("relatório das contas", () => {
  test("contas: total, por dia e por semana no dia de Brasília, e por forma de entrada", async () => {
    const { b } = await cenario();
    const r = montarRelatorio(b, { dias: 14, agora: AGORA });
    expect(r.hoje).toBe("2027-01-15");
    expect(r.contas.total).toBe(5);
    expect(r.contas.criadas_na_janela).toBe(4);
    expect(r.contas.por_forma_de_entrada).toEqual({ google: 2, codigo_por_email: 3 });
    expect(r.contas.criadas_por_dia).toHaveLength(14);
    expect(r.contas.criadas_por_dia[0]).toEqual({ dia: "2027-01-02", contas: 0 });
    expect(r.contas.criadas_por_dia.filter((d) => d.contas > 0)).toEqual([
      { dia: "2027-01-04", contas: 1 },
      { dia: "2027-01-12", contas: 2 },
      { dia: "2027-01-15", contas: 1 },
    ]);
    expect(r.contas.criadas_por_semana).toEqual([
      { semana_de: "2026-12-28", contas: 0 },
      { semana_de: "2027-01-04", contas: 1 },
      { semana_de: "2027-01-11", contas: 3 },
    ]);
  });

  test("ativação: conectou, consultou, voltou outro dia, ativas e dias até a primeira consulta", async () => {
    const { b } = await cenario();
    const r = montarRelatorio(b, { agora: AGORA });
    expect(r.ativacao).toEqual({
      com_assistente_conectado_agora: 4,
      conectaram_ao_menos_um_assistente: 4,
      com_ao_menos_uma_consulta: 4,
      com_consulta_em_2_dias_ou_mais: 1,
      ativas_nos_ultimos_7_dias: 3,
      ativas_nos_ultimos_30_dias: 3,
      // ana 2 dias, bia 0, caio 3, eva 19.
      dias_medianos_ate_a_primeira_consulta: 2.5,
      contas_na_mediana: 4,
    });
  });

  test("uso: por dia, por ferramenta, por programa e a distribuição por conta", async () => {
    const { b } = await cenario();
    const r = montarRelatorio(b, { dias: 7, agora: AGORA });
    expect(r.uso.consultas_total).toBe(64);
    expect(r.uso.consultas_na_janela).toBe(14);
    expect(r.uso.por_conta).toEqual({ contas_com_uso: 4, mediana: 11.5, p90: 40, maximo: 40 });
    expect(r.uso.por_ferramenta).toEqual([
      { ferramenta: "buscar_sumula", consultas: 58, na_janela: 8 },
      { ferramenta: "buscar_tema", consultas: 5, na_janela: 5 },
      { ferramenta: "buscar_legislacao", consultas: 1, na_janela: 1 },
    ]);
    expect(r.uso.por_programa).toEqual([
      { programa: "Claude", consultas: 63, na_janela: 13 },
      { programa: "ChatGPT", consultas: 1, na_janela: 1 },
    ]);
    expect(r.uso.por_dia.filter((d) => d.consultas > 0)).toEqual([
      { dia: "2027-01-12", consultas: 3, contas: 1 },
      { dia: "2027-01-14", consultas: 5, contas: 1 },
      { dia: "2027-01-15", consultas: 6, contas: 2 },
    ]);
  });

  test("as contas de maior uso saem por rótulo opaco, que muda a cada execução", async () => {
    const { b, ana, eva } = await cenario();
    const r = montarRelatorio(b, { agora: AGORA, sal: "sal-de-teste" });
    expect(r.uso.maiores_contas.map((m) => [m.consultas, m.dias_com_uso])).toEqual([[40, 1], [20, 3], [3, 1], [1, 1]]);
    expect(r.uso.maiores_contas[0]!.rotulo).toBe(rotuloDaConta("sal-de-teste", eva));
    expect(r.uso.maiores_contas[0]!.rotulo).toMatch(/^[0-9a-f]{8}$/);
    const outra = montarRelatorio(b, { agora: AGORA });
    const maisUma = montarRelatorio(b, { agora: AGORA });
    expect(outra.uso.maiores_contas[0]!.rotulo).not.toBe(maisUma.uso.maiores_contas[0]!.rotulo);
    expect(r.uso.maiores_contas.some((m) => m.rotulo === ana || m.rotulo === eva)).toBe(false);
  });

  test("só as dez maiores entram", async () => {
    const c = await banco();
    for (let i = 0; i < 12; i++) c.usar(await c.pessoa(`p${i}`, "2027-01-10T12:00:00Z"), "2027-01-11", "buscar_sumula", "Claude", i + 1);
    const r = montarRelatorio(c.b, { agora: AGORA });
    expect(r.uso.maiores_contas).toHaveLength(10);
    expect(r.uso.maiores_contas.at(-1)!.consultas).toBe(3);
  });

  test("aceites: ligados agora, os dois, quem ligou e desligou, e por versão do texto", async () => {
    const { b, ana, bia, caio, davi } = await cenario();
    registrarAceites(b, ana, { boletim: true, contato_apolus: true });
    registrarAceites(b, bia, { boletim: true, contato_apolus: false });
    registrarAceites(b, caio, { boletim: true, contato_apolus: true });
    registrarAceites(b, caio, { boletim: false, contato_apolus: true });
    // Aceite feito com um texto anterior.
    b.run("INSERT INTO aceite (user_id, finalidade, aceito, versao_do_texto, em) VALUES (?, 'contato_apolus', 1, '2026-10-01', '2026-10-05T12:00:00.000Z')", [davi]);
    const r = montarRelatorio(b, { agora: AGORA });
    expect(r.aceites.boletim.ligado_agora).toBe(2);
    expect(r.aceites.boletim.ligaram_e_desligaram).toBe(1);
    expect(r.aceites.contato_apolus.ligado_agora).toBe(3);
    expect(r.aceites.contato_apolus.ligaram_e_desligaram).toBe(0);
    expect(r.aceites.com_os_dois_ligados).toBe(1);
    expect(r.aceites.contato_apolus.por_versao_do_texto.map((v) => v.contas)).toEqual([1, 2]);
    expect(r.aceites.contato_apolus.por_versao_do_texto[0]!.versao).toBe("2026-10-01");
  });

  test("saídas: a conta apagada some dos números e fica só na guarda; quem desconectou tudo aparece", async () => {
    const { b, ana, bia } = await cenario();
    registrarAceites(b, ana, { boletim: true, contato_apolus: true });
    apagarConta(b, ana);
    desconectar(b, bia, "claude");
    const r = montarRelatorio(b, { agora: AGORA });
    expect(r.contas.total).toBe(4);
    expect(r.aceites.boletim.ligado_agora).toBe(0);
    expect(r.uso.consultas_total).toBe(44);
    expect(r.saidas).toEqual({ contas_apagadas_ainda_na_guarda: 1, contas_com_uso_e_sem_assistente_conectado: 1 });
    expect(r.ativacao.com_assistente_conectado_agora).toBe(2);
    expect(r.ativacao.conectaram_ao_menos_um_assistente).toBe(3);
    expect(r.limites.join(" ")).toContain("65 minutos");
  });

  test("nenhuma saída traz e-mail, nome ou identificador de conta", async () => {
    const { b, ana, bia, caio, davi, eva } = await cenario();
    registrarAceites(b, ana, { boletim: true, contato_apolus: true });
    const r = montarRelatorio(b, { agora: AGORA });
    for (const saida of [emTexto(r), JSON.stringify(r)]) {
      expect(saida).not.toContain("@");
      expect(saida).not.toContain("exemplo.test");
      for (const id of [ana, bia, caio, davi, eva]) expect(saida).not.toContain(id);
    }
  });

  test("o texto traz as mesmas chaves do JSON", async () => {
    const { b } = await cenario();
    const r = montarRelatorio(b, { agora: AGORA });
    const texto = emTexto(r);
    const chaves = (valor: unknown): string[] =>
      Array.isArray(valor)
        ? Object.keys(valor[0] ?? {})
        : valor && typeof valor === "object"
          ? Object.entries(valor).flatMap(([chave, v]) => [chave, ...chaves(v)])
          : [];
    const { gerado_em: _g, hoje: _h, dias: _d, limites: _l, ...secoes } = r;
    for (const chave of chaves(secoes)) expect(texto).toContain(chave);
    expect(texto).toMatch(/\n  com_ao_menos_uma_consulta +4\n/);
  });

  test("banco sem uso e sem aceites: zeros, e a mediana que não dá para medir fica vazia", async () => {
    const c = await banco();
    await c.pessoa("ana", "2027-01-10T12:00:00Z");
    const r = montarRelatorio(c.b, { agora: AGORA });
    expect(r.ativacao.dias_medianos_ate_a_primeira_consulta).toBeNull();
    expect(r.uso.por_conta).toEqual({ contas_com_uso: 0, mediana: 0, p90: 0, maximo: 0 });
    expect(emTexto(r)).toContain("não dá para medir");
    // Banco que ainda não tem as tabelas deste serviço também abre.
    const vazio = new Database(":memory:");
    vazio.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT, createdAt TEXT)");
    expect(montarRelatorio(vazio, { agora: AGORA }).contas.por_forma_de_entrada).toBeNull();
  });

  test("não grava nada: roda num banco aberto só para leitura", async () => {
    const { b } = await cenario();
    const copia = Database.deserialize(b.serialize(), true);
    expect(() => montarRelatorio(copia, { agora: AGORA })).not.toThrow();
    expect(() => copia.run("CREATE TABLE x (y)")).toThrow();
  });

  test("contas de dias, semanas, mediana e percentil", () => {
    expect(somarDias("2027-01-01", -1)).toBe("2026-12-31");
    expect(segundaDaSemana("2027-01-17")).toBe("2027-01-11"); // domingo
    expect(segundaDaSemana("2027-01-11")).toBe("2027-01-11");
    expect(mediana([3, 1, 2])).toBe(2);
    expect(mediana([])).toBe(0);
    expect(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(() => montarRelatorio(new Database(":memory:"), { dias: 0 })).toThrow("--dias");
  });

  test("opções da linha de comando: com valor, sem valor e posicionais", () => {
    const ler = (argumentos: string[]) => lerOpcoes(argumentos, ["--dias", "--banco"], ["--json"], "uso: teste");
    expect(ler(["--dias", "7"]).valores.get("--dias")).toBe("7");
    expect(ler(["--dias=7", "--json"]).valores.get("--dias")).toBe("7");
    expect(ler(["--dias=7", "--json"]).ligadas.has("--json")).toBe(true);
    expect(ler(["--json"]).valores.has("--dias")).toBe(false);
    expect(ler(["boletim", "--dias", "7"]).posicionais).toEqual(["boletim"]);
    expect(() => ler(["--dias", "--json"])).toThrow("falta o valor de --dias");
    expect(() => ler(["--dias"])).toThrow("falta o valor de --dias");
    expect(() => ler(["--dias", "7", "--dias", "8"])).toThrow("opção repetida");
    expect(() => ler(["--json=sim"])).toThrow("não leva valor");
  });

  test("opção desconhecida ou com o nome errado é erro, com a linha de uso", () => {
    const ler = (argumentos: string[]) => lerOpcoes(argumentos, ["--dias"], ["--json"], "uso: teste");
    expect(() => ler(["--dia", "7"])).toThrow("opção desconhecida: --dia\nuso: teste");
    expect(() => ler(["--jsn"])).toThrow("opção desconhecida: --jsn");
    expect(() => ler(["--dias=7", "--csv"])).toThrow("opção desconhecida: --csv");
  });

  test("a linha de comando do relatório: texto, JSON, e recusa o que não conhece", async () => {
    const { b } = await cenario();
    const raiz = mkdtempSync(join(tmpdir(), "relatorio-conta-"));
    try {
      const arquivo = join(raiz, "conta.sqlite");
      b.run("VACUUM INTO ?", [arquivo]);
      const env = { CONTA_BANCO: arquivo };
      expect(principal([], { env, agora: AGORA })).toStartWith("Relatório das contas — 2027-01-15");
      const json = JSON.parse(principal(["--json", "--dias", "7"], { env, agora: AGORA })) as { dias: number; contas: { total: number } };
      expect(json.dias).toBe(7);
      expect(json.contas.total).toBe(5);
      expect(JSON.parse(principal(["--banco", arquivo, "--json"], { env: {}, agora: AGORA })).contas.total).toBe(5);
      // Nome errado não vira "30 dias" em silêncio.
      expect(() => principal(["--dia", "7"], { env })).toThrow("opção desconhecida: --dia");
      expect(() => principal(["--dias", "sete"], { env })).toThrow("--dias inválido");
      expect(() => principal(["boletim"], { env })).toThrow("argumento a mais");
      const outro = join(raiz, "nao-existe.sqlite");
      expect(() => principal(["--banco", outro])).toThrow("o banco não existe");
      expect(existsSync(outro)).toBe(false);
    } finally {
      rmSync(raiz, { recursive: true, force: true });
    }
  });

  test("a conexão do relatório espera a vez e não escreve", async () => {
    const { b } = await cenario();
    const raiz = mkdtempSync(join(tmpdir(), "relatorio-conta-"));
    try {
      const arquivo = join(raiz, "conta.sqlite");
      b.run("VACUUM INTO ?", [arquivo]);
      const banco = abrirParaLeitura(arquivo);
      try {
        expect(banco.query<{ timeout: number }, []>("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
        expect(() => banco.run("CREATE TABLE x (y)")).toThrow();
      } finally {
        banco.close();
      }
    } finally {
      rmSync(raiz, { recursive: true, force: true });
    }
  });
});
