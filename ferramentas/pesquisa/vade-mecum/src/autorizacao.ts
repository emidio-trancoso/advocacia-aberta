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
 *   - responder 401 com WWW-Authenticate quando a chamada pede login e não traz token,
 *     ou traz um que não serve;
 *   - responder 503 com Retry-After quando o token não pôde ser conferido porque o emissor
 *     não respondeu. O 401 faz o programa jogar o login fora e pedir à pessoa que autorize
 *     de novo; emissor fora do ar não é motivo para isso.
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
import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JWTVerifyGetKey } from "jose";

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
  /** O emissor não respondeu, e sem ele não dá para dizer se o token vale. */
  | { readonly estado: "indisponivel"; readonly via: "chaves" | "userinfo"; readonly motivo: string }
  | { readonly estado: "valido"; readonly pessoa: Pessoa; readonly token: string; readonly formato: "jwt" | "opaco" };

function tokenDoCabecalho(req: IncomingMessage): string | undefined {
  const valor = req.headers.authorization;
  if (typeof valor !== "string") return undefined;
  const achado = /^Bearer\s+(\S+)\s*$/i.exec(valor);
  return achado?.[1];
}

const texto = (valor: unknown): string | undefined => (typeof valor === "string" && valor !== "" ? valor : undefined);

/** A conferência do token, e a pergunta que o limite de frequência faz antes dela. */
export interface ConferirToken {
  (req: IncomingMessage): Promise<Conferencia>;
  /**
   * Diz se conferir este token vai custar uma chamada ao emissor: token opaco, com cara de
   * token, que ainda não está guardado. JWT é conferido aqui mesmo, com a chave guardada.
   */
  consultaOEmissor(req: IncomingMessage): boolean;
  /**
   * Diz se conferir este token vai custar a conferência de uma assinatura: JWT que passou
   * pelo que dá para recusar só lendo. É a conta que se faz antes de gastar processador.
   */
  confereAssinatura(req: IncomingMessage): boolean;
}

/** Erros da busca de chave que falam do token, não do emissor. */
const ERROS_DO_TOKEN: ReadonlySet<string> = new Set([
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_NOT_SUPPORTED",
]);

class EmissorFora extends Error {
  constructor(readonly motivo: string) {
    super(motivo);
  }
}

const codigoDe = (erro: unknown): string | undefined => {
  const codigo = (erro as { code?: unknown } | null)?.code;
  return typeof codigo === "string" ? codigo : undefined;
};

/**
 * O que dá para recusar lendo o token, antes de buscar chave: formato, algoritmo, emissor,
 * destinatário e validade. Nada aqui é prova (a assinatura ainda não foi conferida); serve
 * para token que não tem como valer ser recusado com 401 sem o emissor entrar na história.
 * Sem isso, com o emissor fora do ar, qualquer texto com dois pontos viraria 503.
 */
