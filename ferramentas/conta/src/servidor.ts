/**
 * Conta da Advocacia Aberta — servidor de login do conector.
 *
 * Um processo pequeno, separado do conector: guarda as contas e emite os tokens. O
 * conector só confere os tokens, pelas chaves públicas daqui.
 *
 *   /api/auth/*   Better Auth: login, OAuth 2.1 (authorize, token, register), chaves
 *   /entrar       tela de login
 *   /autorizar    tela dos dois aceites, mostrada ao conectar um programa
 *   /conta        a conta: ver e mudar os aceites, sair
 *   /aceites      grava (POST) e devolve (GET) os aceites da pessoa que está na sessão
 *   /conta/desconectar  desfaz a conexão da pessoa com um assistente
 *   /saude        para o monitoramento: confere o banco e as chaves de assinatura
 *
 * Na subida e uma vez por dia roda a limpeza do que ninguém mais usa (ver limpeza.ts).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { getMigrations } from "better-auth/db/migration";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { criarAuth } from "./auth";
import { estadoDosAceites, lerPedidoDeAceites, prepararAceites, registrarAceites } from "./aceites";
import { timingSafeEqual } from "node:crypto";
import { apagadasRecentes, apagarConta, loginRecente, prepararApagadas } from "./apagar";
import { prepararUso, somarUso, resumoDoUso } from "./uso";
import { conexoesDaPessoa, desconectar, prepararConexoes } from "./conexoes";
import { prepararEntrada } from "./entrada";
import { prepararRetirada } from "./retirada";
import { Vez } from "./vez";
import { agendarLimpeza, marcarProgramasUsados } from "./limpeza";
import { abrirBanco } from "./banco";
import { respostaDeSaude } from "./saude";
import { corpoGrande, lerInteiro, lerJson, TETO_DA_PAGINA, TETO_DO_OAUTH, TETO_DO_USO } from "./corpo";
import { atenderPedidoDeCodigo, CAMINHO_DO_CODIGO } from "./pedido-de-codigo";
import { lerConfig } from "./config";
import { paginaAutorizar, paginaConectado, paginaConta, paginaContaApagada, paginaEntrar, paginaNaoEntrou } from "./paginas";

const config = lerConfig();
const banco = abrirBanco(config.banco);

const auth = criarAuth(config, banco);

const vez = new Vez();
/** Há emissão de token em curso que não terminou no prazo: nada foi desfeito, a pessoa tenta de novo. */
const ocupadoAgora = (): Response =>
  Response.json({ erro: "ocupado, tente de novo" }, { status: 503, headers: { "retry-after": "5", "cache-control": "no-store" } });

// As tabelas do login são criadas e atualizadas na subida, antes de abrir a porta.
const { runMigrations } = await getMigrations(auth.options);
await runMigrations();
prepararAceites(banco);
prepararUso(banco);
prepararApagadas(banco);
// Os rastros que o relatório das contas e as listas leem: contadores de saída, forma de
// entrada e o que a retirada de quem apagou a conta precisa. Banco que já existia ganha
// as tabelas aqui, sem mudança no que já estava guardado.
prepararConexoes(banco);
prepararEntrada(banco);
prepararRetirada(banco);

// As chaves que assinam os tokens são criadas no primeiro uso. Pedir as públicas aqui as
// cria já na subida: /saude pode então cobrar que elas existam, mesmo num serviço novo.
await auth.api.getJwks().catch(() => console.error(JSON.stringify({ evento: "chaves_de_assinatura_ausentes" })));

// O código das telas é empacotado uma vez, na subida.
const pacote = await Bun.build({ entrypoints: [new URL("./cliente.ts", import.meta.url).pathname], target: "browser", minify: true });
if (!pacote.success) throw new Error(`Não foi possível empacotar as telas: ${pacote.logs.join("\n")}`);
const APP_JS = await pacote.outputs[0]!.text();

