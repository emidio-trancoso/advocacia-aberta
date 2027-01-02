/**
 * Os dois aceites do cadastro: receber o boletim e ser procurado pela Apolus.
 *
 * Cada mudança vira uma linha nova, com a versão do texto que a pessoa leu. O estado
 * atual é a linha mais recente de cada finalidade; as anteriores ficam como prova de
 * quando ela aceitou e de quando voltou atrás.
 */

import type { Database } from "bun:sqlite";

export const FINALIDADES = ["boletim", "contato_apolus"] as const;
export type Finalidade = (typeof FINALIDADES)[number];

/** Muda junto com o texto dos aceites em paginas.ts. */
export const VERSAO_DO_TEXTO = "2027-01-02";

export function prepararAceites(banco: Database): void {
  banco.run(`CREATE TABLE IF NOT EXISTS aceite (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    finalidade TEXT NOT NULL,
    aceito INTEGER NOT NULL,
    versao_do_texto TEXT NOT NULL,
    em TEXT NOT NULL
  )`);
  banco.run("CREATE INDEX IF NOT EXISTS aceite_por_pessoa ON aceite (user_id, finalidade, id)");
}

export function estadoDosAceites(banco: Database, userId: string): Record<Finalidade, boolean> {
  const estado = { boletim: false, contato_apolus: false };
  const linhas = banco
    .query<{ finalidade: string; aceito: number }, [string]>(
      "SELECT finalidade, aceito FROM aceite WHERE id IN (SELECT MAX(id) FROM aceite WHERE user_id = ? GROUP BY finalidade)",
    )
    .all(userId);
  for (const linha of linhas) {
    if ((FINALIDADES as readonly string[]).includes(linha.finalidade)) estado[linha.finalidade as Finalidade] = linha.aceito === 1;
  }
  return estado;
}

/** Grava só o que mudou, e só das finalidades que vieram: a que não veio fica como está. */
export function registrarAceites(banco: Database, userId: string, novo: Partial<Record<Finalidade, boolean>>, agora = new Date()): void {
  const atual = estadoDosAceites(banco, userId);
  const inserir = banco.prepare("INSERT INTO aceite (user_id, finalidade, aceito, versao_do_texto, em) VALUES (?, ?, ?, ?, ?)");
  for (const finalidade of FINALIDADES) {
    const valor = novo[finalidade];
    if (valor === undefined || valor === atual[finalidade]) continue;
    inserir.run(userId, finalidade, valor ? 1 : 0, VERSAO_DO_TEXTO, agora.toISOString());
  }
}

export type PedidoDeAceites =
  | { readonly mudancas: Partial<Record<Finalidade, boolean>> }
  | { readonly erro: "corpo inválido" | "versão ausente"; readonly status: 400 }
  | { readonly erro: "texto mudou"; readonly status: 409 };

/**
 * Lê o corpo de POST /aceites: as finalidades que a pessoa mudou e a versão do texto que
 * estava na tela dela (`versao`). `atual` é o que está gravado.
 *
 * Ligar um aceite só vale com a versão atual: o que fica gravado é a versão que a pessoa
 * leu, e uma aba aberta antes de o texto mudar mostra o texto antigo. Sem versão, 400;
 * com outra versão, 409, e a tela recarrega para mostrar o texto atual. Desligar vale
 * sempre, com qualquer versão ou sem: voltar atrás não depende do texto.
 *
 * "Ligar" é passar de desligado para ligado. Pedido que repete como ligado o que já está
 * ligado não liga nada e passa sem versão: é o caso da aba aberta antes de a tela
 * aprender a mandar a versão, que reenvia os dois aceites como estão.
 */
export function lerPedidoDeAceites(corpo: unknown, atual: Record<Finalidade, boolean> = { boletim: false, contato_apolus: false }): PedidoDeAceites {
  const invalido = { erro: "corpo inválido", status: 400 } as const;
  if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) return invalido;
  const campos = corpo as Record<string, unknown>;
  const mudancas: Partial<Record<Finalidade, boolean>> = {};
  for (const finalidade of FINALIDADES) {
    const valor = campos[finalidade];
    if (valor === undefined) continue;
    if (typeof valor !== "boolean") return invalido;
    mudancas[finalidade] = valor;
  }
  const versao = campos.versao;
  if (versao !== undefined && typeof versao !== "string") return invalido;
  if (FINALIDADES.some((finalidade) => mudancas[finalidade] === true && !atual[finalidade])) {
    if (versao === undefined || versao === "") return { erro: "versão ausente", status: 400 };
    if (versao !== VERSAO_DO_TEXTO) return { erro: "texto mudou", status: 409 };
  }
  return { mudancas };
}
