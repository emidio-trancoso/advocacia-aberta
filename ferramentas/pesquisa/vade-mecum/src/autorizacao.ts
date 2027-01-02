/**
 * Login no conector — por padrão na conexão: sem login não há consulta. Há um segundo modo,
 * por ferramenta, em que o conector continua aberto e só as ferramentas de conta pedem login.
 *
 * Desligado por padrão: sem AUTH_EMISSOR nada aqui entra em cena e o servidor responde
 * exatamente como antes. Ligado, o servidor passa a:
 *
 *   - publicar o documento de recurso protegido (RFC 9728), que diz ao cliente onde fica
 *     o servidor de autorização;
 *   - conferir o token de quem manda um (assinatura pelo JWKS do emissor, emissor,
 *     destinatário e validade);
 *   - responder 401 com WWW-Authenticate quando a chamada pede login e não traz token.
 *
 * O servidor de autorização é outro serviço. Este módulo nunca emite token, nunca vê
 * senha e não guarda nada: só confere o que chega.
 *
 * Variáveis de ambiente:
 *   AUTH_EMISSOR   emissor dos tokens, igual ao `iss` (ex.: https://identity.exemplo/api/auth)
 *   AUTH_RECURSO   endereço público deste MCP, igual ao `aud` (ex.: https://mcp.exemplo/mcp)
 *   AUTH_MODO      "conexao" (padrão): toda requisição ao MCP pede login;
 *                  "ferramenta": login só nas ferramentas de conta, o resto fica aberto
 *   AUTH_SINAL     como avisar que falta login numa ferramenta de conta:
 *                  "auto" (padrão): 401, salvo ChatGPT/Codex, que recebem o aviso no
 *                  resultado da ferramenta; "401" ou "resultado" forçam um dos dois
 *   AUTH_JWKS      endereço das chaves públicas (padrão: AUTH_EMISSOR + "/jwks")
 *   AUTH_USERINFO  onde conferir token que não é JWT (padrão: AUTH_EMISSOR + "/oauth2/userinfo")
 *   AUTH_ENSAIO    "1" registra, por requisição, o método, a ferramenta, o cliente e se
 *                  veio token; o que não é conhecido vira "(outro)". Nunca o token nem a consulta.
 */