function recusaSemChave(token: string, config: ConfigDeLogin): string | undefined {
  try {
    const { alg } = decodeProtectedHeader(token);
    if (typeof alg !== "string" || !ALGORITMOS.includes(alg)) return "algoritmo não aceito";
    const dados = decodeJwt(token);
    if (dados.iss !== config.emissor) return "token de outro emissor";
    const destinos = Array.isArray(dados.aud) ? dados.aud : [dados.aud];
    if (!destinos.includes(config.recurso)) return "token de outro recurso";
    if (typeof dados.exp !== "number" || dados.exp <= Date.now() / 1000) return "token vencido";
    return undefined;
  } catch {
    return "token fora do formato";
  }
}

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
  tetoDeOpacos: number = TETO_DE_OPACOS,
): ConferirToken {
  const opacos = criarConferenciaDeOpaco(config, buscar, tetoDeOpacos);
  // Falha ao buscar a chave é do emissor, salvo as que dizem que o token pede uma chave que
  // o emissor não tem. A separação é feita aqui, onde a chave é buscada: depois, dentro da
  // conferência, já não dá para saber de onde o erro veio.
  const chavesDoEmissor: JWTVerifyGetKey = async (cabecalho, token) => {
    try {
      return await chaves(cabecalho, token);
    } catch (erro) {
      const codigo = codigoDe(erro);
      if (codigo && ERROS_DO_TOKEN.has(codigo)) throw erro;
      if (codigo === "ERR_JWKS_TIMEOUT") throw new EmissorFora("tempo esgotado");
      // Resposta que veio e não é um conjunto de chaves (erro 5xx, página de erro).
      if (codigo === "ERR_JOSE_GENERIC" || codigo === "ERR_JWKS_INVALID") throw new EmissorFora("resposta inesperada");
      throw new EmissorFora("sem resposta");
    }
  };
  const conferir = async (req: IncomingMessage): Promise<Conferencia> => {
    const token = tokenDoCabecalho(req);
    if (!token) {
      // Cabeçalho presente e fora do formato é token que não serve, não ausência de token.
      return req.headers.authorization ? { estado: "invalido", motivo: "cabeçalho Authorization fora do formato Bearer" } : { estado: "ausente" };
    }
    // JWT tem três partes separadas por ponto. O que não tem é token opaco.
    if (token.split(".").length !== 3) return opacos.conferir(token);
    const recusa = recusaSemChave(token, config);
    if (recusa) return { estado: "invalido", motivo: recusa };
    try {
      const { payload } = await jwtVerify(token, chavesDoEmissor, {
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
      if (erro instanceof EmissorFora) return { estado: "indisponivel", via: "chaves", motivo: erro.motivo };
      // O código da biblioteca (ERR_JWT_EXPIRED, ERR_JWKS_NO_MATCHING_KEY…) basta para o
      // registro; a mensagem pode citar pedaços do token.
      return { estado: "invalido", motivo: codigoDe(erro) ?? "token recusado" };
    }
  };
  return Object.assign(conferir, {
    consultaOEmissor: (req: IncomingMessage): boolean => {
      const token = tokenDoCabecalho(req);
      return !!token && token.split(".").length !== 3 && opacos.consultaOEmissor(token);
    },
    confereAssinatura: (req: IncomingMessage): boolean => {
      const token = tokenDoCabecalho(req);
      return !!token && token.split(".").length === 3 && !recusaSemChave(token, config);
    },
  });
}

/**
 * Token opaco: o emissor entrega um quando o programa pede o login sem dizer para qual
 * MCP é (sem o parâmetro `resource`). Não há assinatura para conferir aqui, então quem
 * diz se ele vale é o próprio emissor, pelo endereço de dados da pessoa.
 *
 * Destinatário do token opaco. O JWT traz `aud` e é recusado quando é de outro recurso. O
 * opaco não traz, e não precisa: no emissor (@better-auth/oauth-provider, token.ts), todo
 * token pedido com `resource` sai como JWT, e opaco é só o token pedido sem recurso
 * nenhum. Logo não existe token opaco emitido para outro recurso. O caminho contrário
 * também está fechado aqui: token de três partes nunca vai ao endereço de dados da pessoa,
 * que aceitaria um JWT de outro recurso; vai sempre à conferência de `aud`. O que sobra é
 * token sem destinatário, de programa registrado neste emissor, que só serve os MCPs de
 * `CONTA_RECURSOS` (hoje, um). A introspecção (RFC 7662) não acrescenta nada: o emissor
 * só responde por token sem recurso ao programa que o pediu. A premissa está travada em
 * `premissa-do-opaco.test.ts`.
 *
 * A resposta fica guardada por um minuto, pela impressão do token e nunca por ele: sem
 * isso cada consulta viraria uma chamada ao emissor. O preço é o token revogado valer
 * por até um minuto a mais.
 *
 * O "vale" e o "não vale" ficam guardados em lugares separados, cada um com o seu teto.
 * Token inventado não custa nada a quem inventa, e numa guarda só uma enchente deles
 * encheria o teto e levaria embora as respostas de quem tem token bom: cada pessoa voltaria
 * a custar uma chamada ao emissor e uma contagem na origem de rede, que pode ser de muitos.
 * Separadas, o lixo só desaloja lixo. Os válidos só saem ao vencer; com o teto deles cheio
 * de tokens ainda em prazo, o válido novo não é guardado e é conferido de novo a cada vez.
 */
const VALIDADE_DO_OPACO_MS = 60_000;
const TETO_DE_OPACOS = 5_000;

/**
 * Cara de token opaco: letras, números, `-` e `_`, de 20 a 512 caracteres (o emissor gera
 * 32 letras). O que não tem essa cara é recusado sem chamar o emissor.
 */
const CARA_DE_OPACO = /^[A-Za-z0-9_-]{20,512}$/;

/** Respostas do emissor que falam do token. As outras falam do emissor. */
const RECUSAS_DO_EMISSOR: ReadonlySet<number> = new Set([400, 401, 403]);

function criarConferenciaDeOpaco(config: ConfigDeLogin, buscar: typeof fetch, teto: number) {
  type Guarda = Map<string, { ate: number; conferencia: Conferencia }>;
  const validos: Guarda = new Map();
  const invalidos: Guarda = new Map();
  const impressao = (token: string): string => createHash("sha256").update(token).digest("base64url");
  const guardado = (token: string, agora: number): Conferencia | undefined => {
    const chave = impressao(token);
    const achado = validos.get(chave) ?? invalidos.get(chave);
    return achado && achado.ate > agora ? achado.conferencia : undefined;
  };
  /** Abre lugar tirando os vencidos. Diz se sobrou lugar. */
  const temLugar = (guarda: Guarda, agora: number): boolean => {
    if (guarda.size < teto) return true;
    for (const [k, v] of guarda) if (v.ate <= agora) guarda.delete(k);
    return guarda.size < teto;
  };
  const conferir = async (token: string): Promise<Conferencia> => {
    if (!CARA_DE_OPACO.test(token)) return { estado: "invalido", motivo: "token fora do formato" };
    const agora = Date.now();
    const antes = guardado(token, agora);
    if (antes) return antes;

    // Emissor que não respondeu não é token inválido: não guarda, para tentar de novo.
    const fora = (motivo: string): Conferencia => ({ estado: "indisponivel", via: "userinfo", motivo });
    let conferencia: Conferencia;
    try {
      const resposta = await buscar(config.userinfo, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
      });
      if (RECUSAS_DO_EMISSOR.has(resposta.status)) {
        conferencia = { estado: "invalido", motivo: "token opaco recusado pelo emissor" };
      } else if (!resposta.ok) {
        // 5xx, 429 (o emissor também tem limite de pedidos), endereço errado.
        return fora(`emissor respondeu ${resposta.status}`);
      } else {
        const dados = (await resposta.json()) as Record<string, unknown> | null;
        if (typeof dados !== "object" || dados === null) return fora("resposta inesperada");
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
    } catch (erro) {
      const nome = (erro as { name?: unknown } | null)?.name;
      if (nome === "TimeoutError") return fora("tempo esgotado");
      // Corpo de um 200 que não é JSON: o que respondeu não foi o emissor.
      if (erro instanceof SyntaxError) return fora("resposta inesperada");
      return fora("sem resposta");
    }

    const item = { ate: agora + VALIDADE_DO_OPACO_MS, conferencia };
    if (conferencia.estado === "valido") {
      if (temLugar(validos, agora)) validos.set(impressao(token), item);
    } else {
      // Sem lugar nem depois de tirar os vencidos: saem os inválidos, e só eles.
      if (!temLugar(invalidos, agora)) invalidos.clear();
      invalidos.set(impressao(token), item);
    }
    return conferencia;
  };
  return {
    conferir,
    consultaOEmissor: (token: string): boolean => CARA_DE_OPACO.test(token) && !guardado(token, Date.now()),
  };
}

/**
 * Registro do emissor fora do ar: uma linha JSON, no máximo uma a cada `intervaloMs`, com
 * quantas conferências ficaram sem resposta desde a linha anterior. Sem o intervalo, uma
 * parada do serviço de conta escreveria uma linha por requisição. A linha leva só por onde
 * a conferência passava e o que houve: nunca o token, nem quem era a pessoa.
 */
export function criarAvisoDeEmissorFora(
  escrever: (linha: string) => void = (linha) => console.log(linha),
  relogio: () => number = Date.now,
  intervaloMs = 10_000,
): (via: "chaves" | "userinfo", motivo: string) => void {
  let ultimo = Number.NEGATIVE_INFINITY;
  let ocorrencias = 0;
  return (via, motivo) => {
    ocorrencias += 1;
    const agora = relogio();
    if (agora - ultimo < intervaloMs) return;
    ultimo = agora;
    escrever(JSON.stringify({ evento: "emissor_fora", ts: new Date(agora).toISOString(), via, motivo, ocorrencias }));
    ocorrencias = 0;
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
  | { readonly acao: "recusar"; readonly desafio: string; readonly motivo: string }
  /** Responde 503 com Retry-After, sem WWW-Authenticate: o login da pessoa continua valendo. */
  | { readonly acao: "aguardar"; readonly via: "chaves" | "userinfo"; readonly motivo: string };

/**
 * Decide o que fazer com a requisição, já com o token conferido.
 *
 * Token que não serve é 401 sempre, mesmo em ferramenta aberta: é o sinal que faz o
 * cliente renovar o token. Sem token, só há recusa quando a chamada pede login.
 *
 * Token que não pôde ser conferido, porque o emissor não respondeu, não é recusado: a
 * resposta é "tente de novo". No modo por ferramenta, a chamada que não pede login segue,
 * sem pessoa, como seguiria sem token.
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
  const pedeConta = ferramentasChamadas(corpo).some((nome) => FERRAMENTAS_DE_CONTA.has(nome));
  if (conferencia.estado === "indisponivel") {
    if (config.modo === "ferramenta" && !pedeConta) return { acao: "seguir" };
    return { acao: "aguardar", via: conferencia.via, motivo: conferencia.motivo };
  }
  if (config.modo === "conexao") {
    return { acao: "recusar", motivo: "sem token", desafio: desafio(config) };
  }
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
