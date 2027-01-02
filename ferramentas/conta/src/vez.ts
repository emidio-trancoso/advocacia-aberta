/**
 * Vez entre a emissão de tokens e o que a desfaz (desconectar um assistente, apagar a conta).
 *
 * A biblioteca emite em passos separados por esperas: consome o código de autorização, e só
 * depois grava o token de renovação — sem conferir de novo se a autorização ainda existe.
 * Um "desconectar" que caísse nesse intervalo apagaria tudo, responderia que deu certo, e a
 * emissão pendente gravaria em seguida um token de renovação novo: o assistente seguiria
 * renovando o acesso depois de desconectado.
 *
 * Aqui as duas coisas não se cruzam: quem desfaz espera as emissões em curso terminarem, e
 * emissão nova espera quem está desfazendo. O serviço é um processo só, então a vez mora
 * na memória.
 */
export class Vez {
  private emCurso = 0;
  private desfazendo = 0;
  private fila: Promise<void> = Promise.resolve();
  private aoEsvaziar: Array<() => void> = [];

  /** Roda uma emissão. Se alguém está desfazendo, espera acabar antes de começar. */
  async emitir<T>(emissao: () => Promise<T>): Promise<T> {
    // Sem ninguém desfazendo, começa na hora (e já conta como em curso). Depois de esperar,
    // confere de novo: outro pedido de desfazer pode ter entrado na fila.
    while (this.desfazendo > 0) await this.fila;
    this.emCurso += 1;
    try {
      return await emissao();
    } finally {
      this.emCurso -= 1;
      if (this.emCurso === 0) for (const avisar of this.aoEsvaziar.splice(0)) avisar();
    }
  }

  /**
   * Roda `desfazer` sem nenhuma emissão em curso. Devolve `null`, sem rodar, se as emissões
   * em curso não terminarem no prazo: melhor pedir à pessoa que tente de novo do que dizer
   * que desconectou e deixar a janela aberta.
   */
  async desfazer<T>(desfazer: () => T | Promise<T>, prazoMs = 5000): Promise<{ valor: T } | null> {
    const anterior = this.fila;
    this.desfazendo += 1;
    let liberar!: () => void;
    this.fila = new Promise<void>((resolve) => (liberar = resolve));
    try {
      await anterior;
      if (this.emCurso > 0) {
        const esvaziou = await new Promise<boolean>((resolve) => {
          const relogio = setTimeout(() => resolve(false), prazoMs);
          this.aoEsvaziar.push(() => {
            clearTimeout(relogio);
            resolve(true);
          });
        });
        if (!esvaziou) return null;
      }
      return { valor: await desfazer() };
    } finally {
      this.desfazendo -= 1;
      liberar();
    }
  }
}
