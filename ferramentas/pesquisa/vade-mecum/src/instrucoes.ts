/**
 * Quando usar o conector, entregue no campo `instructions` do MCP.
 *
 * Só entra aqui o que faz o modelo usar as ferramentas; método de trabalho fica nos protocolos.
 * O gatilho fica dentro do propósito ("toda pergunta de direito brasileiro"): a loja da OpenAI
 * revisa este texto e recusa descrição que mande acionar além do que a pessoa pediu.
 *
 * Medido em 31/12/2026 com 13 perguntas jurídicas que não citavam o conector, em três modelos do
 * Claude com as ferramentas adiadas: sem texto, uso em 8 de 26; com o roteiro de sete passos,
 * 20 de 26; com este, 26 de 26. No Codex 0.164 o texto não muda o uso, porque ele não chega ao
 * modelo antes da procura pelas ferramentas; ali quem aciona é a skill `buscar-fontes`.
 *
 * Em 01/01/2027, com a web liberada, o trecho sobre o que mudou, o que vale e o que foi adiado
 * entrou porque o modelo começava pela web nessas perguntas: 8 de 24 sem ele, 0 de 24 com ele
 * (Opus 5.6, 8 perguntas, 3 vezes). Ele ainda confere na web depois; isso não mudou.
 */
export const INSTRUCOES = `Use estas ferramentas em toda pergunta de direito brasileiro, inclusive as curtas ou de resposta conhecida: dúvida, contrato, parecer ou peça, e também o que mudou na lei, o que já está valendo e o que foi adiado ou suspenso. A base é conferida todo dia nas fontes oficiais. As ferramentas conferem o texto da lei e do precedente antes da resposta e trazem o link oficial, que vai em cada citação.`;
