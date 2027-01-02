/**
 * O que /saude confere a cada chamada: que o banco responde a uma leitura e que as chaves
 * que assinam os tokens existem. São duas leituras de uma linha, baratas o bastante para o
 * monitoramento chamar a toda hora. Quem pergunta recebe só qual das duas falhou, sem o
 * erro de dentro.
 */

import type { Database } from "bun:sqlite";

export type Saude = { readonly ok: true } | { readonly ok: false; readonly motivo: "banco" | "chaves" };

export function conferirSaude(banco: Database): Saude {
  try {
    banco.query("SELECT 1 FROM user LIMIT 1").get();
  } catch {
    return { ok: false, motivo: "banco" };
  }
  try {
    if (!banco.query("SELECT 1 FROM jwks LIMIT 1").get()) return { ok: false, motivo: "chaves" };
  } catch {
    return { ok: false, motivo: "chaves" };
  }
  return { ok: true };
}

export function respostaDeSaude(banco: Database): Response {
  const saude = conferirSaude(banco);
  // O caso bom é conferido, como está, pelos scripts de implantação.
  if (saude.ok) return Response.json({ status: "ok", service: "conta" });
  return Response.json({ status: "falha", motivo: saude.motivo }, { status: 503, headers: { "cache-control": "no-store" } });
}
