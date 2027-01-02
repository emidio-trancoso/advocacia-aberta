// O serviço inteiro, de pé, num banco descartável: o que só aparece com o login de verdade
// da biblioteca e com as rotas ligadas. O código de entrada sai no registro do próprio
// serviço (CONTA_CODIGO_NO_REGISTRO=1), de onde o teste o lê.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSAO_DO_TEXTO } from "./aceites";
import { lerCsv, MOTIVO_APAGOU, principal } from "./exportar";
import { montarRelatorio } from "./relatorio";

const PRAZO = 60_000;
const pasta = mkdtempSync(join(tmpdir(), "conta-teste-"));
const arquivo = join(pasta, "conta.sqlite");

async function portaLivre(): Promise<number> {
  const provisorio = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const porta = provisorio.port as number;
  await provisorio.stop(true);
  return porta;
}

interface Servico {
  readonly url: string;
  readonly linhas: string[];
  parar(): Promise<void>;
}

async function subir(): Promise<Servico> {
  const porta = await portaLivre();
  const url = `http://127.0.0.1:${porta}`;
  const processo = Bun.spawn(["bun", "run", join(import.meta.dir, "servidor.ts")], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      CONTA_URL: url,
      CONTA_SEGREDO: "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste",
      CONTA_RECURSOS: "http://127.0.0.1:8099/mcp",
      CONTA_BANCO: arquivo,
      CONTA_CODIGO_NO_REGISTRO: "1",
      // Credenciais de mentira: bastam para o serviço montar o endereço do Google, que o teste só lê.
      GOOGLE_CLIENT_ID: "cliente-de-teste.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "segredo-de-teste",
      PORT: String(porta),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const linhas: string[] = [];
  void (async () => {
    let resto = "";
    const leitor = processo.stdout.getReader();
    const texto = new TextDecoder();
    for (;;) {
      const { value, done } = await leitor.read();
      if (done) break;
      resto += texto.decode(value, { stream: true });
      const partes = resto.split("\n");
      resto = partes.pop() ?? "";
      linhas.push(...partes);
    }
  })();
  const limite = Date.now() + PRAZO;
  while (!linhas.some((l) => l.startsWith("Conta ouvindo"))) {
    if (Date.now() > limite || processo.exitCode !== null) throw new Error("o serviço de conta não subiu");
    await Bun.sleep(50);
  }
  return {
    url,
    linhas,
    async parar() {
      processo.kill();
      await processo.exited;
    },
  };
}

/** Os eventos (linhas em JSON) que o serviço escreveu no registro. */
const eventos = (s: Servico, evento: string) =>
  s.linhas.flatMap((linha) => {
    try {
      const lido = JSON.parse(linha) as Record<string, unknown>;
      return lido.evento === evento ? [lido] : [];
    } catch {
      return [];
    }
  });

let rede = 0;
/** Entra com o código por e-mail e devolve o cookie da sessão. Cada entrada vem de um endereço de rede, por causa do limite de pedidos. */
async function entrar(s: Servico, email: string): Promise<string> {
  rede += 1;
  const cabecalhos = { "content-type": "application/json", origin: s.url, "x-forwarded-for": `10.0.0.${rede}` };
  const antes = eventos(s, "codigo_de_entrada").length;
  const pedido = await fetch(`${s.url}/api/auth/email-otp/send-verification-otp`, { method: "POST", headers: cabecalhos, body: JSON.stringify({ email, type: "sign-in" }) });
  expect(pedido.status).toBe(200);
  const limite = Date.now() + 10_000;
  while (eventos(s, "codigo_de_entrada").length === antes) {
    if (Date.now() > limite) throw new Error("o código de entrada não apareceu no registro");
    await Bun.sleep(20);
  }
  const codigo = String(eventos(s, "codigo_de_entrada").at(-1)!.codigo);
  const entrada = await fetch(`${s.url}/api/auth/sign-in/email-otp`, { method: "POST", headers: cabecalhos, body: JSON.stringify({ email, otp: codigo }) });
  expect(entrada.status).toBe(200);
  return entrada.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

const postar = (s: Servico, caminho: string, cookie: string, corpo: unknown) =>
  fetch(`${s.url}${caminho}`, { method: "POST", headers: { "content-type": "application/json", origin: s.url, cookie }, body: JSON.stringify(corpo) });

/** Outra conexão com o mesmo arquivo, para o teste arrumar o que o tempo arrumaria. */
function noBanco<T>(usar: (b: Database) => T): T {
  const b = new Database(arquivo);
  b.run("PRAGMA busy_timeout = 5000");
  try {
    return usar(b);
  } finally {
    b.close();
  }
}

const marcados = async (s: Servico, cookie: string) => {
  const html = await (await fetch(`${s.url}/conta`, { headers: { cookie } })).text();
  return {
    boletim: /<input id="boletim" type="checkbox" checked>/.test(html),
    contato_apolus: /<input id="contato_apolus" type="checkbox" checked>/.test(html),
    versao: /<form id="form-aceites"[^>]*\sdata-versao="([^"]*)"/.exec(html)?.[1],
  };
};

