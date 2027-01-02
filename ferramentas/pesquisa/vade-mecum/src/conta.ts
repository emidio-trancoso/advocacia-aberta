/**
 * Ferramentas de conta — as que só fazem sentido para uma pessoa identificada.
 *
 * Por ora há uma só, `minha_conta`, que diz quem está identificado. Ela existe para o
 * ensaio do login: é a chamada que faz o cliente abrir a tela de entrar, e a resposta
 * mostra o que o token trouxe. Só aparece na lista quando o login está ligado.
 */

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { ESCOPOS, desafio, type ConfigDeLogin, type Pessoa } from "./autorizacao.js";

const TITULO = "Ver a conta com que você entrou";

export function ferramentaMinhaConta(): Tool {
  // `securitySchemes` é como o ChatGPT sabe que esta ferramenta pede login e as outras
  // não. A documentação dele mostra o campo nos dois lugares; vai nos dois.
  const esquemas = [{ type: "oauth2", scopes: [...ESCOPOS] }];
  return {
    name: "minha_conta",
    title: TITULO,
    description:
      "Mostra com que conta a pessoa está identificada neste conector: e-mail, se foi confirmado e até quando o login vale. Pede login. Use quando a pessoa perguntar se está logada, com que e-mail entrou ou quiser entrar na conta.",
    annotations: { title: TITULO, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {} },
    securitySchemes: esquemas,
    _meta: { securitySchemes: esquemas },
  } as unknown as Tool;
}

/** A pessoa que o servidor HTTP conferiu e pendurou na requisição. */
export function pessoaDe(authInfo: AuthInfo | undefined): Pessoa | undefined {
  const pessoa = authInfo?.extra?.pessoa;
  return typeof pessoa === "object" && pessoa !== null ? (pessoa as Pessoa) : undefined;
}

export function responderMinhaConta(config: ConfigDeLogin, authInfo: AuthInfo | undefined): CallToolResult {
  const pessoa = pessoaDe(authInfo);
  if (!pessoa) {
    // Só se chega aqui sem pessoa quando o servidor HTTP deixou a chamada passar para
    // avisar pelo resultado (ChatGPT): o 401 dos outros clientes sai antes, no HTTP.
    return {
      isError: true,
      content: [{ type: "text", text: "Para ver a sua conta, entre primeiro: o seu aplicativo deve mostrar o botão de conectar." }],
      _meta: {
        "mcp/www_authenticate": [
          desafio(config, { codigo: "insufficient_scope", descricao: "Entre na sua conta para continuar." }),
        ],
      },
    };
  }

  // O e-mail e o nome só vêm no token quando o aplicativo pediu essas permissões ao
  // conectar (`email` e `profile`). Sem o pedido, a falta é esperada, e a resposta diz isso.
  // Token opaco chega sem a lista de permissões: aí não dá para dizer o motivo da falta.
  const naoPediu = pessoa.escopos.length > 0 && !pessoa.escopos.includes("email");
  const semEmail = naoPediu ? "o aplicativo não pediu essa informação ao conectar" : "o login não informou";
  const linhas = [
    "Você está identificado(a) neste conector.",
    "",
    `- E-mail: ${pessoa.email ?? semEmail}${pessoa.emailVerificado === true ? " (confirmado)" : pessoa.emailVerificado === false ? " (não confirmado)" : ""}`,
    ...(pessoa.nome ? [`- Nome: ${pessoa.nome}`] : []),
    `- Identificador da conta: ${pessoa.sub}`,
    `- Quem emitiu o login: ${pessoa.emissor}`,
    ...(pessoa.cliente ? [`- Aplicativo autorizado: ${pessoa.cliente}`] : []),
    `- Permissões: ${pessoa.escopos.length ? pessoa.escopos.join(", ") : "nenhuma declarada"}`,
    ...(pessoa.expiraEm ? [`- O login atual vale até: ${new Date(pessoa.expiraEm * 1000).toISOString()}`] : []),
  ];
  return { content: [{ type: "text", text: linhas.join("\n") }] };
}
