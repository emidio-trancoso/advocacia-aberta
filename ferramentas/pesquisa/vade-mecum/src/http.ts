/**
 * Entrypoint HTTP do servidor MCP do Vade Mecum (uso hospedado).
 *
 * Transporte Streamable HTTP com SESSÃO (stateful), o padrão consumido por Claude
 * (connector remoto) e Codex/OpenAI: o cliente faz `initialize`, recebe um `mcp-session-id`
 * e o reutiliza nas chamadas seguintes. As sessões vivem em memória (single-instance).
 * Consulta que chega sem sessão viva (o serviço reiniciou, a sessão venceu ou o cliente
 * não guarda sessão) é atendida assim mesmo; ver `atenderSemSessao`.
 *
 * O conteúdo é público e as ferramentas são só de leitura. Com login ligado
 * (autorizacao.ts), a consulta pede um token do serviço de conta. Há limite de taxa por
 * ator (a conta, quando há login) e por origem de rede (limite.ts). HTTPS e o
 * /.well-known/openai-apps-challenge ficam a cargo do reverse proxy (Caddy); ver
 * implantacao/, na raiz do repositório.
 *
 * Variáveis de ambiente:
 *   PORT             porta HTTP (default 8080)
 *   MCP_PATH         caminho do endpoint MCP (default "/mcp")
 *   RATE_LIMIT_RPM     requisições por minuto por ator: a conta de quem entrou; sem login,
 *                      a pessoa, quando o cliente a identifica, ou o IP (default 60)
 *   RATE_LIMIT_IP_RPM  teto por minuto de um mesmo IP somando todos os identificadores
 *                      que chegam por ele (default 4 × RATE_LIMIT_RPM)
 *   RATE_LIMIT_CONTAS_RPM  teto por minuto somando as requisições de todas as contas
 *                      (default 6000)
 *   SESSION_TTL_MIN  minutos sem requisição até a sessão ser encerrada (default 30)
 *   CORPO_MAX_BYTES  tamanho máximo, em bytes, do corpo de uma requisição; acima disso a
 *                    resposta é 413 (default 262144, 256 KiB)
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { FERRAMENTAS_MEDIDAS, buildServer } from "./server.js";
import { aquecerBuscaDeLegislacao } from "./search/legislacao.js";
import { identificarAtor } from "./identidade.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  caminhosDoDocumento,
  criarAvisoDeEmissorFora,
  criarConferencia,
  decidir,
  documentoDoRecurso,
  lerConfigDeLogin,
  resumoParaEnsaio,
} from "./autorizacao.js";
import { doCadastroAntigo, recadoDeReconexao } from "./cadastro-antigo.js";
import { JANELA_MS, LimiteDeTaxa, TetoGlobal } from "./limite.js";
import { admitir } from "./portaria.js";
import { contador, instalarDescarga } from "./telemetria.js";
import { ligarRemessa, remessa } from "./remessa-de-uso.js";

const remessaDeUso = remessa;
instalarDescarga(remessaDeUso ? () => remessaDeUso.esvaziar() : undefined);
ligarRemessa();

const PORT = Number(process.env.PORT ?? 8080);
const MCP_PATH = process.env.MCP_PATH ?? "/mcp";
const RATE_LIMIT_RPM = cotaDoAmbiente("RATE_LIMIT_RPM", 60);
const RATE_LIMIT_IP_RPM = cotaDoAmbiente("RATE_LIMIT_IP_RPM", RATE_LIMIT_RPM * 4);
// Teto das contas somadas. A conta não tem teto por IP, e sem este muitas contas, cada uma
// dentro da cota, pediriam juntas mais do que a máquina atende. 6000 por minuto são 100
// requisições por segundo: o mesmo que 50 contas gastando ao mesmo tempo a cota inteira de
// 120, quando o tráfego de dezembro de 2026 tinha algumas centenas de atores por minuto,
// cada um muito abaixo da cota. É folga para o uso real e freio para o que não é uso; não
// é a capacidade medida da máquina.
const RATE_LIMIT_CONTAS_RPM = cotaDoAmbiente("RATE_LIMIT_CONTAS_RPM", 6000);
const CORPO_MAX_BYTES = cotaDoAmbiente("CORPO_MAX_BYTES", 256 * 1024);
const SESSAO_OCIOSA_MIN = Number(process.env.SESSION_TTL_MIN ?? 30);
const SESSAO_OCIOSA_MS = SESSAO_OCIOSA_MIN * 60_000;

// Login por ferramenta (autorizacao.ts). Sem AUTH_EMISSOR, `LOGIN` é null e nada muda.
const LOGIN = lerConfigDeLogin();
const conferirToken = LOGIN ? criarConferencia(LOGIN) : null;
const CAMINHOS_DO_DOCUMENTO = LOGIN ? new Set(caminhosDoDocumento(LOGIN)) : null;
const avisarEmissorFora = criarAvisoDeEmissorFora();
/** Segundos que o 503 do emissor fora do ar pede ao programa antes de tentar de novo. */
const ESPERA_DO_EMISSOR_S = 15;