import type { IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export type ModoDeLogin = "ferramenta" | "conexao";
export type SinalDeLogin = "auto" | "401" | "resultado";

export interface ConfigDeLogin {
  readonly emissor: string;
  readonly recurso: string;
  readonly modo: ModoDeLogin;
  readonly sinal: SinalDeLogin;
  readonly jwks: string;
  readonly userinfo: string;
  readonly ensaio: boolean;
}

/** Ferramentas que só fazem sentido para uma pessoa identificada. */
export const FERRAMENTAS_DE_CONTA: ReadonlySet<string> = new Set(["minha_conta"]);

/** O que se pede ao servidor de autorização. `offline_access` é o que dá a renovação. */
export const ESCOPOS = ["openid", "profile", "email", "offline_access"] as const;

const ALGORITMOS = ["EdDSA", "ES256", "RS256"];

function semBarraFinal(texto: string): string {
  return texto.replace(/\/+$/, "");
}

/** Lê a configuração do ambiente. `null` quer dizer login desligado. */
export function lerConfigDeLogin(env: Record<string, string | undefined> = process.env): ConfigDeLogin | null {
  const emissor = env.AUTH_EMISSOR?.trim();
  if (!emissor) return null;

  const recurso = env.AUTH_RECURSO?.trim();
  if (!recurso) throw new Error("AUTH_EMISSOR está definido e AUTH_RECURSO não: o login precisa do endereço público deste MCP.");
  for (const [nome, valor] of [["AUTH_EMISSOR", emissor], ["AUTH_RECURSO", recurso]] as const) {
    if (!URL.canParse(valor)) throw new Error(`${nome} não é um endereço válido: ${valor}`);
  }

  const modo = env.AUTH_MODO?.trim() || "conexao";
  if (modo !== "ferramenta" && modo !== "conexao") throw new Error(`AUTH_MODO desconhecido: ${modo}`);
  const sinal = env.AUTH_SINAL?.trim() || "auto";
  if (sinal !== "auto" && sinal !== "401" && sinal !== "resultado") throw new Error(`AUTH_SINAL desconhecido: ${sinal}`);

  return {
    emissor,
    recurso,
    modo,
    sinal,
    jwks: env.AUTH_JWKS?.trim() || `${semBarraFinal(emissor)}/jwks`,
    userinfo: env.AUTH_USERINFO?.trim() || `${semBarraFinal(emissor)}/oauth2/userinfo`,
    ensaio: env.AUTH_ENSAIO === "1",
  };
}

// ── Documento de recurso protegido (RFC 9728) ────────────────────────────────

const RAIZ_DO_DOCUMENTO = "/.well-known/oauth-protected-resource";

/** Os dois caminhos em que o documento responde: o do recurso e a raiz. */
export function caminhosDoDocumento(config: ConfigDeLogin): string[] {
  const caminho = semBarraFinal(new URL(config.recurso).pathname);
  return caminho ? [`${RAIZ_DO_DOCUMENTO}${caminho}`, RAIZ_DO_DOCUMENTO] : [RAIZ_DO_DOCUMENTO];
}

export function enderecoDoDocumento(config: ConfigDeLogin): string {
  return new URL(caminhosDoDocumento(config)[0]!, config.recurso).toString();
}

export function documentoDoRecurso(config: ConfigDeLogin): Record<string, unknown> {
  return {
    resource: config.recurso,
    authorization_servers: [config.emissor],
    bearer_methods_supported: ["header"],
    scopes_supported: [...ESCOPOS],
  };
}

/**
 * Valor do WWW-Authenticate. Sem `erro`, é o convite a entrar; com `erro`, diz que o
 * token que veio não serve. Aspas e barras do texto livre saem, para o cabeçalho não quebrar.
 */
export function desafio(config: ConfigDeLogin, erro?: { codigo: string; descricao: string }): string {
  const partes = [
    ...(erro ? [`error="${erro.codigo}"`, `error_description="${erro.descricao.replace(/["\\\r\n]/g, " ")}"`] : []),
    `resource_metadata="${enderecoDoDocumento(config)}"`,
    `scope="${ESCOPOS.join(" ")}"`,
  ];
  return `Bearer ${partes.join(", ")}`;
}

// ── Conferência do token ─────────────────────────────────────────────────────

export interface Pessoa {
  /** Identificador estável da pessoa no emissor. Com o emissor, é a chave dela. */
  readonly sub: string;
  readonly emissor: string;
  readonly email?: string;
  readonly emailVerificado?: boolean;
  readonly nome?: string;
  readonly cliente?: string;
  readonly escopos: readonly string[];
  /** Segundos desde 1970, como no token. */
  readonly expiraEm?: number;
}

export type Conferencia =
  | { readonly estado: "ausente" }
  | { readonly estado: "invalido"; readonly motivo: string }
  | { readonly estado: "valido"; readonly pessoa: Pessoa; readonly token: string; readonly formato: "jwt" | "opaco" };

function tokenDoCabecalho(req: IncomingMessage): string | undefined {
  const valor = req.headers.authorization;
  if (typeof valor !== "string") return undefined;
  const achado = /^Bearer\s+(\S+)\s*$/i.exec(valor);
  return achado?.[1];
}

const texto = (valor: unknown): string | undefined => (typeof valor === "string" && valor !== "" ? valor : undefined);

/**
 * Devolve a função que confere o token de uma requisição.
 *
 * `chaves` existe para o teste entregar as chaves sem rede; em produção elas vêm do
 * endereço do JWKS, que a biblioteca busca e guarda.
 */
export function criarConferencia(
  config: ConfigDeLogin,
  // As chaves ficam guardadas por um dia: com o prazo padrão (dez minutos), uma parada curta
  // do serviço de conta derrubaria toda consulta, mesmo a de token bom. Chave nova, que a
  // cópia não conhece, continua fazendo a biblioteca buscar de novo na hora.
  chaves: JWTVerifyGetKey = createRemoteJWKSet(new URL(config.jwks), { cacheMaxAge: 24 * 60 * 60 * 1000 }),
  buscar: typeof fetch = fetch,
): (req: IncomingMessage) => Promise<Conferencia> {
  const opacos = criarConferenciaDeOpaco(config, buscar);
  return async (req) => {
    const token = tokenDoCabecalho(req);
    if (!token) {
      // Cabeçalho presente e fora do formato é token que não serve, não ausência de token.
      return req.headers.authorization ? { estado: "invalido", motivo: "cabeçalho Authorization fora do formato Bearer" } : { estado: "ausente" };
    }
    // JWT tem três partes separadas por ponto. O que não tem é token opaco.
    if (token.split(".").length !== 3) return opacos(token);
    try {
      const { payload } = await jwtVerify(token, chaves, {
        issuer: config.emissor,
        // O token vale só para este MCP: token emitido para outro recurso é recusado.
        audience: config.recurso,
        algorithms: ALGORITMOS,
      });
      const sub = texto(payload.sub);
      if (!sub) return { estado: "invalido", motivo: "token sem identificador da pessoa" };
      const escopos = texto(payload.scope)?.split(/\s+/).filter(Boolean) ?? [];
      return {
        estado: "valido",
        formato: "jwt",
        token,
        pessoa: {
          sub,
          emissor: config.emissor,
          email: texto(payload.email),
          emailVerificado: typeof payload.email_verified === "boolean" ? payload.email_verified : undefined,
          nome: texto(payload.name),
          cliente: texto(payload.azp) ?? texto(payload.client_id),
          escopos,
          expiraEm: typeof payload.exp === "number" ? payload.exp : undefined,
        },
      };
    } catch (erro) {
      // O código da biblioteca (ERR_JWT_EXPIRED, ERR_JWKS_NO_MATCHING_KEY…) basta para o
      // registro; a mensagem pode citar pedaços do token.
      const codigo = (erro as { code?: unknown } | null)?.code;
      return { estado: "invalido", motivo: typeof codigo === "string" ? codigo : "token recusado" };
    }
  };
}

/**
 * Token opaco: o emissor entrega um quando o programa pede o login sem dizer para qual
 * MCP é (sem o parâmetro `resource`). Não há assinatura para conferir aqui, então quem
 * diz se ele vale é o próprio emissor, pelo endereço de dados da pessoa.
 *
 * A resposta fica guardada por um minuto, pela impressão do token e nunca por ele: sem
 * isso cada consulta viraria uma chamada ao emissor. O preço é o token revogado valer
 * por até um minuto a mais.
 */
const VALIDADE_DO_OPACO_MS = 60_000;
const TETO_DE_OPACOS = 5_000;

function criarConferenciaDeOpaco(config: ConfigDeLogin, buscar: typeof fetch): (token: string) => Promise<Conferencia> {
  const guardados = new Map<string, { ate: number; conferencia: Conferencia }>();
  return async (token) => {
    const chave = createHash("sha256").update(token).digest("base64url");
    const agora = Date.now();
    const guardado = guardados.get(chave);
    if (guardado && guardado.ate > agora) return guardado.conferencia;

    let conferencia: Conferencia;
    try {
      const resposta = await buscar(config.userinfo, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
      });
      if (resposta.status === 401 || resposta.status === 403) {
        conferencia = { estado: "invalido", motivo: "token opaco recusado pelo emissor" };
      } else if (!resposta.ok) {
        // Emissor fora do ar não é token inválido: não guarda, para tentar de novo.
        return { estado: "invalido", motivo: `emissor respondeu ${resposta.status}` };
      } else {
        const dados = (await resposta.json()) as Record<string, unknown>;
        const sub = texto(dados.sub);
        conferencia = sub
          ? {
              estado: "valido",
              formato: "opaco",
              token,
              pessoa: {
                sub,
                emissor: config.emissor,
                email: texto(dados.email),
                emailVerificado: typeof dados.email_verified === "boolean" ? dados.email_verified : undefined,
                nome: texto(dados.name),
                escopos: [],
              },
            }
          : { estado: "invalido", motivo: "emissor não disse quem é a pessoa" };
      }
    } catch {
      return { estado: "invalido", motivo: "emissor não respondeu" };
    }

    if (guardados.size >= TETO_DE_OPACOS) {
      for (const [k, v] of guardados) if (v.ate <= agora) guardados.delete(k);
      if (guardados.size >= TETO_DE_OPACOS) guardados.clear();
    }
    guardados.set(chave, { ate: agora + VALIDADE_DO_OPACO_MS, conferencia });
    return conferencia;
  };
}