// Fonte e imagem das telas: os arquivos da pasta `publico/`, lidos uma vez na partida e
// servidos em /arquivos/<nome>. Só entram os tipos da lista, e só o que está na pasta
// (sem subpasta): o nome pedido é procurado no mapa, nunca montado como caminho de disco.
const TIPOS_DE_ARQUIVO: Record<string, string> = {
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};
const ARQUIVOS = new Map<string, { corpo: Blob; tipo: string }>();
const pastaPublica = new URL("../publico/", import.meta.url).pathname;
if (existsSync(pastaPublica)) {
  for (const nome of readdirSync(pastaPublica)) {
    const tipo = TIPOS_DE_ARQUIVO[extname(nome).toLowerCase()];
    if (!tipo) continue;
    ARQUIVOS.set(nome, { corpo: new Blob([new Uint8Array(readFileSync(join(pastaPublica, nome)))]), tipo });
  }
}

const metadadosOAuth = oauthProviderAuthServerMetadata(auth);
const metadadosOidc = oauthProviderOpenIdConfigMetadata(auth);

// Os programas procuram a descoberta em mais de um lugar: na raiz e no caminho do
// emissor (RFC 8414). Respondemos em todos, para nenhum cair em 404.
const DESCOBERTA_OAUTH = new Set(["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth"]);
const DESCOBERTA_OIDC = new Set(["/.well-known/openid-configuration", "/.well-known/openid-configuration/api/auth"]);

const CABECALHOS_DE_PAGINA = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const pagina = (html: string, status = 200) => new Response(html, { status, headers: CABECALHOS_DE_PAGINA });
const ir = (para: string) => new Response(null, { status: 302, headers: { location: para, "cache-control": "no-store" } });

/** Nome do programa que pediu a conexão, como ele se registrou. */
function nomeDoPrograma(clientId: string | null): string {
  if (!clientId) return "o seu assistente";
  try {
    const linha = banco.query<{ name: string | null }, [string]>("SELECT name FROM oauthClient WHERE clientId = ?").get(clientId);
    return linha?.name?.trim() || "o seu assistente";
  } catch {
    return "o seu assistente";
  }
}

/**
 * Para onde a conexão volta, dito de um jeito que a pessoa confere: o nome do programa é
 * autodeclarado no registro, o endereço de retorno não. Programa instalado volta para o
 * próprio computador.
 */
function destinoDaConexao(retorno: string | null): string {
  if (!retorno || !URL.canParse(retorno)) return "um endereço não informado";
  const endereco = new URL(retorno);
  if (endereco.protocol !== "https:" && endereco.protocol !== "http:") return `o aplicativo ${endereco.protocol.replace(/:$/, "")} neste computador`;
  if (["localhost", "127.0.0.1", "[::1]"].includes(endereco.hostname)) return "um programa neste computador";
  return endereco.hostname;
}

