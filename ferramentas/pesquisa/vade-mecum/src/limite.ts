/**
 * Limite de taxa do endpoint HTTP: duas contagens por minuto, em memória.
 *
 * A primeira é por ATOR. Por IP, todos os usuários do claude.ai cairiam no mesmo balde,
 * porque chegam pelo mesmo endereço da Anthropic: um usuário pesado consumiria a cota de
 * todos. Quem entrou com a conta é contado pela conta, de qualquer rede e em qualquer
 * programa: trocar de IP ou de assistente não abre cota nova, e duas contas que chegam
 * pelo mesmo endereço não dividem uma cota só. Sem login, quando o cliente identifica o
 * usuário (hoje só o ChatGPT/Codex, pelo X-Openai-Subject), a cota vale por pessoa; nos
 * demais casos a chave é o IP.
 *
 * A segunda é por ORIGEM DE REDE, e só conta quem chega com identificador escrito por quem
 * chama (o cabeçalho da OpenAI): sem ela, trocar o identificador a cada requisição abriria
 * uma cota nova a cada vez, e o limite por ator não limitaria nada. O teto dela é mais
 * alto que o do ator, porque um mesmo endereço da OpenAI pode trazer várias pessoas. A
 * conta não entra nessa contagem: o identificador dela vem de um token conferido, e não
 * dá para inventar um a cada requisição.
 *
 * Um mesmo IP ainda soma as duas cotas se alternar entre mandar e não mandar o
 * identificador: o teto de origem mais a cota do IP sem identificador.
 *
 * Requisição recusada também ocupa lugar na janela da contagem que a recusou: insistir
 * depois de barrado mantém a janela cheia, no ator e no IP.
 *
 * Memória sob ataque, em três travas. Cada chave guarda no máximo o teto mais um
 * instante, os mais recentes: é o que basta para saber se a janela está cheia, e a lista
 * não cresce com a insistência. O teto do IP é conferido antes de a chave do ator existir,
 * então identificador forjado além do teto não cria chave. E o número de chaves tem teto
 * (MAX_CHAVES): com ele cheio, quem já está sendo contado segue sendo atendido e quem
 * precisaria de uma chave nova recebe 429 até as paradas saírem. Sem esse teto, manter
 * atores barrados vivos enquanto se criam outros acumularia chaves sem fim. Chave
 * comprida vira resumo, para um cabeçalho enorme não ocupar memória pelo tamanho.
 */

import { createHash } from "node:crypto";
import type { Ator } from "./identidade.js";

export const JANELA_MS = 60_000;

/**
 * Teto de chaves contadas ao mesmo tempo. No pior caso cada chave de ator guarda 121
 * instantes (com a cota de 120): com as 20 mil chaves cheias, a medida de 30/12/2026 deu
 * 2,42 milhões de instantes em 44 MB de heap, e a limpeza levou de 3,5 a 8 ms num Mac. O
 * tráfego de dezembro de 2026 mantinha algumas centenas de chaves vivas.
 */
export const MAX_CHAVES = 20_000;

export interface Veredito {
  readonly excedeu: boolean;
  /** Qual contagem recusou, para a telemetria saber o que somar. */
  readonly motivo?: "ator" | "origem" | "lotado";
}

export class LimiteDeTaxa {
  private readonly acessos = new Map<string, number[]>();

  constructor(
    private readonly porAtor: number,
    private readonly porOrigem: number,
    private readonly relogio: () => number = relogioQueNaoVolta,
    private readonly maxChaves: number = MAX_CHAVES,
  ) {
    // Teto zero, negativo ou que não é número desmontaria as contas abaixo: com o teto do
    // IP em zero, a recusa pela origem criaria chave antes de o teto de chaves ser visto.
    for (const [nome, valor, minimo] of [
      ["porAtor", porAtor, 1],
      ["porOrigem", porOrigem, 1],
      ["maxChaves", maxChaves, 2],
    ] as const) {
      if (!Number.isInteger(valor) || valor < minimo) {
        throw new RangeError(`LimiteDeTaxa: ${nome} precisa ser inteiro a partir de ${minimo}, veio ${valor}`);
      }
    }
  }

