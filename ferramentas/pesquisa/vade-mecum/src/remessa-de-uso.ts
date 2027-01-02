/**
 * Remessa do uso por conta ao serviço de conta.
 *
 * A soma diária (telemetria.ts) só sai no registro na virada do dia. A página da conta
 * mostra à pessoa quanto ela usou, e para isso o serviço de conta precisa da contagem
 * dela: o conector junta, por conta, dia, ferramenta e programa, quantas chamadas houve,
 * e entrega em lote a cada poucos minutos e ao parar.
 *
 * Só viaja o que a soma diária já guarda: o identificador da conta, o dia, o nome da
 * ferramenta no catálogo e o programa. Nunca o termo pesquisado, nem a hora de cada busca.
 *
 * O destino é o serviço de conta na própria máquina. Se ele não responde, a busca não
 * falha nem espera: a remessa fica guardada para a próxima tentativa, até um teto.
 *
 * Cada lote leva um identificador, e o lote que não foi entregue é repetido igual, com o
 * mesmo identificador: se o serviço de conta gravou e a resposta se perdeu, a repetição
 * não soma de novo.
 *
 * Limite conhecido: a fila vive na memória. O que estava pendente se perde se o conector
 * parar com o serviço de conta fora do ar, ou cair sem aviso (até dois minutos de
 * contagem). O que é descartado por fila cheia sai no registro.
 */

export interface LinhaDeUso {
  readonly conta: string;
  readonly dia: string;
  readonly ferramenta: string;
  readonly programa: string;
  readonly chamadas: number;
}

/** Teto de linhas guardadas à espera de entrega. Acima dele, as novas não entram. */
export const MAX_LINHAS_PENDENTES = 20_000;
const INTERVALO_MS = 2 * 60 * 1000;
// Menor que o prazo de parada do conector (4 s), para a última entrega caber nele.
const PRAZO_MS = 3000;

/** Teto de lotes à espera de nova tentativa. Acima dele, os mais novos se juntam num só. */
const MAX_LOTES_EM_ESPERA = 30;

interface Lote {
  readonly id: string;
  readonly linhas: LinhaDeUso[];
}

type Buscar = (endereco: string, init: RequestInit) => Promise<{ ok: boolean; json?: () => Promise<unknown> }>;

/** Teto de contas apagadas lembradas de uma vez. */
const MAX_APAGADAS = 10_000;
/** Por quanto tempo uma conta apagada é lembrada: a vida do token de acesso (uma hora) e uma folga. */
const VALIDADE_DA_APAGADA_MS = 65 * 60 * 1000;
/** Cabeçalho com o segredo que só o conector e o serviço de conta conhecem. */
export const CABECALHO_INTERNO = "x-aa-interno";

export class RemessaDeUso {
  private readonly pendentes = new Map<string, LinhaDeUso>();
  /** Lotes que saíram e não foram confirmados: voltam iguais, na ordem, antes de qualquer lote novo. */
  private readonly emEspera: Lote[] = [];
  private descartadas = 0;
  private enviando: Promise<boolean> | null = null;
  /**
   * Contas que o serviço de conta disse não existirem mais, com a hora em que a lembrança
   * vence. O token de acesso é conferido pela assinatura, sem consulta, e por isso
   * continuaria valendo até uma hora depois de a pessoa apagar a conta. O serviço de conta
   * devolve, a cada remessa, as contas apagadas na última hora e as do lote que não
   * existem; o conector recusa o token delas até o token vencer sozinho.
   */
  private readonly apagadas = new Map<string, number>();

  constructor(
    private readonly destino: string,
    private readonly buscar: Buscar = (endereco, init) => fetch(endereco, init),
    private readonly maxLinhas: number = MAX_LINHAS_PENDENTES,
    private readonly segredo: string = "",
    private readonly agora: () => number = Date.now,
  ) {}

  get quantas(): number {
    return this.pendentes.size + this.emEspera.reduce((soma, lote) => soma + lote.linhas.length, 0);
  }

  apagada(conta: string): boolean {
    const vence = this.apagadas.get(conta);
    if (vence === undefined) return false;
    if (vence > this.agora()) return true;
    this.apagadas.delete(conta);
    return false;
  }

  private lembrarApagadas(contas: unknown): void {
    if (!Array.isArray(contas)) return;
    const agora = this.agora();
    if (this.apagadas.size >= MAX_APAGADAS) {
      for (const [conta, vence] of this.apagadas) if (vence <= agora) this.apagadas.delete(conta);
    }
    for (const conta of contas) {
      if (typeof conta !== "string") continue;
      if (!this.apagadas.has(conta) && this.apagadas.size >= MAX_APAGADAS) continue;
      this.apagadas.set(conta, agora + VALIDADE_DA_APAGADA_MS);
    }
  }

  /** Entrega até esvaziar, para a parada do conector: o que chegou durante um envio também vai. */
  async esvaziar(): Promise<void> {
    for (let volta = 0; volta < 3 && (this.enviando || this.quantas > 0); volta += 1) {
      if (!(await this.enviar())) return;
    }
  }

