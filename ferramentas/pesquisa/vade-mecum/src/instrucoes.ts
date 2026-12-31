/**
 * Quando usar o conector, entregue no campo `instructions` do MCP.
 *
 * Só entra aqui o que faz o modelo usar as ferramentas; método de trabalho fica nos protocolos.
 * Medido em 31/12/2026 com 13 perguntas jurídicas que não citavam o conector, em três modelos do
 * Claude com as ferramentas adiadas: sem texto, uso em 8 de 26; com o roteiro anterior de sete
 * passos, 20 de 26; com este, 25 de 26. No Codex 0.164 o texto não muda o uso, porque ele não
 * chega ao modelo antes da procura pelas ferramentas.
 */
export const INSTRUCOES = `Use estas ferramentas sempre que a resposta depender de lei ou jurisprudência brasileira, mesmo que a pessoa não peça busca nem cite o conector e mesmo que você ache que já sabe. Traga em cada citação o link oficial que veio no resultado.`;