let servico: Servico;
beforeAll(async () => {
  servico = await subir();
}, PRAZO);
afterAll(async () => {
  await servico?.parar();
  rmSync(pasta, { recursive: true, force: true });
});

describe("o serviço de pé", () => {
  test("/saude confere o banco e as chaves: num serviço novo as chaves já existem", async () => {
    const resposta = await fetch(`${servico.url}/saude`);
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ status: "ok", service: "conta" });
    expect(noBanco((b) => (b.query("SELECT COUNT(*) AS n FROM jwks").get() as { n: number }).n)).toBeGreaterThan(0);
  }, PRAZO);

  test("a limpeza roda na subida e registra uma linha", async () => {
    const limite = Date.now() + 10_000;
    while (eventos(servico, "limpeza").length === 0 && Date.now() < limite) await Bun.sleep(20);
    expect(eventos(servico, "limpeza")[0]).toMatchObject({ registros: 0, sessoes: 0, pendencias: 0, acessos: 0, renovacoes: 0 });
  }, PRAZO);

  test("ligar um aceite pede a versão do texto que está no ar; desligar vale sempre", async () => {
    const cookie = await entrar(servico, "ana@exemplo.test");
    expect(await marcados(servico, cookie)).toEqual({ boletim: false, contato_apolus: false, versao: VERSAO_DO_TEXTO });

    const antiga = await postar(servico, "/aceites", cookie, { versao: "2020-01-01", boletim: true });
    expect(antiga.status).toBe(409);
    const semVersao = await postar(servico, "/aceites", cookie, { boletim: true });
    expect(semVersao.status).toBe(400);
    expect((await marcados(servico, cookie)).boletim).toBe(false);

    const ligou = await postar(servico, "/aceites", cookie, { versao: VERSAO_DO_TEXTO, boletim: true, contato_apolus: true });
    expect(ligou.status).toBe(200);
    // A resposta traz o estado como ficou, para a tela se acertar por ele.
    expect(await ligou.json()).toEqual({ ok: true, aceites: { boletim: true, contato_apolus: true } });
    expect(await marcados(servico, cookie)).toMatchObject({ boletim: true, contato_apolus: true });

    // Aba aberta com o texto antigo, e pedido sem versão: desligar vale nos dois casos.
    expect((await postar(servico, "/aceites", cookie, { versao: "2020-01-01", boletim: false })).status).toBe(200);
    expect(await marcados(servico, cookie)).toMatchObject({ boletim: false, contato_apolus: true });
    expect((await postar(servico, "/aceites", cookie, { contato_apolus: false })).status).toBe(200);
    expect(await marcados(servico, cookie)).toMatchObject({ boletim: false, contato_apolus: false });

    // Aba velha, que ainda mostra o boletim ligado, envia só o aceite clicado: o boletim segue desligado.
    expect((await postar(servico, "/aceites", cookie, { versao: VERSAO_DO_TEXTO, contato_apolus: true })).status).toBe(200);
    expect(await marcados(servico, cookie)).toMatchObject({ boletim: false, contato_apolus: true });
    const gravadas = noBanco((b) => b.query("SELECT DISTINCT versao_do_texto AS v FROM aceite").all());
    expect(gravadas).toEqual([{ v: VERSAO_DO_TEXTO }]);

    // Aba aberta antes da implantação: manda os dois aceites, sem versão. Repetir o que
    // está gravado passa; ligar o que está desligado continua recusado.
    const repetiu = await postar(servico, "/aceites", cookie, { boletim: false, contato_apolus: true });
    expect(repetiu.status).toBe(200);
    expect(await repetiu.json()).toEqual({ ok: true, aceites: { boletim: false, contato_apolus: true } });
    expect((await postar(servico, "/aceites", cookie, { boletim: true, contato_apolus: true })).status).toBe(400);
    expect(await marcados(servico, cookie)).toMatchObject({ boletim: false, contato_apolus: true });
  }, PRAZO);

  test("GET /aceites devolve o estado de quem está na sessão, e só dela", async () => {
    const semSessao = await fetch(`${servico.url}/aceites`);
    expect(semSessao.status).toBe(401);
    const cookie = await entrar(servico, "dora@exemplo.test");
    const antes = await fetch(`${servico.url}/aceites`, { headers: { cookie } });
    expect(antes.status).toBe(200);
    expect(antes.headers.get("cache-control")).toBe("no-store");
    expect(await antes.json()).toEqual({ aceites: { boletim: false, contato_apolus: false } });
    await postar(servico, "/aceites", cookie, { versao: VERSAO_DO_TEXTO, boletim: true });
    expect(await (await fetch(`${servico.url}/aceites`, { headers: { cookie } })).json()).toEqual({ aceites: { boletim: true, contato_apolus: false } });
    // Consultar não grava nada.
    expect(noBanco((b) => (b.query("SELECT COUNT(*) AS n FROM aceite a JOIN user u ON u.id = a.user_id WHERE u.email = 'dora@exemplo.test'").get() as { n: number }).n)).toBe(1);
  }, PRAZO);

  test("outro processo escrevendo no banco: a escrita do serviço espera e passa", async () => {
    const cookie = await entrar(servico, "edu@exemplo.test");
    const outro = new Database(arquivo);
    let resposta: Response;
    let demorou: number;
    try {
      // A trava de escrita fica com a outra conexão por 300 ms.
      outro.run("BEGIN IMMEDIATE");
      const inicio = Date.now();
      const pedido = postar(servico, "/aceites", cookie, { versao: VERSAO_DO_TEXTO, boletim: true });
      await Bun.sleep(300);
      outro.run("COMMIT");
      resposta = await pedido;
      demorou = Date.now() - inicio;
    } finally {
      outro.close();
    }
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ ok: true, aceites: { boletim: true, contato_apolus: false } });
    expect(demorou).toBeGreaterThanOrEqual(300);
  }, PRAZO);

  test("quem vem confirmar o login tem a reautenticação pedida ao Google; o login comum segue como era", async () => {
    const pedir = async (extra: Record<string, unknown>) => {
      const resposta = await fetch(`${servico.url}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: servico.url },
        body: JSON.stringify({ provider: "google", callbackURL: "/conta", disableRedirect: true, ...extra }),
      });
      expect(resposta.status).toBe(200);
      return new URL(((await resposta.json()) as { url: string }).url);
    };
    const comum = await pedir({});
    expect(comum.hostname).toBe("accounts.google.com");
    expect(comum.searchParams.getAll("prompt")).toEqual(["select_account"]);
    const confirmando = await pedir({ additionalParams: { prompt: "login" } });
    expect(confirmando.searchParams.getAll("prompt")).toEqual(["login"]);
    // Desistir no Google, vindo de confirmar, volta para a tela de entrar com o mesmo pedido.
    const desistiu = await (await fetch(`${servico.url}/nao-entrou?confirmar=1&error=access_denied`)).text();
    expect(desistiu).toContain('href="/entrar?confirmar=1"');
    expect(await (await fetch(`${servico.url}/nao-entrou?confirmar=2`)).text()).toContain('href="/entrar"');
  }, PRAZO);

  test("apagar a conta pede login de menos de 15 minutos, além do e-mail digitado", async () => {
    const email = "bia@exemplo.test";
    const cookie = await entrar(servico, email);
    const existe = () => noBanco((b) => b.query("SELECT 1 FROM user WHERE email = ?").get(email) !== null);

    // Login recente, e-mail errado: o e-mail continua exigido.
    const errado = await postar(servico, "/conta/apagar", cookie, { email: "outra@exemplo.test" });
    expect(errado.status).toBe(400);

    // A mesma sessão, como fica dezesseis minutos depois do login. A data é regravada no
    // formato em que a biblioteca a deixou.
    noBanco((b) => {
      const sessoes = b.query<{ id: string; createdAt: string }, [string]>("SELECT s.id, s.createdAt FROM session s JOIN user u ON u.id = s.userId WHERE u.email = ?").all(email);
      expect(sessoes).toHaveLength(1);
      expect(typeof sessoes[0]!.createdAt).toBe("string");
      b.run("UPDATE session SET createdAt = ? WHERE id = ?", [new Date(Date.parse(sessoes[0]!.createdAt) - 16 * 60 * 1000).toISOString(), sessoes[0]!.id]);
    });
    const antigo = await postar(servico, "/conta/apagar", cookie, { email });
    expect(antigo.status).toBe(403);
    expect(await antigo.json()).toEqual({ erro: "login antigo" });
    expect(existe()).toBe(true);
    // A sessão antiga continua servindo para o resto.
    expect((await fetch(`${servico.url}/conta`, { headers: { cookie }, redirect: "manual" })).status).toBe(200);

    // Entrou de novo: sessão nova, e agora apaga.
    const novo = await entrar(servico, email);
    const apagou = await postar(servico, "/conta/apagar", novo, { email });
    expect(apagou.status).toBe(200);
    expect(existe()).toBe(false);
  }, PRAZO);

  test("os rastros pelas rotas de verdade: forma de entrada, hora da primeira consulta, desconexão, conta apagada e a retirada dela", async () => {
    const email = "davi@exemplo.test";
    const cookie = await entrar(servico, email);
    const id = noBanco((b) => b.query<{ id: string }, [string]>("SELECT id FROM user WHERE email = ?").get(email)!.id);
    // A conta nasceu pelo código por e-mail, e a biblioteca rodou o gancho da criação.
    expect(noBanco((b) => b.query("SELECT forma FROM entrada_original WHERE user_id = ?").get(id))).toEqual({ forma: "codigo_por_email" });

    // O conector entrega o primeiro lote com uso da conta.
    const hoje = new Date().toISOString().slice(0, 10);
    const lote = await fetch(`${servico.url}/interno/uso`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lote: "lote-rastros-0001", linhas: [{ conta: id, dia: hoje, ferramenta: "buscar_sumula", programa: "Claude", chamadas: 2 }] }),
    });
    expect(await lote.json()).toMatchObject({ ok: true, linhas: 1 });
    const instante = noBanco((b) => b.query<{ primeiro: number; ultimo: number }, [string]>("SELECT primeiro, ultimo FROM uso_instante WHERE user_id = ?").get(id)!);
    expect(instante.primeiro).toBe(instante.ultimo);
    expect(Math.abs(instante.primeiro - Date.now())).toBeLessThan(PRAZO);

    // Um assistente conectado, que a pessoa desconecta na tela da conta.
    const registro = await fetch(`${servico.url}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Assistente de Teste", redirect_uris: ["http://localhost:9999/volta"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    const cliente = ((await registro.json()) as { client_id: string }).client_id;
    const agora = new Date().toISOString();
    noBanco((b) => b.run("INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt) VALUES ('c-rastros', ?, ?, '[\"openid\"]', ?, ?)", [cliente, id, agora, agora]));
    expect((await postar(servico, "/conta/desconectar", cookie, { cliente })).status).toBe(200);
    expect((await postar(servico, "/conta/desconectar", cookie, { cliente })).status).toBe(404);
    // O contador guarda a categoria, não o nome que o assistente declarou.
    expect(noBanco((b) => b.query("SELECT programa, quantas FROM desconexoes_por_dia").all())).toEqual([{ programa: "outros", quantas: 1 }]);

    // Ela pede o boletim, a lista é tirada, e depois ela apaga a conta.
    expect((await postar(servico, "/aceites", cookie, { versao: VERSAO_DO_TEXTO, boletim: true })).status).toBe(200);
    const lista = join(pasta, "boletim.csv");
    principal(["boletim", "--banco", arquivo, "--saida", lista], { aviso: () => {} });
    const apagadasAntes = noBanco((b) => (b.query("SELECT COALESCE(SUM(quantas), 0) AS n FROM apagadas_por_dia").get() as { n: number }).n);
    expect((await postar(servico, "/conta/apagar", cookie, { email })).status).toBe(200);
    noBanco((b) => {
      expect((b.query("SELECT COALESCE(SUM(quantas), 0) AS n FROM apagadas_por_dia").get() as { n: number }).n).toBe(apagadasAntes + 1);
      for (const tabela of ["entrada_original", "uso_instante", "uso", "aceite"]) {
        expect(b.query(`SELECT 1 FROM ${tabela} WHERE user_id = ?`).get(id)).toBeNull();
      }
      expect(b.query("SELECT lista FROM retirada_pendente").all()).toEqual([{ lista: "boletim" }]);
    });

    // Quem recebeu a lista a devolve: a Davi sai com o motivo certo, e o relatório conta a saída.
    principal(["boletim", "--banco", arquivo, "--saida", join(pasta, "boletim-2.csv"), "--anterior", lista], { aviso: () => {} });
    const retirados = lerCsv(await Bun.file(join(pasta, "boletim-2.retirados.csv")).text());
    expect(retirados.slice(1).map((l) => [l[0], l[1]])).toEqual([[email, MOTIVO_APAGOU]]);
    const relatorio = noBanco((b) => montarRelatorio(b));
    expect(relatorio.saidas).toMatchObject({ contas_apagadas_total: apagadasAntes + 1, assistentes_desconectados_total: 1 });
    expect(relatorio.saidas.desconectados_por_programa).toEqual([{ programa: "outros", desconexoes: 1, na_janela: 1 }]);
    expect(JSON.stringify(relatorio)).not.toContain(email);
    // O registro do assistente deste teste sai, para não entrar na conta dos testes seguintes.
    noBanco((b) => {
      b.run("DELETE FROM oauthClientResource WHERE clientId = ?", [cliente]);
      b.run("DELETE FROM oauthClient WHERE clientId = ?", [cliente]);
      b.run("DELETE FROM programa_usado WHERE clientId = ?", [cliente]);
    });
  }, PRAZO);

  test("na subida seguinte, o registro velho que nunca foi usado sai; o novo, o que está em uso e o que foi desconectado ficam", async () => {
    const registrar = async (nome: string) => {
      const resposta = await fetch(`${servico.url}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: nome, redirect_uris: ["http://localhost:9999/volta"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
      });
      expect(resposta.status).toBeLessThan(300);
      return ((await resposta.json()) as { client_id: string }).client_id;
    };
    const [velho, emUso, novo, desconectado] = [await registrar("Velho"), await registrar("Em uso"), await registrar("Novo"), await registrar("Desconectado")];
    const cookie = await entrar(servico, "caio@exemplo.test");

    // Uma conexão de verdade com o quarto registro: pedido de autorização, aceite na tela.
    const desafio = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("v".repeat(64)))).toString("base64url");
    const pedido = new URLSearchParams({ response_type: "code", client_id: desconectado, redirect_uri: "http://localhost:9999/volta", scope: "openid offline_access", state: "estado-de-teste", code_challenge: desafio, code_challenge_method: "S256", resource: "http://127.0.0.1:8099/mcp" });
    const autorizar = await fetch(`${servico.url}/api/auth/oauth2/authorize?${pedido}`, { headers: { cookie }, redirect: "manual" });
    const tela = new URL(autorizar.headers.get("location") ?? "", servico.url);
    expect(tela.pathname).toBe("/autorizar");
    const aceite = await postar(servico, "/api/auth/oauth2/consent", cookie, { accept: true, oauth_query: tela.search.slice(1) });
    expect(aceite.status).toBe(200);
    // Dada a autorização, o registro entra no rastro dos já usados, sem a pessoa.
    expect(noBanco((b) => b.query("SELECT clientId FROM programa_usado").all())).toEqual([{ clientId: desconectado }]);
    // E a pessoa desconecta na página da conta: não sobra autorização nem token.
    expect((await postar(servico, "/conta/desconectar", cookie, { cliente: desconectado })).status).toBe(200);
    expect(noBanco((b) => (b.query("SELECT COUNT(*) AS n FROM oauthConsent").get() as { n: number }).n)).toBe(0);
    await servico.parar();
    noBanco((b) => {
      // Quarenta dias depois, no formato de data que o registro de verdade deixou.
      const criado = b.query<{ createdAt: string }, [string]>("SELECT createdAt FROM oauthClient WHERE clientId = ?").get(velho)!.createdAt;
      expect(typeof criado).toBe("string");
      const antes = new Date(Date.parse(criado) - 40 * 86_400_000).toISOString();
      b.run("UPDATE oauthClient SET createdAt = ? WHERE clientId IN (?, ?, ?)", [antes, velho, emUso, desconectado]);
      const caio = b.query<{ id: string }, []>("SELECT id FROM user WHERE email = 'caio@exemplo.test'").get()!.id;
      b.run("INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt) VALUES ('c1', ?, ?, '[\"openid\"]', ?, ?)", [emUso, caio, antes, antes]);
      // E a sessão do Caio venceu há dois dias.
      b.run("UPDATE session SET expiresAt = ? WHERE userId = ?", [new Date(Date.now() - 2 * 86_400_000).toISOString(), caio]);
    });
    servico = await subir();
    const limite = Date.now() + 10_000;
    while (eventos(servico, "limpeza").length === 0 && Date.now() < limite) await Bun.sleep(20);
    expect(eventos(servico, "limpeza")[0]).toMatchObject({ registros: 1, sessoes: 1 });
    const ficaram = noBanco((b) => b.query<{ clientId: string }, []>("SELECT clientId FROM oauthClient").all().map((l) => l.clientId));
    // O desconectado fica: o assistente guarda esse registro e o reusa ao reconectar.
    expect(ficaram.sort()).toEqual([emUso, novo, desconectado].sort());
    // A primeira limpeza semeou o rastro com quem tem autorização.
    expect(noBanco((b) => b.query<{ clientId: string }, []>("SELECT clientId FROM programa_usado").all().map((l) => l.clientId)).sort()).toEqual([emUso, desconectado].sort());
  }, 2 * PRAZO);

  test("/saude sem as chaves de assinatura: 503 com o motivo, sem detalhe de dentro", async () => {
    noBanco((b) => b.run("DELETE FROM jwks"));
    const resposta = await fetch(`${servico.url}/saude`);
    expect(resposta.status).toBe(503);
    expect(await resposta.json()).toEqual({ status: "falha", motivo: "chaves" });
  }, PRAZO);
});