  anotar(conta: string, dia: string, ferramenta: string, programa: string): void {
    const chave = JSON.stringify([conta, dia, ferramenta, programa]);
    const atual = this.pendentes.get(chave);
    if (!atual && this.quantas >= this.maxLinhas) {
      // Fila cheia (serviço de conta fora do ar há muito tempo): a chamada não é contada,
      // e a quantidade sai no registro na próxima entrega.
      this.descartadas += 1;
      return;
    }
    this.pendentes.set(chave, { conta, dia, ferramenta, programa, chamadas: (atual?.chamadas ?? 0) + 1 });
  }

  /**
   * Entrega o que está pendente. Devolve se a entrega deu certo; nunca lança.
   * `mesmoVazia` faz o pedido sem linhas: é como o conector pergunta, de tempos em tempos
   * e ao subir, quais contas foram apagadas.
   */
  enviar(mesmoVazia = false): Promise<boolean> {
    if (this.enviando) return this.enviando;
    if (this.quantas === 0 && !mesmoVazia) return Promise.resolve(true);
    this.enviando = this.entregar().finally(() => {
      this.enviando = null;
    });
    return this.enviando;
  }

  private async entregar(): Promise<boolean> {
    // O que está pendente vira um lote com identificador próprio e entra no fim da fila de
    // espera. O que chegar durante a entrega fica para o lote seguinte.
    if (this.pendentes.size > 0 || this.emEspera.length === 0) {
      this.emEspera.push({ id: crypto.randomUUID(), linhas: [...this.pendentes.values()] });
      this.pendentes.clear();
    }
    if (this.descartadas > 0) {
      console.log(JSON.stringify({ evento: "uso_descartado", ts: new Date().toISOString(), chamadas: this.descartadas, motivo: "fila cheia" }));
      this.descartadas = 0;
    }
    while (this.emEspera.length > 0) {
      const lote = this.emEspera[0]!;
      if (!(await this.entregarLote(lote))) {
        this.juntarExcesso();
        return false;
      }
      this.emEspera.shift();
    }
    return true;
  }

  private async entregarLote(lote: Lote): Promise<boolean> {
    try {
      const resposta = await this.buscar(this.destino, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.segredo ? { [CABECALHO_INTERNO]: this.segredo } : {}) },
        body: JSON.stringify({ lote: lote.id, linhas: lote.linhas }),
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      if (!resposta.ok) return false;
      const dados = (await resposta.json?.().catch(() => null)) as
        | { desconhecidas?: unknown; apagadas?: unknown; recusadas?: unknown }
        | null
        | undefined;
      this.lembrarApagadas(dados?.desconhecidas);
      this.lembrarApagadas(dados?.apagadas);
      if (typeof dados?.recusadas === "number" && dados.recusadas > 0) {
        console.log(JSON.stringify({ evento: "uso_recusado", ts: new Date().toISOString(), linhas: dados.recusadas, lote: lote.id }));
      }
      return true;
    } catch {
      // Serviço de conta fora do ar ou lento: o lote fica na espera, com o mesmo identificador.
      return false;
    }
  }

  /**
   * Serviço de conta fora do ar por muito tempo: em vez de crescer sem fim, os lotes mais
   * novos se juntam num só, com identificador novo. O primeiro fica intacto, porque é o
   * único que pode já ter sido gravado do outro lado.
   */
  private juntarExcesso(): void {
    if (this.emEspera.length <= MAX_LOTES_EM_ESPERA) return;
    const juntas = new Map<string, LinhaDeUso>();
    for (const lote of this.emEspera.splice(1)) {
      for (const linha of lote.linhas) {
        const chave = JSON.stringify([linha.conta, linha.dia, linha.ferramenta, linha.programa]);
        const atual = juntas.get(chave);
        juntas.set(chave, { ...linha, chamadas: linha.chamadas + (atual?.chamadas ?? 0) });
      }
    }
    this.emEspera.push({ id: crypto.randomUUID(), linhas: [...juntas.values()] });
  }
}

const LOCAIS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Endereço da remessa. `AUTH_USO` manda; sem ela, vale o serviço de conta de onde o
 * conector já lê as chaves (`AUTH_JWKS`), desde que esteja nesta máquina. A contagem de
 * uma pessoa não sai para a rede: endereço que não é local desliga a remessa.
 */
export function destinoDaRemessa(env: Record<string, string | undefined> = process.env): string | null {
  if (!env.AUTH_EMISSOR?.trim()) return null;
  const informado = env.AUTH_USO?.trim();
  const base = informado || env.AUTH_JWKS?.trim();
  if (!base || !URL.canParse(base)) return null;
  const endereco = new URL(base);
  if (!LOCAIS.has(endereco.hostname)) return null;
  return informado ? endereco.toString() : new URL("/interno/uso", endereco).toString();
}

const destino = destinoDaRemessa();
export const remessa: RemessaDeUso | null = destino
  ? new RemessaDeUso(destino, undefined, undefined, process.env.AA_SEGREDO_INTERNO?.trim() ?? "")
  : null;

let ligada = false;
/** Entrega de tempos em tempos. Chamada uma vez, pelo servidor HTTP. */
export function ligarRemessa(): void {
  if (ligada || !remessa) return;
  ligada = true;
  // A primeira pergunta sai já na subida: um conector que reiniciou volta a saber, em
  // instantes, quais contas foram apagadas na última hora.
  void remessa.enviar(true);
  setInterval(() => void remessa.enviar(true), INTERVALO_MS).unref();
}