// Sessões vivas: mcp-session-id → transporte.
const transportes = new Map<string, StreamableHTTPServerTransport>();

// Instante da última requisição de cada sessão.
//
// Sem isto a sessão só saía do mapa quando o cliente encerrava (DELETE) ou o stream
// fechava — e na prática os clientes simplesmente somem: em um dia inteiro de tráfego
// real não houve um único DELETE. Cada sessão abandonada custa ~128 KB que nunca
// voltavam, o que numa VM de 1 GB, com a base jurídica já ocupando ~550 MB, encurta o
// tempo até a máquina entrar em swap.
const ultimaAtividade = new Map<string, number>();

// ── Limite de taxa (duas janelas deslizantes em memória; ver limite.ts) ──────

const limite = new LimiteDeTaxa(RATE_LIMIT_RPM, RATE_LIMIT_IP_RPM);
const tetoDasContas = new TetoGlobal(RATE_LIMIT_CONTAS_RPM);

/**
 * Cota lida do ambiente: inteiro a partir de 1. Valor vazio, zero, negativo ou que não é
 * número cai no padrão e avisa no registro, para um erro de digitação na unidade do
 * serviço não desligar o limite nem impedir o serviço de subir.
 */
function cotaDoAmbiente(nome: string, padrao: number): number {
  const bruto = process.env[nome];
  if (bruto === undefined || bruto.trim() === "") return padrao;
  const valor = Number(bruto);
  if (Number.isInteger(valor) && valor >= 1) return valor;
  console.error(`[vade-mecum-http] ${nome} precisa ser inteiro a partir de 1; valendo o padrão, ${padrao}`);
  return padrao;
}

function clientIp(req: IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.length > 0) return xff.split(",")[0]!.trim();
  return req.socket.remoteAddress ?? "desconhecido";
}

// ── Encerramento de sessões ociosas ──────────────────────────────────────────

/** Fecha e esquece as sessões sem requisição há mais de SESSAO_OCIOSA_MS. */
function encerrarSessoesOciosas(agora: number): number {
  let encerradas = 0;
  for (const [sid, visto] of ultimaAtividade) {
    if (agora - visto < SESSAO_OCIOSA_MS) continue;
    const transporte = transportes.get(sid);
    ultimaAtividade.delete(sid);
    transportes.delete(sid);
    encerradas++;
    // O close() dispara onclose, que já remove do mapa — apagar antes evita
    // depender dessa ordem, e o erro é engolido porque a sessão vai embora de todo jeito.
    void Promise.resolve(transporte?.close()).catch(() => {});
  }
  return encerradas;
}

// Limpeza periódica: chaves paradas do limite de taxa e sessões abandonadas.
const limpeza = setInterval(() => {
  const agora = Date.now();
  limite.limpar();

  const encerradas = encerrarSessoesOciosas(agora);
  if (encerradas > 0) {
    console.log(
      JSON.stringify({
        evento: "sessoes_encerradas",
        ts: new Date().toISOString(),
        quantidade: encerradas,
        vivas: transportes.size,
      }),
    );
  }
}, JANELA_MS);
limpeza.unref?.();

// ── Utilidades HTTP ──────────────────────────────────────────────────────────

/** O corpo passou de CORPO_MAX_BYTES: quem chamou `lerCorpo` responde 413 e fecha a conexão. */
class CorpoGrandeDemais extends Error {}