  private ultimaLimpeza = Number.NEGATIVE_INFINITY;

  /** Conta a requisição e diz se ela passa. */
  conferir(ator: Ator, ip: string): Veredito {
    const agora = this.relogio();
    // Quem não manda identificador já tem o IP como chave do ator: contar de novo seria
    // a mesma janela com outro nome. E a conta não se forja: o teto do IP é para o
    // identificador que quem chama escreve.
    const origem = ator.origem === "openai-subject" ? chaveCurta(`origem:${ip}`) : undefined;

    // Teto do IP já cheio: recusa antes de criar a chave do ator. Com o teto a partir de
    // 1, janela cheia quer dizer que a chave do IP já existe, e a recusa não cria chave.
    if (origem && this.vivos(origem, agora).length >= this.porOrigem) {
      this.contar(origem, agora, this.porOrigem);
      return { excedeu: true, motivo: "origem" };
    }
    const chaveAtor = chaveCurta(ator.chave);
    // Teto de chaves: só quem precisaria de chave nova é recusado. A conta é refeita
    // depois da limpeza, que pode ter levado a chave do IP junto com as paradas.
    const novas = () => (this.acessos.has(chaveAtor) ? 0 : 1) + (origem && !this.acessos.has(origem) ? 1 : 0);
    if (this.acessos.size + novas() > this.maxChaves) {
      if (agora - this.ultimaLimpeza >= 1000) this.limpar();
      if (this.acessos.size + novas() > this.maxChaves) return { excedeu: true, motivo: "lotado" };
    }
    // Quem estoura a própria cota não gasta o teto do IP, que é de todos que chegam por ele.
    if (this.contar(chaveAtor, agora, this.porAtor) > this.porAtor) {
      return { excedeu: true, motivo: "ator" };
    }
    if (origem) this.contar(origem, agora, this.porOrigem);
    return { excedeu: false };
  }

  /**
   * Esquece as chaves sem requisição na última janela. Olha só o instante mais recente de
   * cada chave, o último da lista: o custo é o número de chaves, sem percorrer nem copiar
   * os instantes. Os vencidos de uma chave viva saem na próxima requisição dela.
   */
  limpar(): void {
    const agora = this.relogio();
    this.ultimaLimpeza = agora;
    for (const [chave, historico] of this.acessos) {
      const ultimo = historico[historico.length - 1];
      if (ultimo === undefined || agora - ultimo >= JANELA_MS) this.acessos.delete(chave);
    }
  }

  /** Quantas chaves estão sendo contadas agora. */
  get chaves(): number {
    return this.acessos.size;
  }

  /** Quantos instantes estão guardados, somando todas as chaves. */
  get instantes(): number {
    let total = 0;
    for (const historico of this.acessos.values()) total += historico.length;
    return total;
  }

  private vivos(chave: string, agora: number): number[] {
    return (this.acessos.get(chave) ?? []).filter((t) => agora - t < JANELA_MS);
  }

  /** Registra a requisição e devolve quantas há na janela, guardando no máximo teto + 1. */
  private contar(chave: string, agora: number, teto: number): number {
    const historico = this.vivos(chave, agora);
    historico.push(agora);
    // Os teto + 1 mais recentes dizem tudo: se todos cabem na janela, ela está cheia.
    if (historico.length > teto + 1) historico.splice(0, historico.length - (teto + 1));
    this.acessos.set(chave, historico);
    return historico.length;
  }
}

/**
 * Milissegundos desde que o processo subiu. O relógio de parede pode ser acertado para
 * trás, e aí instantes já guardados ficariam no futuro: a janela duraria mais do que um
 * minuto e a limpeza, que olha o último da lista, erraria. Este só anda para a frente.
 */
function relogioQueNaoVolta(): number {
  return performance.now();
}

/** Chave comprida vira resumo de tamanho fixo. */
function chaveCurta(chave: string): string {
  if (chave.length <= 128) return chave;
  return `resumo:${createHash("sha256").update(chave).digest("hex")}`;
}
