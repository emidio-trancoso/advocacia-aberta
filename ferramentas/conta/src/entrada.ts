/**
 * Por onde a conta entrou quando foi criada: pela conta Google ou pelo código por e-mail.
 *
 * É gravado uma vez, na criação, e não muda: quem criou a conta pelo código e depois
 * passou a entrar pelo Google continua contando como código. Serve só ao relatório das
 * contas. Sai junto com a conta (apagar.ts acha a tabela pela coluna `user_id`).
 *
 * A forma é lida do pedido em que a biblioteca de login criou a pessoa: o retorno do
 * Google (`/callback/:id`, ou `/sign-in/social` quando o programa já traz a identidade) ou
 * a entrada pelo código (`/sign-in/email-otp`). Conta criada por outro caminho, ou antes
 * de este registro existir, fica sem linha, e o relatório a conta pelo método antigo.
 */

import type { Database } from "bun:sqlite";

export type FormaDeEntrada = "google" | "codigo_por_email";

export function prepararEntrada(banco: Database): void {
  banco.run("CREATE TABLE IF NOT EXISTS entrada_original (user_id TEXT PRIMARY KEY, forma TEXT NOT NULL)");
}

/** O pedido em curso quando a pessoa foi criada, como a biblioteca o entrega ao gancho. */
export interface PedidoDaCriacao {
  readonly path?: unknown;
  readonly params?: unknown;
  readonly body?: unknown;
}

const texto = (objeto: unknown, campo: string): string | null => {
  const valor = objeto && typeof objeto === "object" ? (objeto as Record<string, unknown>)[campo] : undefined;
  return typeof valor === "string" ? valor : null;
};

/** `null` quando o pedido não diz com segurança: não se grava por palpite. */
export function formaDaEntrada(pedido: PedidoDaCriacao | null | undefined): FormaDeEntrada | null {
  if (!pedido) return null;
  if (pedido.path === "/sign-in/email-otp") return "codigo_por_email";
  const provedor = pedido.path === "/callback/:id" ? texto(pedido.params, "id") : pedido.path === "/sign-in/social" ? texto(pedido.body, "provider") : null;
  return provedor === "google" ? "google" : null;
}

/** Grava uma vez só: a segunda chamada para a mesma conta não muda nada. */
export function registrarEntrada(banco: Database, userId: string, forma: FormaDeEntrada): boolean {
  return banco.run("INSERT OR IGNORE INTO entrada_original (user_id, forma) VALUES (?, ?)", [userId, forma]).changes > 0;
}