// ── O que a requisição está pedindo ──────────────────────────────────────────

/** Nomes das ferramentas chamadas no corpo (uma chamada ou um lote). */
export function ferramentasChamadas(corpo: unknown): string[] {
  const mensagens = Array.isArray(corpo) ? corpo : [corpo];
  const nomes: string[] = [];
  for (const mensagem of mensagens) {
    if (typeof mensagem !== "object" || mensagem === null) continue;
    const { method, params } = mensagem as { method?: unknown; params?: { name?: unknown } };
    if (method === "tools/call" && typeof params?.name === "string") nomes.push(params.name);
  }
  return nomes;
}

/** Métodos JSON-RPC do corpo, para o registro do ensaio. */
export function metodosDoCorpo(corpo: unknown): string[] {
  const mensagens = Array.isArray(corpo) ? corpo : [corpo];
  return mensagens.flatMap((m) => {
    const metodo = (m as { method?: unknown } | null)?.method;
    return typeof metodo === "string" ? [metodo] : [];
  });
}

const METODOS_CONHECIDOS: ReadonlySet<string> = new Set([
  "initialize", "notifications/initialized", "notifications/cancelled", "server/discover", "ping",
  "tools/list", "tools/call", "resources/list", "resources/templates/list", "prompts/list",
]);
const PROGRAMAS_CONHECIDOS: ReadonlySet<string> = new Set(["Gemini", "mcp", "openai-mcp", "claude-ai", "claude-code"]);

