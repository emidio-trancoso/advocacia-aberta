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
 * As duas contagens andam sempre juntas: a requisição recusada por uma também entra na
 * outra, para insistir não esvaziar nenhuma das janelas.
 */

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
    const excedeuAtor = this.contar(ator.chave, agora) > this.porAtor;
    // Quem não manda identificador já tem o IP como chave do ator: contar de novo seria
    // a mesma janela com outro nome.
    const excedeuOrigem = ator.origem !== "ip" && this.contar(`origem:${ip}`, agora) > this.porOrigem;
    if (excedeuAtor) return { excedeu: true, motivo: "ator" };
    if (excedeuOrigem) return { excedeu: true, motivo: "origem" };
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

  private contar(chave: string, agora: number): number {
    const historico = (this.acessos.get(chave) ?? []).filter((t) => agora - t < JANELA_MS);
    historico.push(agora);
    this.acessos.set(chave, historico);
    return historico.length;
  }
}