/**
 * Junta o corpo da requisição, até `teto` bytes.
 *
 * O corpo é lido antes de conferir o login, porque é ele que diz se a chamada pede login.
 * Sem teto, qualquer um, sem conta, fazia o processo guardar na memória o que quisesse
 * mandar, numa máquina que também roda o serviço de login. O maior pedido legítimo é
 * pequeno: uma chamada de ferramenta leva uma consulta curta e poucos parâmetros, e mesmo
 * um lote JSON-RPC com dezenas delas fica em poucos KiB. 256 KiB dá folga de sobra e
 * ainda é nada perto da memória da máquina.
 *
 * O `Content-Length` acima do teto recusa sem ler nada. Ele pode faltar (corpo em pedaços)
 * ou mentir para menos, e por isso a soma dos pedaços também é conferida: ao passar do
 * teto, a leitura para e o que já chegou é largado.
 */
function lerCorpo(req: IncomingMessage, teto: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > teto) return reject(new CorpoGrandeDemais());
    const partes: Buffer[] = [];
    let total = 0;
    const aoChegar = (c: Buffer): void => {
      total += c.length;
      if (total <= teto) {
        partes.push(c);
        return;
      }
      req.off("data", aoChegar);
      req.pause();
      partes.length = 0;
      reject(new CorpoGrandeDemais());
    };
    req.on("data", aoChegar);
    req.on("end", () => {
      const bruto = Buffer.concat(partes).toString("utf8");
      if (!bruto) return resolve(undefined);
      try {
        resolve(JSON.parse(bruto));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function responderJson(res: ServerResponse, status: number, corpo: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(corpo));
}

function erroRpc(mensagem: string, code = -32000): unknown {
  return { jsonrpc: "2.0", error: { code, message: mensagem }, id: null };
}

/**
 * 413 para o corpo acima do teto, e a conexão fechada em seguida.
 *
 * O resto do corpo não é lido: manter a conexão aberta seria continuar recebendo o que já
 * foi recusado. A conexão só é derrubada depois de a resposta sair, para o cliente ler o
 * 413 em vez de só ver a conexão cair.
 */
function recusarCorpoGrande(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(413, { "content-type": "application/json", connection: "close" });
  res.end(
    JSON.stringify(erroRpc(`Requisição grande demais: o corpo passa de ${CORPO_MAX_BYTES} bytes.`)),
    () => req.destroy(),
  );
}

/**
 * Resposta a quem chega sem sessão viva.
 *
 * Com `mcp-session-id` que não conhecemos (venceu por ociosidade ou o processo reiniciou),
 * a spec do Streamable HTTP exige 404: é o sinal para o cliente refazer o `initialize`.
 * Com 400 ele não refaz, e o connector fica preso ao id morto. O código -32001 é o mesmo
 * que o SDK usa para sessão não encontrada. Sem o cabeçalho, o erro é do pedido: 400.
 *
 * Método que o transporte não atende (PUT, PATCH…) é 405 com ou sem sessão: o 404 fica
 * reservado ao caso em que refazer o `initialize` resolve.
 */
const METODOS_MCP = new Set(["POST", "GET", "DELETE"]);

/**
 * Atende um POST que chega sem sessão viva, num transporte de uso único.
 *
 * As sessões moram na memória e somem a cada reinício, e o serviço reinicia sempre que a
 * base muda. O 404 que a spec prevê para sessão vencida só resolve se o cliente refizer o
 * `initialize` E repetir a chamada. Em 31/12/2026 o conector do Gemini não fazia a segunda
 * parte: recebia o 404, abria sessão nova e largava a consulta, e a conversa ficava parada
 * em "Conectando" até o usuário desistir — a cada reinício, para todo mundo que já tinha
 * o conector instalado.
 *
 * Nada do que o servidor responde depende da sessão: as ferramentas são só de leitura e o
 * ator é identificado a cada requisição. Por isso a consulta é atendida, e o limite de
 * taxa, aplicado antes, vale igual. GET e DELETE continuam respondendo 404 ou 400: não há
 * fluxo nem sessão para entregar.
 */
async function atenderSemSessao(
  req: IncomingMessage,
  res: ServerResponse,
  corpo: unknown,
  ator: ReturnType<typeof identificarAtor>,
  recado?: string,
): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = buildServer({
    ator: ator.chave,
    cliente: ator.cliente,
    identificaPessoa: ator.identificaPessoa,
  }, { login: LOGIN, recado });
  res.on("close", () => {
    void Promise.resolve(transport.close()).catch(() => {});
    void Promise.resolve(server.close()).catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, corpo);
}

function responderSemSessao(res: ServerResponse, metodo: string | undefined, sessionId: string | undefined): void {
  if (!metodo || !METODOS_MCP.has(metodo)) {
    res.writeHead(405, { "content-type": "application/json", allow: "POST, GET, DELETE" });
    res.end(JSON.stringify(erroRpc("Método não permitido.")));
    return;
  }
  if (sessionId) {
    return responderJson(res, 404, erroRpc("Session not found: sessão expirada. Envie 'initialize' novamente.", -32001));
  }
  return responderJson(res, 400, erroRpc("Sem sessão MCP válida. Envie 'initialize' primeiro."));
}

// ── Servidor HTTP ────────────────────────────────────────────────────────────

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  // Healthcheck (systemd/monitoramento e raiz).
  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    return responderJson(res, 200, { status: "ok", service: "vade-mecum-mcp" });
  }

  // Documento de recurso protegido: é por ele que o cliente descobre onde entrar.
  if (LOGIN && req.method === "GET" && CAMINHOS_DO_DOCUMENTO!.has(url.pathname)) {
    res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "max-age=300" });
    res.end(JSON.stringify(documentoDoRecurso(LOGIN)));
    return;
  }

  if (url.pathname !== MCP_PATH) {
    return responderJson(res, 404, { error: "not found" });
  }

  const ip = clientIp(req);
  // O ator da rede: o IP, ou o identificador que o programa manda. É o que vai à contagem
  // de uso de quem não entrou, e ao limite enquanto não se sabe quem é a conta.
  const ator = identificarAtor(req, ip);

  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  try {
    // Quem é e se passa no limite: o token é conferido antes, para a conta ser a chave do
    // limite (portaria.ts).
    const entrada = await admitir(
      { limite, conferirToken, tetoDasContas, apagada: remessaDeUso ? (sub) => remessaDeUso.apagada(sub) : undefined },
      req,
      ip,
      ator,
    );
    if (!entrada.passa) {
      const { motivo } = entrada.veredito;
      if (motivo === "global") {
        // O teto é de todas as contas: a recusa não é de ninguém, e vai uma linha por janela.
        if (entrada.avisar) {
          console.log(JSON.stringify({ evento: "teto_das_contas", ts: new Date().toISOString(), teto: RATE_LIMIT_CONTAS_RPM }));
        }
        res.writeHead(429, { "content-type": "application/json", "retry-after": String(entrada.esperaS ?? 60) });
        res.end(JSON.stringify(erroRpc("Limite de requisições excedido. Tente novamente em instantes.")));
        return;
      }
      // Barrado pelo teto do IP, ou pelo teto de chaves: quem conta é a origem de rede, não
      // a pessoa que o cabeçalho diz ser.
      const daOrigem = motivo !== "ator";
      contador.registrarBloqueio({
        ator: daOrigem ? `ip:${ip}` : entrada.ator.chave,
        cliente: entrada.ator.cliente,
        identificaPessoa: daOrigem ? false : entrada.ator.identificaPessoa,
      });
      return responderJson(res, 429, erroRpc("Limite de requisições excedido. Tente novamente em instantes."));
    }
    const { conferencia } = entrada;

    let corpo: unknown;
    if (req.method === "POST") {
      try {
        corpo = await lerCorpo(req, CORPO_MAX_BYTES);
      } catch (e) {
        if (e instanceof CorpoGrandeDemais) return recusarCorpoGrande(req, res);
        throw e;
      }
    }

    // Login: com o token já conferido e o corpo lido, recusa com 401 a chamada que pede
    // login e não trouxe. Tem de ser aqui, no HTTP: o que a ferramenta devolve sai
    // dentro de um 200, e o 200 não faz o cliente abrir a tela de entrar.
    if (LOGIN && conferencia) {
      const decisao = decidir(LOGIN, conferencia, corpo, ator.cliente);
      const daRecado = decisao.acao === "recusar" && conferencia.estado === "ausente" ? doCadastroAntigo(req, corpo) : null;
      if (LOGIN.ensaio) {
        console.log(
          JSON.stringify({
            evento: "ensaio_login",
            ts: new Date().toISOString(),
            cliente: ator.cliente,
            http: req.method,
            ...resumoParaEnsaio(corpo, FERRAMENTAS_MEDIDAS),
            google: req.headers["user-agent"] === "Google",
            emConversa: !!req.headers["x-openai-subject"],
            token: conferencia.estado,
            formato: conferencia.estado === "valido" ? conferencia.formato : undefined,
            motivo: decisao.acao !== "seguir" ? decisao.motivo : undefined,
            resposta: daRecado ? "recado" : decisao.acao === "recusar" ? 401 : decisao.acao === "aguardar" ? 503 : "segue",
          }),
        );
      }
      // Cadastro anterior ao login: em vez do 401, que ele não sabe tratar, cada ferramenta
      // responde como trocar o cadastro. Não abre sessão nem alcança as que existem.
      if (daRecado) {
        if (req.method !== "POST") {
          res.writeHead(405, { "content-type": "application/json", allow: "POST" });
          res.end(JSON.stringify(erroRpc("Método não permitido.")));
          return;
        }
        await atenderSemSessao(req, res, corpo, ator, recadoDeReconexao(daRecado, LOGIN.recurso));
        return;
      }
      if (decisao.acao === "recusar") {
        res.writeHead(401, { "content-type": "application/json", "www-authenticate": decisao.desafio });
        res.end(JSON.stringify(erroRpc("Entre na sua conta para continuar.")));
        return;
      }
      // O emissor não respondeu, e o token ficou sem conferência. Não é 401, que faria o
      // programa largar o login e mandar a pessoa autorizar de novo: é "tente daqui a pouco",
      // sem WWW-Authenticate.
      if (conferencia.estado === "indisponivel") avisarEmissorFora(conferencia.via, conferencia.motivo);
      if (decisao.acao === "aguardar") {
        res.writeHead(503, { "content-type": "application/json", "retry-after": String(ESPERA_DO_EMISSOR_S) });
        res.end(JSON.stringify(erroRpc("O serviço de conta não respondeu. Tente de novo em instantes.")));
        return;
      }
      if (decisao.pessoa && decisao.token) {
        const info: AuthInfo = {
          token: decisao.token,
          clientId: decisao.pessoa.cliente ?? "",
          scopes: [...decisao.pessoa.escopos],
          expiresAt: decisao.pessoa.expiraEm,
          extra: { pessoa: decisao.pessoa },
        };
        (req as IncomingMessage & { auth?: AuthInfo }).auth = info;
      }
    }

    // Sessão existente: GET (stream SSE), POST (requisições) ou DELETE (encerrar).
    if (sessionId && transportes.has(sessionId)) {
      ultimaAtividade.set(sessionId, Date.now());
      await transportes.get(sessionId)!.handleRequest(req, res, corpo);
      return;
    }

    // Nova sessão: apenas via POST com `initialize`.
    if (req.method === "POST") {
      if (isInitializeRequest(corpo)) {
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            transportes.set(sid, transport);
            ultimaAtividade.set(sid, Date.now());
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) {
            transportes.delete(transport.sessionId);
            ultimaAtividade.delete(transport.sessionId);
          }
        };
        const server = buildServer({
          ator: ator.chave,
          cliente: ator.cliente,
          identificaPessoa: ator.identificaPessoa,
        }, { login: LOGIN });
        await server.connect(transport);
        await transport.handleRequest(req, res, corpo);
        return;
      }

      // POST que não é `initialize` e não tem sessão viva: atende assim mesmo.
      await atenderSemSessao(req, res, corpo, ator);
      return;
    }

    return responderSemSessao(res, req.method, sessionId);
  } catch {
    if (!res.headersSent) {
      responderJson(res, 500, erroRpc("Erro interno do servidor.", -32603));
    }
  }
});

// Antes de abrir a porta: montar o índice de "todos" ocupa o processo por
// alguns segundos, e /health só deve responder quando a busca já responde.
// Se a montagem falhar, o processo cai aqui, sem abrir a porta: servidor que
// atende /health e não busca é pior que servidor fora do ar, que o serviço
// reinicia e a conferência da implantação acusa.
if (!process.env.VADE_MECUM_SEM_AQUECIMENTO) {
  const inicio = Date.now();
  aquecerBuscaDeLegislacao();
  console.log(`Índice da busca de legislação pronto em ${Date.now() - inicio} ms`);
}

httpServer.listen(PORT, () => {
  console.log(
    `Vade Mecum MCP (HTTP) ouvindo em :${PORT}${MCP_PATH} — limite ${RATE_LIMIT_RPM} req/min por ator, ${RATE_LIMIT_IP_RPM} por IP`,
  );
});