const servidor = Bun.serve({
  port: config.porta,
  hostname: process.env.HOST ?? "127.0.0.1",
  // Segunda barreira, antes de qualquer rota: corpo acima disto nem chega ao código. Vale
  // também para /api/auth/*, que é da biblioteca. É o maior dos tetos, o da rota interna de
  // uso; as rotas das telas conferem o delas, bem menor, em lerJson.
  maxRequestBodySize: TETO_DO_USO,
  async fetch(req) {
    const url = new URL(req.url);
    const caminho = url.pathname;

    if (caminho === "/saude") return respostaDeSaude(banco);
    // Emissão de código e de token espera a vez com o desconectar e o apagar (ver vez.ts).
    if (caminho.startsWith("/api/auth/oauth2/")) {
      const inteiro = await lerInteiro(req, TETO_DO_OAUTH);
      if (!inteiro) return corpoGrande();
      return vez.emitir(async () => {
        const resposta = await auth.handler(inteiro);
        // Autorização dada: o registro do programa entra no rastro dos já usados, que a
        // limpeza respeita (ver limpeza.ts). Falha aqui não muda a resposta: a limpeza
        // anota de novo antes de tirar qualquer coisa.
        if (caminho === "/api/auth/oauth2/consent" && resposta.ok) {
          try {
            marcarProgramasUsados(banco);
          } catch {
            console.error(JSON.stringify({ evento: "rastro_nao_gravado" }));
          }
        }
        return resposta;
      });
    }
    if (caminho === CAMINHO_DO_CODIGO) return atenderPedidoDeCodigo(() => auth.handler(req));
    if (caminho.startsWith("/api/auth/")) return auth.handler(req);
    if (req.method === "GET" && DESCOBERTA_OAUTH.has(caminho)) return metadadosOAuth(req);
    if (req.method === "GET" && DESCOBERTA_OIDC.has(caminho)) return metadadosOidc(req);

    if (req.method === "GET" && caminho === "/app.js") {
      return new Response(APP_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
    }

    const prefixo = ["/publico/", "/arquivos/"].find((p) => caminho.startsWith(p));
    if (req.method === "GET" && (prefixo || caminho === "/favicon.svg")) {
      const arquivo = ARQUIVOS.get(prefixo ? caminho.slice(prefixo.length) : "favicon.svg");
      if (!arquivo) return new Response("Não encontrado", { status: 404 });
      return new Response(arquivo.corpo, {
        headers: { "content-type": arquivo.tipo, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" },
      });
    }

    if (req.method === "GET" && caminho === "/entrar") {
      return pagina(paginaEntrar({ google: config.google !== null, codigo: config.customerio !== null || config.codigoNoRegistro, conectando: url.searchParams.has("sig") }));
    }

    // Desistiu ou falhou no Google: volta para a tela de entrar com o mesmo pedido. O endereço
    // de volta é montado aqui, sempre dentro deste serviço.
    if (req.method === "GET" && caminho === "/nao-entrou") {
      const pedido = new URLSearchParams(url.search);
      for (const sobra of ["error", "error_description", "state"]) if (!pedido.has("sig")) pedido.delete(sobra);
      // Quem veio confirmar o login (ver ENTRAR_DE_NOVO em cliente-passos.ts) volta com o mesmo pedido.
      const consultaDeVolta = pedido.has("sig") ? `?${pedido}` : pedido.get("confirmar") === "1" ? "?confirmar=1" : "";
      return pagina(paginaNaoEntrou({ voltar: `/entrar${consultaDeVolta}`, conectando: pedido.has("sig") }));
    }

    if (req.method === "GET" && caminho === "/conectado") {
      return pagina(paginaConectado({ programa: nomeDoPrograma(url.searchParams.get("client_id")) }));
    }

    if (req.method === "GET" && (caminho === "/autorizar" || caminho === "/conta" || caminho === "/")) {
      const sessao = await auth.api.getSession({ headers: req.headers });
      if (!sessao) return ir(caminho === "/autorizar" ? `/entrar${url.search}` : "/entrar");
      const aceites = estadoDosAceites(banco, sessao.user.id);
      if (caminho === "/autorizar") {
        return pagina(paginaAutorizar({ email: sessao.user.email, programa: nomeDoPrograma(url.searchParams.get("client_id")), destino: destinoDaConexao(url.searchParams.get("redirect_uri")), aceites }));
      }
      if (caminho === "/") return ir("/conta");
      return pagina(paginaConta({ email: sessao.user.email, aceites, uso: resumoDoUso(banco, sessao.user.id), conexoes: conexoesDaPessoa(banco, sessao.user.id) }));
    }

    if (req.method === "POST" && caminho === "/aceites") {
      // Só a própria página grava: pedido vindo de outro site não traz esta origem.
      if (req.headers.get("origin") !== config.url) return Response.json({ erro: "origem recusada" }, { status: 403 });
      const sessao = await auth.api.getSession({ headers: req.headers });
      if (!sessao) return Response.json({ erro: "sem sessão" }, { status: 401 });
      const lido = await lerJson(req, TETO_DA_PAGINA);
      if (lido.grande) return corpoGrande();
      // Vêm só os aceites em que a pessoa mexeu, com a versão do texto que estava na tela.
      // A conta pode ter sido apagada em outra aba enquanto o corpo chegava.
      if (!banco.query("SELECT 1 FROM user WHERE id = ?").get(sessao.user.id)) return Response.json({ erro: "sem sessão" }, { status: 401 });
      const pedido = lerPedidoDeAceites(lido.valor, estadoDosAceites(banco, sessao.user.id));
      if ("erro" in pedido) return Response.json({ erro: pedido.erro }, { status: pedido.status, headers: { "cache-control": "no-store" } });
      registrarAceites(banco, sessao.user.id, pedido.mudancas);
      // Vai de volta o estado dos dois aceites como ficou, para a tela se acertar por ele:
      // outra aba pode ter mudado o que esta ainda mostrava.
      return Response.json({ ok: true, aceites: estadoDosAceites(banco, sessao.user.id) }, { headers: { "cache-control": "no-store" } });
    }

    // O estado dos dois aceites de quem está na sessão. A tela consulta antes de dizer que
    // está salvo quando não tem nada para enviar.
    if (req.method === "GET" && caminho === "/aceites") {
      const sessao = await auth.api.getSession({ headers: req.headers });
      if (!sessao) return Response.json({ erro: "sem sessão" }, { status: 401, headers: { "cache-control": "no-store" } });
      return Response.json({ aceites: estadoDosAceites(banco, sessao.user.id) }, { headers: { "cache-control": "no-store" } });
    }

    if (req.method === "GET" && caminho === "/conta-apagada") return pagina(paginaContaApagada());

    if (req.method === "POST" && caminho === "/conta/apagar") {
      if (req.headers.get("origin") !== config.url) return Response.json({ erro: "origem recusada" }, { status: 403 });
      const sessao = await auth.api.getSession({ headers: req.headers });
      if (!sessao) return Response.json({ erro: "sem sessão" }, { status: 401 });
      // Apagar pede login recente: sessão aberta há mais tempo num computador que ficou
      // ligado não basta. A tela leva a pessoa a entrar de novo.
      if (!loginRecente(sessao.session.createdAt)) return Response.json({ erro: "login antigo" }, { status: 403, headers: { "cache-control": "no-store" } });
      // Apagar pede também o e-mail da conta digitado: a tela só libera o botão quando ele bate,
      // e o servidor confere de novo, para a trava não depender do navegador.
      const lido = await lerJson(req, TETO_DA_PAGINA);
      if (lido.grande) return corpoGrande();
      const corpo = lido.valor as { email?: unknown } | null;
      const digitado = typeof corpo?.email === "string" ? corpo.email.trim().toLowerCase() : "";
      if (digitado === "" || digitado !== sessao.user.email.trim().toLowerCase()) {
        return Response.json({ erro: "e-mail não confere" }, { status: 400 });
      }
      // A saída vem antes: é ela que devolve os cabeçalhos que limpam o cookie do navegador.
      // As duas coisas só começam com a vez na mão: se não der para apagar agora, a pessoa
      // continua com a sessão e tenta de novo.
      let saida: Response | null = null;
      const apagada = await vez.desfazer(async () => {
        saida = await auth.api.signOut({ headers: req.headers, asResponse: true }).catch(() => null);
        return apagarConta(banco, sessao.user.id);
      });
      if (!apagada) return ocupadoAgora();
      if (!apagada.valor.apagou) return Response.json({ erro: "conta não encontrada" }, { status: 404 });
      const cabecalhos = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
      for (const cookie of (saida as Response | null)?.headers.getSetCookie() ?? []) cabecalhos.append("set-cookie", cookie);
      return new Response(JSON.stringify({ ok: true }), { headers: cabecalhos });
    }

    // Desfaz a conexão com um assistente só, com as mesmas guardas de apagar a conta: o pedido
    // vem desta página e de quem está na sessão. O que sai é a autorização e os tokens
    // guardados; o token de acesso já entregue vale até vencer (ver conexoes.ts), e a
    // contagem de uso, que é da conta, fica.
    if (req.method === "POST" && caminho === "/conta/desconectar") {
      if (req.headers.get("origin") !== config.url) return Response.json({ erro: "origem recusada" }, { status: 403 });
      const sessao = await auth.api.getSession({ headers: req.headers });
      if (!sessao) return Response.json({ erro: "sem sessão" }, { status: 401 });
      const lido = await lerJson(req, TETO_DA_PAGINA);
      if (lido.grande) return corpoGrande();
      const cliente = (lido.valor as { cliente?: unknown } | null)?.cliente;
      if (typeof cliente !== "string" || cliente === "" || cliente.length > 200) return Response.json({ erro: "corpo inválido" }, { status: 400 });
      const desfeita = await vez.desfazer(() => desconectar(banco, sessao.user.id, cliente));
      if (!desfeita) return ocupadoAgora();
      if (!desfeita.valor) return Response.json({ erro: "conexão não encontrada" }, { status: 404 });
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }

    // O conector entrega aqui as somas de uso por conta. Só vale de dentro da máquina: o
    // pedido que passa pelo Caddy chega com o nome público e com X-Forwarded-For, e é recusado
    // como se a rota não existisse.
    if (req.method === "POST" && caminho === "/interno/uso") {
      const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
      if (!local || req.headers.has("x-forwarded-for") || req.headers.has("x-forwarded-host")) {
        return new Response("Não encontrado", { status: 404 });
      }
      // Segredo que só o conector e este serviço conhecem (montar.sh o gera): sem ele, outro
      // processo da máquina poderia gravar uso em nome de qualquer conta. Em produção é
      // obrigatório; fora dela, sem segredo configurado, vale só a origem local.
      const segredo = process.env.AA_SEGREDO_INTERNO?.trim() ?? "";
      const recebido = req.headers.get("x-aa-interno") ?? "";
      // O tamanho comparado é o dos bytes: timingSafeEqual lança com tamanhos diferentes.
      const [a, b] = [Buffer.from(recebido), Buffer.from(segredo)];
      const confere = segredo !== "" && a.length === b.length && timingSafeEqual(a, b);
      if (segredo === "" ? process.env.NODE_ENV === "production" : !confere) {
        return new Response("Não encontrado", { status: 404 });
      }
      const lido = await lerJson(req, TETO_DO_USO);
      if (lido.grande) return corpoGrande();
      const corpo = lido.valor as { linhas?: unknown; lote?: unknown } | null;
      if (!corpo || !Array.isArray(corpo.linhas)) return Response.json({ erro: "corpo inválido" }, { status: 400 });
      const { entraram, desconhecidas, recusadas, repetido } = somarUso(banco, corpo.linhas, typeof corpo.lote === "string" ? corpo.lote : undefined);
      if (recusadas > 0) console.log(JSON.stringify({ evento: "uso_recusado", ts: new Date().toISOString(), linhas: recusadas }));
      return Response.json({ ok: true, linhas: entraram, desconhecidas, recusadas, repetido, apagadas: apagadasRecentes(banco) });
    }

    return new Response("Não encontrado", { status: 404 });
  },
});

// Com a porta aberta, a primeira limpeza; as seguintes, uma por dia.
agendarLimpeza(vez, banco);

console.log(`Conta ouvindo em ${servidor.hostname}:${servidor.port} — emissor ${config.url}/api/auth, recursos ${config.recursos.join(", ")}`);
