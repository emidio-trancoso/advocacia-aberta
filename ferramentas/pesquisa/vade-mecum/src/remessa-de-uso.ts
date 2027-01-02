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
const PRAZO_MS = 5000;

type Buscar = (endereco: string, init: RequestInit) => Promise<{ ok: boolean }>;

export class RemessaDeUso {
  private readonly pendentes = new Map<string, LinhaDeUso>();
  private enviando: Promise<boolean> | null = null;

  constructor(
    private readonly destino: string,
    private readonly buscar: Buscar = (endereco, init) => fetch(endereco, init),
    private readonly maxLinhas: number = MAX_LINHAS_PENDENTES,
  ) {}

  get quantas(): number {
    return this.pendentes.size;
  }

  anotar(conta: string, dia: string, ferramenta: string, programa: string): void {
    const chave = JSON.stringify([conta, dia, ferramenta, programa]);
    const atual = this.pendentes.get(chave);
    if (!atual && this.pendentes.size >= this.maxLinhas) return;
    this.pendentes.set(chave, { conta, dia, ferramenta, programa, chamadas: (atual?.chamadas ?? 0) + 1 });
  }

  /** Entrega o que está pendente. Devolve se a entrega deu certo; nunca lança. */
  enviar(): Promise<boolean> {
    if (this.enviando) return this.enviando;
    if (this.pendentes.size === 0) return Promise.resolve(true);
    this.enviando = this.entregar().finally(() => {
      this.enviando = null;
    });
    return this.enviando;
  }

  private async entregar(): Promise<boolean> {
    // O lote sai do mapa antes do pedido: o que chegar durante a entrega entra numa linha
    // nova, e uma falha devolve o lote somando ao que tiver chegado.
    const lote = [...this.pendentes.entries()];
    this.pendentes.clear();
    try {
      const resposta = await this.buscar(this.destino, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ linhas: lote.map(([, linha]) => linha) }),
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      if (resposta.ok) return true;
    } catch {
      // Serviço de conta fora do ar ou lento: o lote volta para a fila.
    }
    for (const [chave, linha] of lote) {
      const atual = this.pendentes.get(chave);
      if (!atual && this.pendentes.size >= this.maxLinhas) continue;
      this.pendentes.set(chave, { ...linha, chamadas: linha.chamadas + (atual?.chamadas ?? 0) });
    }
    return false;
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
export const remessa: RemessaDeUso | null = destino ? new RemessaDeUso(destino) : null;

let ligada = false;
/** Entrega de tempos em tempos. Chamada uma vez, pelo servidor HTTP. */
export function ligarRemessa(): void {
  if (ligada || !remessa) return;
  ligada = true;
  setInterval(() => void remessa.enviar(), INTERVALO_MS).unref();
}
