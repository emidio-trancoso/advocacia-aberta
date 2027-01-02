/**
 * Limpeza do que ninguém mais usa: roda na subida e depois uma vez por dia, dentro do
 * próprio processo.
 *
 * Sai:
 *
 * - token de acesso e token de renovação vencidos;
 * - pendência vencida na tabela de verificação (código de entrada, código de autorização);
 * - sessão vencida há mais de um dia;
 * - registro de assistente com mais de 30 dias que NUNCA teve autorização de ninguém. Cada
 *   assistente que se apresenta cria um registro, sem login; a maior parte nunca chega a
 *   conectar ninguém;
 * - registro que já foi usado, mas está sem uso nenhum há mais de 180 dias.
 * - resumo de e-mail exportado e retirada pendente com mais de 180 dias (ver retirada.ts).
 *
 * Registro em uso nunca sai: basta uma autorização, um token de renovação, um token de
 * acesso ou um código pendente de qualquer pessoa. Registro sem data de criação ou com
 * dono também fica.
 *
 * Por que "nunca teve" e não "não tem agora": o assistente guarda o registro dele na
 * instalação. Quem desconecta na página da conta (ou apaga a conta) fica sem autorização
 * e sem token, mas o assistente continua com o mesmo registro e o reusa ao reconectar. Se
 * o registro saísse, a reconexão daria "cliente inválido", e só resolveria removendo e
 * adicionando o conector. Por isso fica um rastro mínimo, sem pessoa nenhuma: a tabela
 * `programa_usado`, com o registro e o último instante em que ele foi visto em uso.
 *
 * As datas são as que a biblioteca de login grava (texto ISO); por garantia, a comparação
 * aceita também o número em milissegundos.
 */

import type { Database } from "bun:sqlite";
import { limparRetiradas } from "./retirada";
import type { Vez } from "./vez";

const DIA_MS = 86_400_000;
/** Idade mínima para sair do registro de assistente que nunca foi usado. */
export const IDADE_DO_REGISTRO_MS = 30 * DIA_MS;
/** Tempo sem uso nenhum para sair o registro que já foi usado alguma vez. */
export const DESUSO_DO_REGISTRO_MS = 180 * DIA_MS;
/** Sessão vencida ainda fica este tempo, para quem volta logo depois ver "a sessão acabou" e não um erro. */
export const FOLGA_DA_SESSAO_MS = DIA_MS;

export interface Limpeza {
  /** Registros de assistente que saíram: os nunca usados e os sem uso há muito tempo. */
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

/** As tabelas em que um registro aparece quando alguém o autorizou. */
const TABELAS_DE_USO = ["oauthConsent", "oauthRefreshToken", "oauthAccessToken"] as const;

/** O rastro dos registros que já foram usados: só o registro e um instante, sem pessoa. */
export function prepararRastro(banco: Database): void {
  banco.run("CREATE TABLE IF NOT EXISTS programa_usado (clientId TEXT PRIMARY KEY, quando INTEGER NOT NULL)");
}

/**
 * Anota no rastro todo registro que tem autorização ou token agora. É chamada quando uma
 * autorização é dada, antes de qualquer coisa que a remova (desconectar, apagar a conta,
 * a própria limpeza) e na subida — que é também o que semeia o rastro na primeira vez.
 */
export function marcarProgramasUsados(banco: Database, agora: number = Date.now()): void {
  prepararRastro(banco);
  const existentes = new Set(banco.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
  for (const tabela of TABELAS_DE_USO) {
    if (!existentes.has(tabela)) continue;
    // O "WHERE true" separa o SELECT do ON CONFLICT, como o SQLite pede.
    banco.run(
      `INSERT INTO programa_usado (clientId, quando) SELECT DISTINCT clientId, ?1 FROM ${tabela} WHERE true
         ON CONFLICT (clientId) DO UPDATE SET quando = MAX(quando, excluded.quando)`,
      [agora],
    );
  }
}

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
  // As linhas são contadas antes de sair: o número que o banco devolve depois de um DELETE
  // pode somar as linhas de outras tabelas que a chave estrangeira alterou junto.
  const tirar = (tabela: string, onde: string, valor: number): number => {
    const n = banco.query<{ n: number }, [number]>(`SELECT COUNT(*) AS n FROM ${tabela} WHERE ${onde}`).get(valor)?.n ?? 0;
    if (n > 0) banco.run(`DELETE FROM ${tabela} WHERE ${onde}`, [valor]);
    return n;
  };
  banco.transaction(() => {
    // Antes de tirar o que venceu: quem tem autorização ou token agora fica no rastro.
    marcarProgramasUsados(banco, agora);

    // O token de acesso sai antes do de renovação, de que ele depende.
    feito.acessos = tirar("oauthAccessToken", `${ms("expiresAt")} < ?`, agora);
    feito.renovacoes = tirar("oauthRefreshToken", `${ms("expiresAt")} < ?`, agora);
    feito.pendencias = tirar("verification", `${ms("expiresAt")} < ?`, agora);
    feito.sessoes = tirar("session", `${ms("expiresAt")} < ?`, agora - FOLGA_DA_SESSAO_MS);

    // Depois do que venceu ter saído, "em uso" é ter algo que ainda vale.
    const pendentes = comCodigoPendente(banco);
    const candidatos = banco
      .query<{ clientId: string }, [number, number]>(
        `SELECT k.clientId FROM oauthClient k LEFT JOIN programa_usado u ON u.clientId = k.clientId
          WHERE k.userId IS NULL
            AND ((u.clientId IS NULL AND ${ms("k.createdAt")} < ?1) OR (u.clientId IS NOT NULL AND u.quando < ?2))
            AND NOT EXISTS (SELECT 1 FROM oauthConsent c WHERE c.clientId = k.clientId)
            AND NOT EXISTS (SELECT 1 FROM oauthRefreshToken r WHERE r.clientId = k.clientId)
            AND NOT EXISTS (SELECT 1 FROM oauthAccessToken a WHERE a.clientId = k.clientId)`,
      )
      .all(agora - IDADE_DO_REGISTRO_MS, agora - DESUSO_DO_REGISTRO_MS);
    for (const { clientId } of candidatos) {
      if (pendentes.has(clientId)) continue;
      // O vínculo do registro com o endereço do MCP sai junto, mesmo sem as chaves estrangeiras ligadas.
      banco.run("DELETE FROM oauthClientResource WHERE clientId = ?", [clientId]);
      banco.run("DELETE FROM oauthClient WHERE clientId = ?", [clientId]);
      feito.registros += 1;
    }
    // Rastro de registro que não existe mais não serve para nada.
    banco.run("DELETE FROM programa_usado WHERE clientId NOT IN (SELECT clientId FROM oauthClient)");
    // O que a retirada guarda e passou do prazo, contado do mesmo jeito.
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
