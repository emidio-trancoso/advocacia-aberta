/**
 * Limpeza do que ninguém mais usa: roda na subida e depois uma vez por dia, dentro do
 * próprio processo.
 *
 * Sai:
 *
 * - token de acesso e token de renovação vencidos;
 * - pendência vencida na tabela de verificação (código de entrada, código de autorização);
 * - sessão vencida há mais de um dia;
 * - registro de assistente com mais de 30 dias que ninguém usa. Cada assistente que se
 *   apresenta cria um registro, sem login; a maior parte nunca chega a conectar ninguém.
 * - resumo de e-mail exportado e retirada pendente com mais de 180 dias (ver retirada.ts).
 *
 * Registro em uso nunca sai: basta uma autorização, um token de renovação, um token de
 * acesso ou um código pendente de qualquer pessoa. Registro sem data de criação ou com
 * dono também fica.
 *
 * As datas são as que a biblioteca de login grava (texto ISO); por garantia, a comparação
 * aceita também o número em milissegundos.
 */

import type { Database } from "bun:sqlite";
import { limparRetiradas } from "./retirada";
import type { Vez } from "./vez";

const DIA_MS = 86_400_000;
/** Idade mínima de um registro de assistente sem uso para sair. */
export const IDADE_DO_REGISTRO_MS = 30 * DIA_MS;
/** Sessão vencida ainda fica este tempo, para quem volta logo depois ver "a sessão acabou" e não um erro. */
export const FOLGA_DA_SESSAO_MS = DIA_MS;

export interface Limpeza {
  /** Registros de assistente sem uso. */
  readonly registros: number;
  readonly sessoes: number;
  /** Linhas vencidas da tabela de verificação. */
  readonly pendencias: number;
  readonly acessos: number;
  readonly renovacoes: number;
  /** Resumos de e-mail exportado que passaram do prazo. */
  readonly resumos: number;
  /** Retiradas pendentes que passaram do prazo. */
  readonly retiradas: number;
}

/** A coluna de data em milissegundos, venha ela como texto ISO ou como número. Sem data, dá NULL, e a linha fica. */
const ms = (coluna: string) =>
  `(CASE WHEN typeof(${coluna}) IN ('integer', 'real') THEN ${coluna} ELSE CAST(strftime('%s', ${coluna}) AS INTEGER) * 1000 END)`;

/** Os programas com código de autorização ainda não trocado, de qualquer pessoa. */
function comCodigoPendente(banco: Database): Set<string> {
  const programas = new Set<string>();
  const linhas = banco.query<{ value: string }, []>(`SELECT value FROM verification WHERE instr(value, '"authorization_code"') > 0`).all();
  for (const { value } of linhas) {
    try {
      const valor = JSON.parse(value) as { type?: unknown; query?: { client_id?: unknown } } | null;
      if (valor?.type === "authorization_code" && typeof valor.query?.client_id === "string") programas.add(valor.query.client_id);
    } catch {
      // Valor que não é JSON não é código de autorização.
    }
  }
  return programas;
}

export function limpar(banco: Database, agora: number = Date.now()): Limpeza {
  const feito = { registros: 0, sessoes: 0, pendencias: 0, acessos: 0, renovacoes: 0, resumos: 0, retiradas: 0 };
  banco.transaction(() => {
    // O token de acesso sai antes do de renovação, de que ele depende.
    feito.acessos = banco.run(`DELETE FROM oauthAccessToken WHERE ${ms("expiresAt")} < ?`, [agora]).changes;
    feito.renovacoes = banco.run(`DELETE FROM oauthRefreshToken WHERE ${ms("expiresAt")} < ?`, [agora]).changes;
    feito.pendencias = banco.run(`DELETE FROM verification WHERE ${ms("expiresAt")} < ?`, [agora]).changes;
    feito.sessoes = banco.run(`DELETE FROM session WHERE ${ms("expiresAt")} < ?`, [agora - FOLGA_DA_SESSAO_MS]).changes;

    // Depois do que venceu ter saído, "em uso" é ter algo que ainda vale.
    const pendentes = comCodigoPendente(banco);
    const candidatos = banco
      .query<{ clientId: string }, [number]>(
        `SELECT k.clientId FROM oauthClient k
          WHERE k.userId IS NULL AND ${ms("k.createdAt")} < ?
            AND NOT EXISTS (SELECT 1 FROM oauthConsent c WHERE c.clientId = k.clientId)
            AND NOT EXISTS (SELECT 1 FROM oauthRefreshToken r WHERE r.clientId = k.clientId)
            AND NOT EXISTS (SELECT 1 FROM oauthAccessToken a WHERE a.clientId = k.clientId)`,
      )
      .all(agora - IDADE_DO_REGISTRO_MS);
    for (const { clientId } of candidatos) {
      if (pendentes.has(clientId)) continue;
      // O vínculo do registro com o endereço do MCP sai junto, mesmo sem as chaves estrangeiras ligadas.
      banco.run("DELETE FROM oauthClientResource WHERE clientId = ?", [clientId]);
      feito.registros += banco.run("DELETE FROM oauthClient WHERE clientId = ?", [clientId]).changes;
    }
    Object.assign(feito, limparRetiradas(banco, agora));
  })();
  return feito;
}

export interface OpcoesDaLimpeza {
  readonly intervaloMs?: number;
  /** Espera para tentar de novo quando havia emissão de token em curso. */
  readonly novaTentativaMs?: number;
  /** Quanto esperar pela vez antes de adiar. */
  readonly prazoMs?: number;
  readonly registrar?: (linha: string) => void;
}

/**
 * Roda a limpeza agora e, depois, a cada intervalo (um dia). Ela pega a vez como quem
 * desfaz (ver vez.ts): não começa no meio de uma emissão de token, e emissão nova espera
 * a limpeza acabar. Se a vez não vier no prazo, tenta de novo pouco depois. Falha na
 * limpeza vai para o registro e não derruba o serviço.
 */
export function agendarLimpeza(vez: Vez, banco: Database, opcoes: OpcoesDaLimpeza = {}): { parar(): void; primeira: Promise<void> } {
  const intervaloMs = opcoes.intervaloMs ?? DIA_MS;
  const novaTentativaMs = opcoes.novaTentativaMs ?? 60_000;
  const registrar = opcoes.registrar ?? ((linha: string) => console.log(linha));
  let relogio: ReturnType<typeof setTimeout> | null = null;
  let parado = false;

  const marcar = (espera: number) => {
    if (parado) return;
    relogio = setTimeout(() => void rodar(), espera);
    // O relógio da limpeza não segura o processo aberto.
    (relogio as { unref?: () => void }).unref?.();
  };

  async function rodar(): Promise<void> {
    let proxima = intervaloMs;
    try {
      const feito = await vez.desfazer(() => limpar(banco), opcoes.prazoMs);
      if (feito) registrar(JSON.stringify({ evento: "limpeza", ts: new Date().toISOString(), ...feito.valor }));
      else {
        registrar(JSON.stringify({ evento: "limpeza_adiada", ts: new Date().toISOString() }));
        proxima = novaTentativaMs;
      }
    } catch {
      // Sem o texto do erro: ele pode trazer o conteúdo de uma linha do banco.
      registrar(JSON.stringify({ evento: "limpeza_falhou", ts: new Date().toISOString() }));
    }
    marcar(proxima);
  }

  const primeira = rodar();
  return {
    primeira,
    parar() {
      parado = true;
      if (relogio) clearTimeout(relogio);
    },
  };
}
