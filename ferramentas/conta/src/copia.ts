/**
 * Cópia de segurança do banco das contas.
 *
 * O serviço segue no ar enquanto a cópia é feita: o `VACUUM INTO` lê o banco dentro de uma
 * transação de leitura e escreve um arquivo novo e inteiro, já com o que estava só no WAL.
 * Copiar o `.sqlite` com `cp` pegaria o arquivo no meio de uma escrita e deixaria o WAL
 * para trás.
 *
 * A cópia nasce com outro nome (`.parcial`), é aberta e conferida, e só então ganha o nome
 * do dia: quem olha a pasta nunca encontra uma cópia pela metade com nome de cópia boa. As
 * antigas só são apagadas depois de a nova passar na conferência.
 *
 *   bun run src/copia.ts                      copia CONTA_BANCO para COPIA_DESTINO
 *   bun run src/copia.ts conferir <arquivo>   confere uma cópia, sem mexer em nada
 *
 * Ambiente:
 *   CONTA_BANCO    o banco em uso                   (padrão: ./conta.sqlite)
 *   COPIA_DESTINO  pasta das cópias                 (padrão: /var/backups/advocacia-conta)
 *   COPIA_GUARDA   quantos dias de cópia ficam      (padrão: 14)
 *
 * Quem roda isto na máquina é o implantacao/copia-conta.sh, pelo copia-conta.timer.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";

const NOME_DA_COPIA = /^conta-(\d{4}-\d{2}-\d{2})\.sqlite$/;

/** O dia no relógio da máquina, como AAAA-MM-DD. */
export function diaDe(quando: Date): string {
  const dois = (n: number) => String(n).padStart(2, "0");
  return `${quando.getFullYear()}-${dois(quando.getMonth() + 1)}-${dois(quando.getDate())}`;
}

/**
 * Abre a cópia e confere que ela serve para restaurar: o SQLite não acha defeito nela e a
 * tabela das contas está lá. Lança erro dizendo o que faltou.
 */
export function conferirCopia(arquivo: string): void {
  if (!existsSync(arquivo)) throw new Error(`a cópia não existe: ${arquivo}`);
  const copia = new Database(arquivo, { readonly: true });
  try {
    const exame = copia.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
    if (exame.length !== 1 || exame[0]?.integrity_check !== "ok") {
      throw new Error(`a cópia não passou no exame do SQLite: ${exame.map((l) => l.integrity_check).join("; ")}`);
    }
    const tabela = copia.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user'").get();
    if (!tabela) throw new Error("a cópia não tem a tabela das contas (user)");
  } finally {
    copia.close();
  }
}

/** Apaga as cópias mais velhas que a guarda. Só toca em arquivo com nome de cópia. */
export function apagarAntigas(pasta: string, guarda: number, agora: Date = new Date()): string[] {
  const limite = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - (guarda - 1));
  const corte = diaDe(limite);
  const apagadas: string[] = [];
  for (const nome of readdirSync(pasta).sort()) {
    const dia = NOME_DA_COPIA.exec(nome)?.[1];
    if (!dia || dia >= corte) continue;
    rmSync(join(pasta, nome));
    apagadas.push(nome);
  }
  return apagadas;
}

export interface Copia {
  readonly arquivo: string;
  readonly apagadas: readonly string[];
}

/**
 * Copia o banco para `<pasta>/conta-AAAA-MM-DD.sqlite`, confere a cópia e apaga as que
 * passaram da guarda. Rodar duas vezes no mesmo dia troca a cópia do dia pela mais nova.
 */
export function copiarBanco(origem: string, pasta: string, guarda = 14, agora: Date = new Date()): Copia {
  if (!Number.isInteger(guarda) || guarda < 1) throw new Error(`guarda inválida: ${guarda}`);
  if (!existsSync(origem)) throw new Error(`o banco não existe: ${origem}`);
  mkdirSync(pasta, { recursive: true, mode: 0o700 });

  const arquivo = join(pasta, `conta-${diaDe(agora)}.sqlite`);
  const parcial = `${arquivo}.parcial`;
  // Sobra de uma rodada interrompida: o VACUUM INTO se recusa a escrever por cima.
  rmSync(parcial, { force: true });

  try {
    const banco = new Database(origem, { readonly: true });
    try {
      // O nome do arquivo vai como parâmetro: o caminho não entra no texto do comando.
      banco.query("VACUUM INTO ?").run(parcial);
    } finally {
      banco.close();
    }
    chmodSync(parcial, 0o600);
    conferirCopia(parcial);
    renameSync(parcial, arquivo);
  } catch (erro) {
    rmSync(parcial, { force: true });
    throw erro;
  }
  return { arquivo, apagadas: apagarAntigas(pasta, guarda, agora) };
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "conferir") {
      const arquivo = process.argv[3];
      if (!arquivo) throw new Error("uso: bun run src/copia.ts conferir <arquivo>");
      conferirCopia(arquivo);
      console.log(`[copia] ok: ${arquivo} abre, passa no exame do SQLite e tem a tabela das contas.`);
    } else {
      const origem = process.env.CONTA_BANCO?.trim() || "./conta.sqlite";
      const pasta = process.env.COPIA_DESTINO?.trim() || "/var/backups/advocacia-conta";
      const guarda = Number(process.env.COPIA_GUARDA?.trim() || 14);
      const { arquivo, apagadas } = copiarBanco(origem, pasta, guarda);
      console.log(`[copia] ok: ${arquivo}`);
      for (const nome of apagadas) console.log(`[copia] passou da guarda de ${guarda} dias, apagada: ${nome}`);
    }
  } catch (erro) {
    console.error(`[copia] ERRO: ${erro instanceof Error ? erro.message : String(erro)}`);
    process.exit(1);
  }
}
