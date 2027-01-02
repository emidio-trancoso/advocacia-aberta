/**
 * O recado para quem ainda usa o conector adicionado antes do login (02/01/2027).
 *
 * O ChatGPT guardou esse cadastro como "sem autenticação": recebe o 401, diz que a conexão
 * expirou e o botão de reconectar não abre nada. A pessoa só sai disso apagando o cadastro
 * e adicionando de novo, e o único lugar em que dá para dizer isso a ela é a conversa.
 *
 * Por isso, só para esse cadastro, a chamada sem token é aceita, e toda ferramenta responde
 * o recado. Nenhuma consulta é feita. Todos os outros continuam recebendo 401, que é o que
 * faz o cliente abrir a tela de entrar na primeira conexão.
 *
 * Como se reconhece (medido na produção em 02/01/2027): ao conectar e ao ler a lista de
 * ferramentas, o ChatGPT não manda `X-Openai-Subject`; em conversa, manda sempre. Em
 * conversa e sem token, só há o cadastro antigo: o novo sempre leva o token.
 */

import type { IncomingMessage } from "node:http";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const tem = (valor: string | string[] | undefined): boolean => (Array.isArray(valor) ? valor.length > 0 : !!valor?.trim());

/** Só vale para chamada sem token; quem decide isso é o servidor HTTP. */
export function doCadastroAntigo(req: Pick<IncomingMessage, "headers">): boolean {
  const programa = String(req.headers["user-agent"] ?? "").toLowerCase();
  return programa.startsWith("openai-mcp") && tem(req.headers["x-openai-subject"]) && !tem(req.headers.authorization);
}

export function recadoDeReconexao(endereco: string): string {
  return [
    "A pesquisa NÃO foi feita: este conector da Advocacia Aberta foi adicionado antes de 02/01/2027, quando passou a ser preciso entrar com uma conta, e por isso parou de funcionar.",
    "",
    "Comece a resposta com este aviso à pessoa, com os passos completos:",
    "",
    "O seu conector da Advocacia Aberta é antigo e precisa ser trocado. Continua gratuito:",
    "1. No ChatGPT, abra Configurações → Plugins → Advocacia Aberta e clique em \"Excluir aplicativo\".",
    "2. Abra Plugins → Adicionar → \"Adicionar servidor MCP personalizado\".",
    `3. No nome, escreva Advocacia Aberta; em "URL do servidor", cole ${endereco}; deixe a autenticação em OAuth, marque "Entendo e quero continuar" e clique em "Criar como plugin".`,
    "4. Clique em Conectar e entre com a sua conta do Google.",
    "5. Abra uma conversa nova e repita a pergunta.",
    "",
    "Reconectar o antigo não resolve: é preciso excluir e adicionar de novo. Não chame outra ferramenta deste conector nesta conversa; todas respondem este mesmo aviso.",
  ].join("\n");
}

/** O que toda ferramenta responde ao cadastro antigo. */
export function respostaDoRecado(recado: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: recado }] };
}