/**
 * O que o registro do ensaio guarda do corpo: métodos, ferramentas e nome do programa, só
 * quando são dos conhecidos. Todos são texto livre de quem chama, e o que não está na lista
 * vira "(outro)": cortar o texto não impediria um dado pessoal de ir parar no registro.
 */
export function resumoParaEnsaio(corpo: unknown, ferramentas: ReadonlySet<string>) {
  const rotulo = (valor: unknown, conhecidos: ReadonlySet<string>): string =>
    typeof valor === "string" && conhecidos.has(valor) ? valor : "(outro)";
  const mensagens = (Array.isArray(corpo) ? corpo : [corpo]).slice(0, 10);
  return {
    metodos: metodosDoCorpo(mensagens).map((m) => rotulo(m, METODOS_CONHECIDOS)),
    ferramentas: ferramentasChamadas(mensagens).map((f) => rotulo(f, ferramentas)),
    programas: mensagens.flatMap((m) => {
      const info = (m as { params?: { clientInfo?: { name?: unknown } } } | null)?.params?.clientInfo;
      return info ? [rotulo(info.name, PROGRAMAS_CONHECIDOS)] : [];
    }),
  };
}

export type Decisao =
  /** Segue para o MCP. `pessoa` vem quando o token foi conferido. */
  | { readonly acao: "seguir"; readonly pessoa?: Pessoa; readonly token?: string }
  /** Responde 401 com este WWW-Authenticate. */
  | { readonly acao: "recusar"; readonly desafio: string; readonly motivo: string };

/**
 * Decide o que fazer com a requisição, já com o token conferido.
 *
 * Token que não serve é 401 sempre, mesmo em ferramenta aberta: é o sinal que faz o
 * cliente renovar o token. Sem token, só há recusa quando a chamada pede login.
 */
export function decidir(
  config: ConfigDeLogin,
  conferencia: Conferencia,
  corpo: unknown,
  cliente: string,
): Decisao {
  if (conferencia.estado === "valido") {
    return { acao: "seguir", pessoa: conferencia.pessoa, token: conferencia.token };
  }
  if (conferencia.estado === "invalido") {
    return {
      acao: "recusar",
      motivo: conferencia.motivo,
      desafio: desafio(config, { codigo: "invalid_token", descricao: "O token nao serve ou venceu." }),
    };
  }
  if (config.modo === "conexao") {
    return { acao: "recusar", motivo: "sem token", desafio: desafio(config) };
  }
  const pedeConta = ferramentasChamadas(corpo).some((nome) => FERRAMENTAS_DE_CONTA.has(nome));
  if (!pedeConta) return { acao: "seguir" };
  // O ChatGPT abre o login pelo resultado da ferramenta, não pelo 401: a chamada segue e
  // a própria ferramenta responde que falta entrar.
  if (avisaPeloResultado(config, cliente)) return { acao: "seguir" };
  return { acao: "recusar", motivo: "sem token", desafio: desafio(config) };
}

export function avisaPeloResultado(config: ConfigDeLogin, cliente: string): boolean {
  if (config.sinal === "resultado") return true;
  if (config.sinal === "401") return false;
  return cliente === "ChatGPT" || cliente === "Codex";
}
