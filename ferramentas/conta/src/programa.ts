/**
 * A categoria de um programa (assistente), para tudo o que é contado ou mostrado sem a
 * pessoa: o contador de desconexões e as tabelas por programa do relatório das contas.
 *
 * O nome com que um assistente se registra é texto livre, escrito por quem o registrou:
 * pode trazer um e-mail, um nome de pessoa, qualquer coisa. Guardado num contador que não
 * sai quando a conta é apagada, esse texto ficaria para sempre. Por isso o contador e o
 * relatório só conhecem um vocabulário fechado: os assistentes reconhecidos por regra
 * estrita (o nome inteiro, sem diferença de maiúsculas) e `outros` para todo o resto.
 *
 * Os rótulos são os que o conector já usa para classificar o programa de cada consulta
 * (`familiaDoCliente`, em ferramentas/pesquisa/vade-mecum/src/identidade.ts): `claude.ai`,
 * `Claude Code`, `ChatGPT`, `Codex` e `(sem identificação)`. O `outro` de lá é o `outros`
 * daqui, e `Gemini` entra a mais: o conector não o distingue, e o Gemini se registra
 * como "Google".
 */

export const CATEGORIAS_DE_PROGRAMA = ["claude.ai", "Claude Code", "ChatGPT", "Codex", "Gemini", "(sem identificação)", "outros"] as const;
export type CategoriaDePrograma = (typeof CATEGORIAS_DE_PROGRAMA)[number];

/** Nome inteiro, em minúsculas e com um espaço só entre as palavras → categoria. */
const CONHECIDOS: ReadonlyMap<string, CategoriaDePrograma> = new Map([
  ["claude", "claude.ai"],
  ["claude.ai", "claude.ai"],
  ["claude ai", "claude.ai"],
  ["claude code", "Claude Code"],
  ["chatgpt", "ChatGPT"],
  ["codex", "Codex"],
  ["gemini", "Gemini"],
  ["google", "Gemini"],
  ["(sem identificação)", "(sem identificação)"],
]);

/**
 * A categoria de um nome de programa. Só casa o nome inteiro: "Claude de ana@exemplo.test"
 * é `outros`, não `claude.ai`. Sem nome (vazio, só espaços, ou que não é texto), é
 * `(sem identificação)`. O que a função devolve é sempre um dos rótulos da lista, nunca
 * um pedaço do texto recebido.
 */
export function categoriaDoPrograma(nome: unknown): CategoriaDePrograma {
  if (typeof nome !== "string") return "(sem identificação)";
  const chave = nome.trim().replace(/\s+/g, " ").toLowerCase();
  if (chave === "") return "(sem identificação)";
  // Medido em produção: esse assistente se registra com o nome da pasta de trabalho entre
  // parênteses ("Claude Code (nome-do-projeto)"). O que está entre parênteses é texto de
  // quem registrou e não é guardado: só a categoria.
  if (/^claude code \([^()]{1,80}\)$/.test(chave)) return "Claude Code";
  return CONHECIDOS.get(chave) ?? "outros";
}

const VOCABULARIO: ReadonlySet<string> = new Set(CATEGORIAS_DE_PROGRAMA);
export const ehCategoriaDePrograma = (valor: string): valor is CategoriaDePrograma => VOCABULARIO.has(valor);
