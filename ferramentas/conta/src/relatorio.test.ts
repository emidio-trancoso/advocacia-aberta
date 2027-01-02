import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { prepararAceites, registrarAceites } from "./aceites";
import { apagadasRecentes, apagarConta, prepararApagadas } from "./apagar";
import { criarAuth } from "./auth";
import { desconectar, prepararConexoes } from "./conexoes";
import { prepararEntrada, registrarEntrada } from "./entrada";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abrirParaLeitura, emTexto, paraCircular, lerOpcoes, mediana, montarRelatorio, percentil, principal, rotuloDaConta, segundaDaSemana, somarDias } from "./relatorio";
import { prepararUso, registrarUso, somarUso } from "./uso";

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
  prepararConexoes(b);
  prepararEntrada(b);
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
  /** O lote chega ao meio-dia de Brasília do dia do uso, ou no instante dado. */
  const usar = (conta: string, dia: string, ferramenta: string, programa: string, chamadas: number, chegou = `${dia}T15:00:00Z`) =>
    expect(somarUso(b, [{ conta, dia, ferramenta, programa, chamadas }], undefined, Date.parse(chegou)).entraram).toBe(1);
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
    // Nenhuma destas contas tem a forma gravada na criação: vale o vínculo com o Google.
    expect(r.contas.por_forma_de_entrada).toEqual({ google: 2, codigo_por_email: 3, contas_pelo_registro_da_criacao: 0, contas_pelo_metodo_antigo: 5 });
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
      // ana 51 h, bia 3 h, caio 61,5 h, eva 459 h.
      horas_medianas_ate_a_primeira_consulta: 56.25,
      contas_na_mediana_em_horas: 4,
      consultaram_na_primeira_hora: 0,
      consultaram_no_primeiro_dia: 1,
      contas_com_consulta_sem_hora_da_primeira: 0,
      // ana e caio: o último lote chegou no dia 15.
      com_consulta_nas_ultimas_24_horas: 2,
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
      { programa: "claude.ai", consultas: 63, na_janela: 13 },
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
    apagarConta(b, ana, AGORA.getTime());
    desconectar(b, bia, "claude", AGORA);
    const r = montarRelatorio(b, { agora: AGORA });
    expect(r.contas.total).toBe(4);
    expect(r.aceites.boletim.ligado_agora).toBe(0);
    expect(r.uso.consultas_total).toBe(44);
    expect(r.saidas).toMatchObject({
      contas_apagadas_total: 1,
      contas_apagadas_na_janela: 1,
      contas_apagadas_ainda_na_guarda: 1,
      assistentes_desconectados_total: 1,
      assistentes_desconectados_na_janela: 1,
      contas_com_uso_e_sem_assistente_conectado: 1,
    });
    expect(r.ativacao.com_assistente_conectado_agora).toBe(2);
    expect(r.ativacao.conectaram_ao_menos_um_assistente).toBe(3);
  });

  test("contas apagadas: por dia e o total histórico, que fica depois que a guarda de uma hora esvazia", async () => {
    const { b, ana, bia, caio, davi } = await cenario();
    apagarConta(b, ana, Date.parse("2026-11-10T15:00:00Z")); // fora da janela de 14 dias
    apagarConta(b, bia, Date.parse("2027-01-13T15:00:00Z"));
    apagarConta(b, caio, Date.parse("2027-01-13T18:00:00Z"));
    apagarConta(b, davi, Date.parse("2027-01-15T14:00:00Z"));
    // Mais de 65 minutos depois de todas, a lista curta do conector já esvaziou.
    apagadasRecentes(b, AGORA.getTime() + 2 * 3_600_000);
    const r = montarRelatorio(b, { dias: 14, agora: AGORA });
    expect(r.contas.total).toBe(1);
    expect(r.saidas.contas_apagadas_ainda_na_guarda).toBe(0);
    expect(r.saidas.contas_apagadas_total).toBe(4);
    expect(r.saidas.contas_apagadas_na_janela).toBe(3);
    expect(r.saidas.contas_apagadas_por_dia).toEqual([
      { dia: "2027-01-13", contas: 2 },
      { dia: "2027-01-15", contas: 1 },
    ]);
    expect(emTexto(r)).toMatch(/\n  contas_apagadas_total +4\n/);
  });

  test("assistentes desconectados: por dia e por programa, sem a pessoa", async () => {
    const { b, ana, bia, caio, eva, conectar } = await cenario();
    await conectar(ana, "chatgpt");
    desconectar(b, eva, "claude", new Date("2026-12-01T15:00:00Z")); // fora da janela
    desconectar(b, ana, "claude", new Date("2027-01-10T15:00:00Z"));
    desconectar(b, bia, "claude", new Date("2027-01-10T20:00:00Z"));
    desconectar(b, caio, "chatgpt", new Date("2027-01-10T15:00:00Z"));
    desconectar(b, ana, "chatgpt", new Date("2027-01-14T15:00:00Z"));
    // Não havia o que desfazer: não conta.
    desconectar(b, ana, "chatgpt", new Date("2027-01-15T15:00:00Z"));
    const r = montarRelatorio(b, { dias: 14, agora: AGORA });
    expect(r.saidas.assistentes_desconectados_total).toBe(5);
    expect(r.saidas.assistentes_desconectados_na_janela).toBe(4);
    expect(r.saidas.desconectados_por_dia).toEqual([
      { dia: "2027-01-10", programa: "ChatGPT", desconexoes: 1 },
      { dia: "2027-01-10", programa: "claude.ai", desconexoes: 2 },
      { dia: "2027-01-14", programa: "ChatGPT", desconexoes: 1 },
    ]);
    expect(r.saidas.desconectados_por_programa).toEqual([
      { programa: "claude.ai", desconexoes: 3, na_janela: 2 },
      { programa: "ChatGPT", desconexoes: 2, na_janela: 2 },
    ]);
    // Apagar a conta desfaz as conexões dela, e não entra aqui.
    apagarConta(b, bia, AGORA.getTime());
    expect(montarRelatorio(b, { agora: AGORA }).saidas.assistentes_desconectados_total).toBe(5);
  });

  test("nome de programa que não é do vocabulário não aparece no relatório: soma em outros, no uso e nas desconexões", async () => {
    const { b, ana, bia, usar } = await cenario();
    // O conector entrega o programa já classificado; se chegar texto livre, ele não sai.
    usar(ana, "2027-01-15", "buscar_tese", "Assistente de ana@exemplo.test", 2);
    usar(bia, "2027-01-15", "buscar_tese", "Bia Souza", 3);
    usar(bia, "2027-01-15", "buscar_tese", "Claude Code", 4);
    usar(bia, "2027-01-15", "buscar_tese", "outro", 1);
    // Banco que ainda tem linha do contador com o nome declarado (lido antes de o serviço subir de novo).
    b.run("INSERT INTO desconexoes_por_dia VALUES ('2027-01-14', 'Assistente de ana@exemplo.test', 2), ('2027-01-14', 'outros', 1), ('2027-01-14', 'Google', 1)");
    const r = montarRelatorio(b, { dias: 14, agora: AGORA });
    expect(r.uso.por_programa).toEqual([
      { programa: "claude.ai", consultas: 63, na_janela: 23 },
      { programa: "outros", consultas: 6, na_janela: 6 },
      { programa: "Claude Code", consultas: 4, na_janela: 4 },
      { programa: "ChatGPT", consultas: 1, na_janela: 1 },
    ]);
    expect(r.saidas.desconectados_por_dia).toEqual([
      { dia: "2027-01-14", programa: "Gemini", desconexoes: 1 },
      { dia: "2027-01-14", programa: "outros", desconexoes: 3 },
    ]);
    expect(r.saidas.desconectados_por_programa).toEqual([
      { programa: "outros", desconexoes: 3, na_janela: 3 },
      { programa: "Gemini", desconexoes: 1, na_janela: 1 },
    ]);
    for (const saida of [emTexto(r), JSON.stringify(r), emTexto(paraCircular(r))]) {
      expect(saida).not.toContain("exemplo.test");
      expect(saida).not.toContain("Souza");
    }
  });

  test("--para-circular: criadas, apagadas e desconexões saem por semana, e célula menor que 5 sai como <5; sem a opção nada muda", async () => {
    const c = await cenario();
    // Seis contas criadas na semana de 4 de janeiro e apagadas na de 11: conta apagada não
    // entra nas criadas, que contam as contas que existem.
    const novas = await Promise.all(Array.from({ length: 6 }, (_, i) => c.pessoa(`n${i}`, `2027-01-0${5 + (i % 3)}T12:00:00Z`)));
    for (const [i, id] of novas.entries()) apagarConta(c.b, id, Date.parse(`2027-01-1${1 + (i % 2)}T15:00:00Z`));
    apagarConta(c.b, c.davi, Date.parse("2027-01-06T15:00:00Z"));
    for (let i = 0; i < 5; i++) {
      await c.conectar(c.eva, "claude");
      desconectar(c.b, c.eva, "claude", new Date(`2027-01-1${1 + (i % 3)}T15:00:00Z`));
    }
    desconectar(c.b, c.caio, "chatgpt", new Date("2027-01-12T15:00:00Z"));
    const completo = montarRelatorio(c.b, { dias: 14, agora: AGORA });
    const circular = paraCircular(completo);

    // Sem a opção: por dia, com os números.
    expect(completo.saidas.contas_apagadas_por_dia).toEqual([
      { dia: "2027-01-06", contas: 1 },
      { dia: "2027-01-11", contas: 3 },
      { dia: "2027-01-12", contas: 3 },
    ]);
    expect("para_circular" in completo).toBe(false);

    // Com a opção: por semana, e nada abaixo de 5 aparece.
    expect(circular.para_circular).toBe(true);
    expect("criadas_por_dia" in circular.contas).toBe(false);
    expect(circular.contas.criadas_por_semana).toEqual([
      { semana_de: "2026-12-28", contas: "<5" },
      { semana_de: "2027-01-04", contas: "<5" },
      { semana_de: "2027-01-11", contas: "<5" },
    ]);
    expect("contas_apagadas_por_dia" in circular.saidas).toBe(false);
    expect("desconectados_por_dia" in circular.saidas).toBe(false);
    expect(circular.saidas.contas_apagadas_por_semana).toEqual([
      { semana_de: "2027-01-04", contas: "<5" },
      { semana_de: "2027-01-11", contas: 6 },
    ]);
    expect(circular.saidas.desconectados_por_semana).toEqual([
      { semana_de: "2027-01-11", programa: "ChatGPT", desconexoes: "<5" },
      { semana_de: "2027-01-11", programa: "claude.ai", desconexoes: 5 },
    ]);
    expect(circular.saidas.desconectados_por_programa).toEqual([
      { programa: "claude.ai", desconexoes: 5, na_janela: 5 },
      { programa: "ChatGPT", desconexoes: "<5", na_janela: "<5" },
    ]);
    expect(circular.limites.at(-1)).toContain("Versão para circular");
    // O resto é o mesmo relatório.
    expect(circular.uso).toEqual(completo.uso);
    expect(circular.ativacao).toEqual(completo.ativacao);
    const texto = emTexto(circular);
    expect(texto).toMatch(/contas_apagadas_por_semana\n +semana_de +contas\n +2027-01-04 +<5\n +2027-01-11 +6\n/);
    expect(texto).not.toContain("criadas_por_dia");
  });

  test("tempo até a primeira consulta em horas: mediana, primeira hora, primeiro dia, e quem fica de fora", async () => {
    const c = await banco();
    const criadaEm = "2027-01-10T12:00:00Z";
    const [rapida, nahora, nodia, lenta, antiga, parada] = await Promise.all(["rapida", "nahora", "nodia", "lenta", "antiga", "parada"].map((n) => c.pessoa(n, criadaEm)));
    c.usar(rapida!, "2027-01-10", "buscar_sumula", "Claude", 1, "2027-01-10T12:30:00Z"); // 0,5 h
    c.usar(nahora!, "2027-01-10", "buscar_sumula", "Claude", 1, "2027-01-10T13:00:00Z"); // 1 h: ainda é a primeira hora
    c.usar(nodia!, "2027-01-10", "buscar_sumula", "Claude", 1, "2027-01-10T22:00:00Z"); // 10 h
    c.usar(lenta!, "2027-01-13", "buscar_sumula", "Claude", 1, "2027-01-13T12:00:00Z"); // 72 h
    // O segundo lote não muda a primeira consulta.
    c.usar(rapida!, "2027-01-14", "buscar_sumula", "Claude", 1, "2027-01-14T12:00:00Z");
    // Conta que já consultava antes de os instantes existirem: tem uso somado e nenhum instante.
    c.b.run("INSERT INTO uso VALUES (?, '2027-01-11', 'buscar_sumula', 'Claude', 9)", [antiga!]);
    c.usar(antiga!, "2027-01-15", "buscar_sumula", "Claude", 1, "2027-01-15T14:00:00Z");
    void parada;
    const r = montarRelatorio(c.b, { agora: AGORA });
    expect(r.ativacao).toMatchObject({
      com_ao_menos_uma_consulta: 5,
      // 0,5, 1, 10 e 72: a mediana é 5,5.
      horas_medianas_ate_a_primeira_consulta: 5.5,
      contas_na_mediana_em_horas: 4,
      consultaram_na_primeira_hora: 2,
      consultaram_no_primeiro_dia: 3,
      contas_com_consulta_sem_hora_da_primeira: 1,
      // A antiga entra na mediana em dias, que não depende do instante.
      contas_na_mediana: 5,
      // A antiga, às 14h do dia 15; a rápida consultou pela última vez na véspera, às 12h, há mais de 24 horas.
      com_consulta_nas_ultimas_24_horas: 1,
    });
    expect(r.limites.join("\n")).toContain("1 conta(s) com consulta anterior a esse registro ficam fora da mediana em horas");
    // Sem conta antiga, a frase das que ficam de fora não aparece.
    apagarConta(c.b, antiga!, AGORA.getTime());
    const depois = montarRelatorio(c.b, { agora: AGORA });
    expect(depois.ativacao.contas_com_consulta_sem_hora_da_primeira).toBe(0);
    expect(depois.limites.join("\n")).not.toContain("ficam fora da mediana");
  });

  test("forma de entrada: vale a gravada na criação; conta sem ela cai no método antigo", async () => {
    const c = await banco();
    const quando = "2027-01-10T12:00:00Z";
    // Criou pelo código e depois vinculou o Google: o método antigo diria Google.
    registrarEntrada(c.b, await c.pessoa("ana", quando, true), "codigo_por_email");
    registrarEntrada(c.b, await c.pessoa("bia", quando, true), "google");
    registrarEntrada(c.b, await c.pessoa("caio", quando), "codigo_por_email");
    // Duas contas anteriores ao registro: uma com vínculo com o Google, outra sem.
    await c.pessoa("davi", quando, true);
    await c.pessoa("eva", quando);
    const r = montarRelatorio(c.b, { agora: AGORA });
    expect(r.contas.por_forma_de_entrada).toEqual({ google: 2, codigo_por_email: 3, contas_pelo_registro_da_criacao: 3, contas_pelo_metodo_antigo: 2 });
    expect(r.limites.join("\n")).toContain("2 conta(s) criada(s) antes do registro da forma de entrada");
    // Com todas registradas, a ressalva do método antigo some.
    for (const nome of ["davi", "eva"]) {
      registrarEntrada(c.b, c.b.query<{ id: string }, [string]>("SELECT id FROM user WHERE name = ?").get(nome)!.id, "codigo_por_email");
    }
    const todas = montarRelatorio(c.b, { agora: AGORA });
    expect(todas.contas.por_forma_de_entrada).toEqual({ google: 1, codigo_por_email: 4, contas_pelo_registro_da_criacao: 5, contas_pelo_metodo_antigo: 0 });
    expect(todas.limites.join("\n")).not.toContain("método antigo");
  });

  test("limites: o que deixou de ser limite não aparece; o que resta diz desde quando se conta", async () => {
    const { b } = await cenario();
    b.run("UPDATE configuracao_interna SET valor = '2027-01-03' WHERE chave = 'rastros_desde'");
    const r = montarRelatorio(b, { agora: AGORA });
    const limites = r.limites.join("\n");
    expect(r.saidas.contadas_desde).toBe("2027-01-03");
    expect(limites).toContain("contados desde 2027-01-03");
    for (const antigo of ["65 minutos", "não deixa registro", "em dias, porque o uso é guardado por dia", "não o total de quem já saiu"]) expect(limites).not.toContain(antigo);
    expect(r.limites).toHaveLength(5);

    // Banco que ainda não subiu com esta versão: o relatório abre e diz o que falta.
    const velho = new Database(":memory:");
    velho.run("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT, createdAt TEXT)");
    velho.run("CREATE TABLE account (id TEXT PRIMARY KEY, userId TEXT, providerId TEXT)");
    velho.run("INSERT INTO user VALUES ('u1', 'ana@exemplo.test', '2027-01-10T12:00:00Z')");
    const semRastros = montarRelatorio(velho, { agora: AGORA });
    expect(semRastros.saidas).toMatchObject({ contadas_desde: null, contas_apagadas_total: 0, assistentes_desconectados_total: 0 });
    expect(semRastros.contas.por_forma_de_entrada).toEqual({ google: 0, codigo_por_email: 1, contas_pelo_registro_da_criacao: 0, contas_pelo_metodo_antigo: 1 });
    expect(semRastros.limites.join("\n")).toContain("ainda não tem os contadores");
    expect(semRastros.limites.join("\n")).toContain("ainda não guarda a hora da primeira consulta");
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
      // --para-circular vale no texto e no JSON; sem ela, a saída continua a de antes.
      const circular = JSON.parse(principal(["--json", "--para-circular"], { env, agora: AGORA })) as { para_circular?: boolean; contas: Record<string, unknown> };
      expect(circular.para_circular).toBe(true);
      expect(Object.keys(circular.contas)).not.toContain("criadas_por_dia");
      expect(principal(["--para-circular"], { env, agora: AGORA })).toContain("<5");
      expect(principal([], { env, agora: AGORA })).not.toContain("<5");
      expect(Object.keys((JSON.parse(principal(["--json"], { env, agora: AGORA })) as { contas: Record<string, unknown> }).contas)).toContain("criadas_por_dia");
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
