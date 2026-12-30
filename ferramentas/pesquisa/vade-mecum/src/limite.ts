/**
 * Limite de taxa do endpoint HTTP: duas contagens por minuto, em memória.
 *
 * A primeira é por ATOR. Por IP, todos os usuários do claude.ai cairiam no mesmo balde,
 * porque chegam pelo mesmo endereço da Anthropic: um usuário pesado consumiria a cota de
 * todos. Quando o cliente identifica o usuário (hoje só o ChatGPT/Codex, pelo
 * X-Openai-Subject), a cota vale por pessoa; nos demais casos a chave é o IP.
 *
 * A segunda é por ORIGEM DE REDE, e só conta quem chega com identificador. O cabeçalho é
 * escrito por quem chama: sem ela, trocar o identificador a cada requisição abriria uma
 * cota nova a cada vez, e o limite por ator não limitaria nada. O teto dela é mais alto
 * que o do ator, porque um mesmo endereço da OpenAI pode trazer várias pessoas.
 *
 * Um mesmo IP ainda soma as duas cotas se alternar entre mandar e não mandar o
 * identificador: o teto de origem mais a cota do IP sem identificador.
 *
 * Memória sob ataque. Cada chave guarda no máximo o teto mais um instante, os mais
 * recentes: é o que basta para saber se a janela está cheia, e insistir depois de barrado
 * mantém a janela cheia sem fazer a lista crescer. O teto do IP é conferido antes de a
 * chave do ator existir, então identificador forjado além do teto não cria chave. E chave
 * comprida vira resumo, para um cabeçalho enorme não ocupar memória pelo tamanho.
 */

import { createHash } from "node:crypto";
import type { Ator } from "./identidade.js";

export const JANELA_MS = 60_000;

export interface Veredito {
  readonly excedeu: boolean;
  /** Qual contagem recusou, para a telemetria saber o que somar. */
  readonly motivo?: "ator" | "origem";
}

export class LimiteDeTaxa {
  private readonly acessos = new Map<string, number[]>();

  constructor(
    private readonly porAtor: number,
    private readonly porOrigem: number,
    private readonly relogio: () => number = Date.now,
  ) {}

  /** Conta a requisição e diz se ela passa. */
  conferir(ator: Ator, ip: string): Veredito {
    const agora = this.relogio();
    // Quem não manda identificador já tem o IP como chave do ator: contar de novo seria
    // a mesma janela com outro nome.
    const origem = ator.origem !== "ip" ? chaveCurta(`origem:${ip}`) : undefined;

    // Teto do IP já cheio: recusa antes de criar a chave do ator.
    if (origem && this.vivos(origem, agora).length >= this.porOrigem) {
      this.contar(origem, agora, this.porOrigem);
      return { excedeu: true, motivo: "origem" };
    }
    // Quem estoura a própria cota não gasta o teto do IP, que é de todos que chegam por ele.
    if (this.contar(chaveCurta(ator.chave), agora, this.porAtor) > this.porAtor) {
      return { excedeu: true, motivo: "ator" };
    }
    if (origem) this.contar(origem, agora, this.porOrigem);
    return { excedeu: false };
  }

  /** Esquece as chaves sem requisição na última janela. */
  limpar(): void {
    const agora = this.relogio();
    for (const [chave, historico] of this.acessos) {
      const vivos = historico.filter((t) => agora - t < JANELA_MS);
      if (vivos.length === 0) this.acessos.delete(chave);
      else this.acessos.set(chave, vivos);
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

/** Chave comprida vira resumo de tamanho fixo. */
function chaveCurta(chave: string): string {
  if (chave.length <= 128) return chave;
  return `resumo:${createHash("sha256").update(chave).digest("hex")}`;
}
