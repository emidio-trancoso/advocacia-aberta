/**
 * Relatório de uso por conta: quem usa o conector, e quanto.
 *
 * O conector soma as chamadas por dia e por conta, e escreve só o identificador da conta
 * ("conta:<id>"), nunca o e-mail (ver ferramentas/pesquisa/vade-mecum/src/telemetria.ts).
 * O e-mail mora aqui, no serviço de conta. Este programa junta os dois, na própria máquina,
 * e não grava nada: lê o registro do conector pela entrada e o banco da conta só para leitura.
 *
 *   sudo journalctl -u vade-mecum-mcp -o cat --since "-30 days" \
 *     | sudo CONTA_BANCO=/var/lib/advocacia-conta/conta.sqlite bun run src/relatorio-de-uso.ts
 *
 *   --csv     uma linha por conta, dia e ferramenta, para abrir em planilha
 *
 * A soma de um dia só entra no registro na virada do dia ou quando o conector para: o dia
 * de hoje aparece amanhã. Chamadas de quem não entrou com a conta ficam numa linha só.
 */

import { Database } from "bun:sqlite";

export interface LinhaDeUso {
  readonly dia: string;
  readonly tool: string;
  readonly ator?: string;
  readonly chamadas: number;
}

export interface UsoDaConta {
  readonly conta: string;
  readonly email: string;
  readonly nome: string;
  chamadas: number;
  dias: Set<string>;
  primeiroDia: string;
  ultimoDia: string;
  porFerramenta: Map<string, number>;
}

/** As linhas `uso_diario` do registro do conector. O resto do registro é ignorado. */
export function lerLinhas(texto: string): LinhaDeUso[] {
  const linhas: LinhaDeUso[] = [];
  for (const bruta of texto.split("\n")) {
    const inicio = bruta.indexOf('{"evento":"uso_diario"');
    if (inicio < 0) continue;
    try {
      const o = JSON.parse(bruta.slice(inicio)) as Record<string, unknown>;
      if (typeof o.dia !== "string" || typeof o.tool !== "string" || typeof o.chamadas !== "number") continue;
      if (o.chamadas <= 0) continue; // linha só de bloqueio pelo limite
      linhas.push({ dia: o.dia, tool: o.tool, ator: typeof o.ator === "string" ? o.ator : undefined, chamadas: o.chamadas });
    } catch {
      // linha cortada pelo registro: fica de fora
    }
  }
  return linhas;
}

const SEM_CONTA = "(sem conta)";

/** Soma as linhas por conta. `pessoas` traduz o identificador da conta em e-mail e nome. */
export function somarPorConta(
  linhas: readonly LinhaDeUso[],
  pessoas: ReadonlyMap<string, { email: string; nome: string }>,
): UsoDaConta[] {
  const porConta = new Map<string, UsoDaConta>();
  for (const l of linhas) {
    const conta = l.ator?.startsWith("conta:") ? l.ator.slice(6) : SEM_CONTA;
    let uso = porConta.get(conta);
    if (!uso) {
      const pessoa = pessoas.get(conta);
      uso = {
        conta,
        email: conta === SEM_CONTA ? SEM_CONTA : (pessoa?.email ?? "(conta apagada)"),
        nome: pessoa?.nome ?? "",
        chamadas: 0,
        dias: new Set(),
        primeiroDia: l.dia,
        ultimoDia: l.dia,
        porFerramenta: new Map(),
      };
      porConta.set(conta, uso);
    }
    uso.chamadas += l.chamadas;
    uso.dias.add(l.dia);
    if (l.dia < uso.primeiroDia) uso.primeiroDia = l.dia;
    if (l.dia > uso.ultimoDia) uso.ultimoDia = l.dia;
    uso.porFerramenta.set(l.tool, (uso.porFerramenta.get(l.tool) ?? 0) + l.chamadas);
  }
  return [...porConta.values()].sort((a, b) => b.chamadas - a.chamadas);
}

function lerPessoas(caminho: string): Map<string, { email: string; nome: string }> {
  const banco = new Database(caminho, { readonly: true });
  try {
    const linhas = banco.query<{ id: string; email: string; name: string | null }, []>("SELECT id, email, name FROM user").all();
    return new Map(linhas.map((l) => [l.id, { email: l.email, nome: l.name ?? "" }]));
  } finally {
    banco.close();
  }
}

const csv = (valor: string | number): string => {
  const texto = String(valor);
  return /[",\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
};

if (import.meta.main) {
  const caminho = process.env.CONTA_BANCO?.trim() || "./conta.sqlite";
  const linhas = lerLinhas(await Bun.stdin.text());
  const pessoas = lerPessoas(caminho);

  if (process.argv.includes("--csv")) {
    console.log("dia,email,nome,ferramenta,chamadas");
    for (const l of linhas) {
      const conta = l.ator?.startsWith("conta:") ? l.ator.slice(6) : SEM_CONTA;
      const pessoa = pessoas.get(conta);
      const email = conta === SEM_CONTA ? SEM_CONTA : (pessoa?.email ?? "(conta apagada)");
      console.log([l.dia, email, pessoa?.nome ?? "", l.tool, l.chamadas].map(csv).join(","));
    }
  } else {
    const usos = somarPorConta(linhas, pessoas);
    const comUso = new Set(usos.map((u) => u.conta));
    console.log(`Contas cadastradas: ${pessoas.size}. Com uso no período lido: ${usos.filter((u) => u.conta !== SEM_CONTA).length}.\n`);
    for (const u of usos) {
      const ferramentas = [...u.porFerramenta].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(", ");
      console.log(`${u.email}${u.nome ? ` (${u.nome})` : ""}`);
      console.log(`  ${u.chamadas} chamadas em ${u.dias.size} dia(s), de ${u.primeiroDia} a ${u.ultimoDia}`);
      console.log(`  ${ferramentas}\n`);
    }
    const semUso = [...pessoas].filter(([id]) => !comUso.has(id)).map(([, p]) => p.email);
    if (semUso.length) console.log(`Cadastraram e ainda não têm uso somado: ${semUso.join(", ")}`);
  }
}
