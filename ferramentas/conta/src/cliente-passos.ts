/**
 * As decisões do código das telas (cliente.ts) que não dependem da página: o que vai no
 * pedido, o que cada resposta do servidor significa e em que ordem as coisas acontecem.
 * Ficam aqui, sem tocar em `document`, para poderem ser testadas fora do navegador. Aqui
 * não mora frase: as frases vêm da página.
 */

/** Uma caixa de aceite como está na tela. */
export interface CaixaDeAceite {
  readonly finalidade: string;
  /** Como está agora. */
  readonly marcado: boolean;
  /** Como o servidor mandou na página (ou como ficou no último salvamento que deu certo). */
  readonly daPagina: boolean;
  /** Se a pessoa mexeu nesta caixa, nesta aba, desde então. */
  readonly tocado: boolean;
}

/**
 * O corpo de POST /aceites: a versão do texto que está na tela e só os aceites em que a
 * pessoa mexeu e deixou diferentes do que a página trouxe. A tela inteira não vai: uma aba
 * aberta há tempo mostra um estado velho, e reenviá-lo religaria o que a pessoa desligou
 * em outra aba.
 */
export function corpoDosAceites(versao: string | undefined, caixas: readonly CaixaDeAceite[]): Record<string, string | boolean> {
  const corpo: Record<string, string | boolean> = {};
  if (versao) corpo.versao = versao;
  for (const caixa of caixas) {
    if (caixa.tocado && caixa.marcado !== caixa.daPagina) corpo[caixa.finalidade] = caixa.marcado;
  }
  return corpo;
}

export type Gravacao = "ok" | "sem-sessao" | "texto-mudou" | "falha";

/** O que a resposta de POST /aceites quer dizer. 0 é pedido que não chegou. */
export function resultadoDaGravacao(status: number): Gravacao {
  if (status === 401) return "sem-sessao";
  // O texto dos aceites mudou desde que a página abriu: a tela recarrega para a pessoa ler o atual.
  if (status === 409) return "texto-mudou";
  return status >= 200 && status < 300 ? "ok" : "falha";
}

export type Apagamento = "apagada" | "login-antigo" | "email" | "sem-sessao" | "falha";

/** O que a resposta de POST /conta/apagar quer dizer. `erro` é o campo de mesmo nome do corpo. */
export function resultadoDeApagar(status: number, erro?: unknown): Apagamento {
  // 404: a conta já tinha sido apagada em outra aba. O resultado para a pessoa é o mesmo.
  if (status === 200 || status === 404) return "apagada";
  if (status === 403 && erro === "login antigo") return "login-antigo";
  if (status === 400) return "email";
  if (status === 401) return "sem-sessao";
  return "falha";
}

/**
 * Deixa passar um pedido por vez: enquanto um está em curso, outro clique não dispara o
 * segundo. `mudou` é chamado ao começar e ao terminar, para a tela ligar e desligar o botão.
 */
export class UmPorVez {
  private rodando = false;
  constructor(private readonly mudou: (emCurso: boolean) => void = () => {}) {}

  get emCurso(): boolean {
    return this.rodando;
  }

  /** Devolve `false`, sem rodar, se já há um pedido em curso. */
  async rodar(acao: () => Promise<void>): Promise<boolean> {
    if (this.rodando) return false;
    this.rodando = true;
    this.mudou(true);
    try {
      await acao();
    } finally {
      this.rodando = false;
      this.mudou(false);
    }
    return true;
  }
}

/**
 * Sair: tenta encerrar a sessão e leva para a tela de entrar de qualquer jeito. Se a saída
 * falhar, lançar erro ou não responder no prazo (rede caída), a pessoa não fica parada
 * numa tela que não responde.
 */
export async function sairDaConta(tentar: () => Promise<unknown>, ir: (para: string) => void, prazoMs = 8000): Promise<void> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(tentar),
      new Promise<void>((resolve) => {
        relogio = setTimeout(resolve, prazoMs);
      }),
    ]);
  } catch {
    // Falhou: segue para a tela de entrar assim mesmo.
  } finally {
    if (relogio) clearTimeout(relogio);
  }
  ir("/entrar");
}
