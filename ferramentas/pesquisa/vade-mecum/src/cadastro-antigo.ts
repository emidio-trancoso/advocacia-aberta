/**
 * O recado para quem ainda usa o conector adicionado antes do login (02/01/2027).
 *
 * ChatGPT e Gemini guardaram esse cadastro como "sem autenticação". Com o 401, o ChatGPT diz
 * que a conexão expirou e o botão de reconectar não abre nada; o Gemini trava ou responde que
 * não é capaz, e reconectar dá erro. A pessoa só sai disso apagando o cadastro
 * e adicionando de novo, e o único lugar em que dá para dizer isso a ela é a conversa.
 *
 * Por isso, só para esse cadastro, a chamada sem token é aceita, e toda ferramenta responde
 * o recado. Nenhuma consulta é feita. Todos os outros continuam recebendo 401, que é o que
 * faz o cliente abrir a tela de entrar na primeira conexão.
 *
 * Como se reconhece (medido na produção em 02/01/2027), sempre sem token:
 *
 *   ChatGPT  ao conectar e ao ler a lista de ferramentas, não manda `X-Openai-Subject`; em
 *            conversa, manda sempre.
 *   Gemini   ao conectar, faz um HEAD e um `initialize` em que se apresenta como "mcp"; em
 *            conversa, apresenta-se como "Gemini". Os outros pedidos só vêm depois de um
 *            `initialize` aceito, e o da primeira conexão é recusado.
 *
 * Em conversa e sem token, só há o cadastro antigo: o novo sempre leva o token.
 */

import type { IncomingMessage } from "node:http";
import { isInitializeRequest, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type ProgramaAntigo = "ChatGPT" | "Gemini";

const tem = (valor: string | string[] | undefined): boolean => (Array.isArray(valor) ? valor.length > 0 : !!valor?.trim());

// O que um cliente usa até chegar à ferramenta. Lote fica de fora: o limite de taxa conta a
// requisição, e um lote anônimo multiplicaria a resposta dentro de uma cota só.
const METODOS_DO_RECADO: ReadonlySet<string> = new Set([
  "server/discover", "initialize", "notifications/initialized", "ping", "tools/list", "tools/call",
]);

function metodoDoRecado(corpo: unknown): string | null {
  if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) return null;
  const { method } = corpo as { method?: unknown };
  return typeof method === "string" && METODOS_DO_RECADO.has(method) ? method : null;
}

/** Só vale para chamada sem token; quem confere o token é o servidor HTTP. */
export function doCadastroAntigo(req: Pick<IncomingMessage, "headers" | "method">, corpo: unknown): ProgramaAntigo | null {
  if (tem(req.headers.authorization)) return null;
  const agente = String(req.headers["user-agent"] ?? "").toLowerCase();
  const programa: ProgramaAntigo | null =
    agente.startsWith("openai-mcp") && tem(req.headers["x-openai-subject"]) ? "ChatGPT" : agente === "google" ? "Gemini" : null;
  if (!programa) return null;

  // O fluxo de eventos do MCP. O HEAD da primeira conexão do Gemini segue em 401.
  if (req.method === "GET" || req.method === "DELETE") return tem(req.headers["mcp-protocol-version"]) ? programa : null;
  if (req.method !== "POST") return null;
  const metodo = metodoDoRecado(corpo);
  if (!metodo) return null;
  if (programa === "Gemini" && metodo === "initialize") {
    return isInitializeRequest(corpo) && corpo.params.clientInfo.name === "Gemini" ? programa : null;
  }
  return programa;
}

const PASSOS: Record<ProgramaAntigo, (endereco: string) => string[]> = {
  ChatGPT: (endereco) => [
    "1. No ChatGPT, abra Configurações → Plugins → Advocacia Aberta e clique em \"Excluir aplicativo\".",
    "2. Abra Plugins → Adicionar → \"Adicionar servidor MCP personalizado\".",
    `3. No nome, escreva Advocacia Aberta; em "URL do servidor", cole ${endereco}; deixe a autenticação em OAuth, marque "Entendo e quero continuar" e clique em "Criar como plugin".`,
    "4. Clique em Conectar e entre com a sua conta do Google.",
  ],
  Gemini: (endereco) => [
    "1. No Gemini, abra Personalizar → Conectores. No fim da lista, em Apps personalizados, abra os três pontos da Advocacia Aberta, clique em Excluir e depois em Remover.",
    `2. Na mesma tela, clique em "+ Personalizado", cole ${endereco} e clique em Avançar.`,
    "3. Marque o aceite, clique em Conectar e depois em \"Concordar e continuar\", e entre com a sua conta do Google.",
    "4. Ao voltar ao Gemini, espere a tela \"Salvar app personalizado\" e clique em Conectar. Sem esse último clique, o conector não é salvo.",
  ],
};

export function recadoDeReconexao(programa: ProgramaAntigo, endereco: string): string {
  return [
    "A pesquisa NÃO foi feita: este conector da Advocacia Aberta foi adicionado antes de 02/01/2027, quando passou a ser preciso entrar com uma conta, e por isso parou de funcionar.",
    "",
    "Comece a resposta com este aviso à pessoa, com os passos completos:",
    "",
    "O seu conector da Advocacia Aberta é antigo e precisa ser trocado. Continua gratuito:",
    ...PASSOS[programa](endereco),
    "5. Abra uma conversa nova e repita a pergunta.",
    "",
    "Reconectar o antigo não resolve: é preciso excluir e adicionar de novo. Não chame outra ferramenta deste conector nesta conversa; todas respondem este mesmo aviso.",
  ].join("\n");
}

/** O que toda ferramenta responde ao cadastro antigo. */
export function respostaDoRecado(recado: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: recado }] };
}
