/**
 * Lista das contas: quem se cadastrou e o que cada pessoa aceitou.
 *
 *   sudo CONTA_BANCO=/var/lib/advocacia-conta/conta.sqlite bun run src/lista-de-contas.ts
 *
 *   --boletim   só quem aceitou receber o boletim (a lista de envio)
 *   --contato   só quem aceitou ser procurado pela Apolus (a única lista que sai daqui
 *               para a Apolus: sem o aceite, ela não recebe o contato)
 *
 * Sai em CSV, para planilha. Lê o banco só para leitura e não grava nada. O aceite que
 * vale é o mais recente de cada pessoa em cada finalidade; quem voltou atrás sai da lista.
 */

import { Database } from "bun:sqlite";
import { FINALIDADES, type Finalidade } from "./aceites";

export interface Conta {
  readonly email: string;
  readonly nome: string;
  readonly emailConfirmado: boolean;
  readonly cadastro: string;
  /** Data do aceite em vigor; vazio quando a pessoa não aceitou ou voltou atrás. */
  readonly boletim: string;
  readonly contato_apolus: string;
}

export function listarContas(banco: Database, filtro?: Finalidade): Conta[] {
  const pessoas = banco
    .query<{ id: string; email: string; name: string | null; emailVerified: number | null; createdAt: string | number | null }, []>(
      "SELECT id, email, name, emailVerified, createdAt FROM user ORDER BY createdAt, email",
    )
    .all();
  const aceites = banco
    .query<{ user_id: string; finalidade: string; aceito: number; em: string }, []>(
      "SELECT user_id, finalidade, aceito, em FROM aceite WHERE id IN (SELECT MAX(id) FROM aceite GROUP BY user_id, finalidade)",
    )
    .all();
  const emVigor = new Map<string, string>();
  for (const a of aceites) {
    if (a.aceito === 1 && (FINALIDADES as readonly string[]).includes(a.finalidade)) emVigor.set(`${a.user_id}|${a.finalidade}`, a.em);
  }
  const contas = pessoas.map((p) => ({
    email: p.email,
    nome: p.name ?? "",
    emailConfirmado: p.emailVerified === 1,
    cadastro: p.createdAt === null ? "" : typeof p.createdAt === "number" ? new Date(p.createdAt).toISOString() : p.createdAt,
    boletim: emVigor.get(`${p.id}|boletim`) ?? "",
    contato_apolus: emVigor.get(`${p.id}|contato_apolus`) ?? "",
  }));
  return filtro ? contas.filter((c) => c[filtro] !== "") : contas;
}

const csv = (valor: string): string => (/[",\n]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor);

export function emCsv(contas: readonly Conta[]): string {
  const linhas = ["email,nome,email_confirmado,cadastro,boletim_aceito_em,contato_apolus_aceito_em"];
  for (const c of contas) {
    linhas.push([c.email, c.nome, c.emailConfirmado ? "sim" : "não", c.cadastro, c.boletim, c.contato_apolus].map(csv).join(","));
  }
  return linhas.join("\n");
}

if (import.meta.main) {
  const banco = new Database(process.env.CONTA_BANCO?.trim() || "./conta.sqlite", { readonly: true });
  try {
    const filtro = process.argv.includes("--contato") ? "contato_apolus" : process.argv.includes("--boletim") ? "boletim" : undefined;
    console.log(emCsv(listarContas(banco, filtro)));
  } finally {
    banco.close();
  }
}
