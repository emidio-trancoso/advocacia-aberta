/**
 * Leitura do corpo de um POST com teto de tamanho.
 *
 * `req.json()` lê o que vier, do tamanho que vier, antes de qualquer conferência. Aqui o
 * pedido é recusado pelo tamanho declarado (`Content-Length`) e, como o cabeçalho pode
 * faltar ou mentir, também pelo que de fato foi lido: acima do teto nada mais é guardado.
 */

import { MAX_LINHAS_POR_LOTE } from "./uso";

/** As rotas das telas mandam um punhado de campos: 16 KiB sobram. */
export const TETO_DA_PAGINA = 16 * 1024;

/**
 * Bytes reservados por linha do lote de uso. Uma linha comum tem perto de 130 bytes:
 * `{"conta":"<32>","dia":"AAAA-MM-DD","ferramenta":"buscar_legislacao","programa":"claude.ai","chamadas":3},`.
 * A maior que uso.ts aceita (conta de 64, ferramenta de 40, programa de 60, que é onde ele
 * é cortado, e cinco dígitos de chamadas) fica perto de 240. 320 dá folga para acento
 * (dois bytes em UTF-8) e para escape do JSON.
 */
const BYTES_POR_LINHA = 320;

/**
 * Teto da rota interna de uso: o maior lote que uso.ts aceita (50.000 linhas), na linha
 * mais larga, cabe. 50.000 × 320 = 16.000.000 bytes, pouco menos de 16 MiB. O conector
 * guarda até 20.000 linhas por lote, o que dá uns 2,6 MB no tamanho comum.
 */
export const TETO_DO_USO = MAX_LINHAS_POR_LOTE * BYTES_POR_LINHA + 1024;

export type Corpo = { readonly grande: true } | { readonly grande: false; readonly valor: unknown };

/** Resposta para o corpo acima do teto. */
export const corpoGrande = (): Response =>
  Response.json({ erro: "corpo grande demais" }, { status: 413, headers: { "cache-control": "no-store" } });

/**
 * Lê e joga fora o que falta do corpo, sem guardar. Responder com o corpo pela metade
 * deixa a sobra na conexão, e numa conexão reaproveitada (a do Caddy com este serviço é)
 * ela é tomada pelo começo do pedido seguinte, que sai com 400. O que limita esta leitura
 * é o teto geral do servidor (`maxRequestBodySize`): acima dele o Bun corta o pedido.
 */
async function escoar(leitor: ReadableStreamDefaultReader<Uint8Array> | undefined): Promise<void> {
  if (!leitor) return;
  try {
    while (!(await leitor.read()).done);
  } catch {
    // Pedido cortado pelo servidor ou abandonado por quem mandou: não há mais o que ler.
  }
}

/**
 * Lê o corpo como JSON, até `teto` bytes. Acima do teto devolve `grande`; corpo vazio,
 * ilegível ou interrompido devolve `valor: null`, que cada rota já trata como inválido.
 */
export async function lerJson(req: Request, teto: number): Promise<Corpo> {
  const declarado = req.headers.get("content-length");
  if (declarado !== null && (!/^\d+$/.test(declarado.trim()) || Number(declarado) > teto)) {
    await escoar(req.body?.getReader());
    return { grande: true };
  }
  if (!req.body) return { grande: false, valor: null };
  const leitor = req.body.getReader();
  const pedacos: Uint8Array[] = [];
  let lidos = 0;
  try {
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      lidos += value.byteLength;
      if (lidos > teto) {
        pedacos.length = 0;
        await escoar(leitor);
        return { grande: true };
      }
      pedacos.push(value);
    }
  } catch {
    return { grande: false, valor: null };
  }
  try {
    return { grande: false, valor: JSON.parse(Buffer.concat(pedacos).toString("utf8")) };
  } catch {
    return { grande: false, valor: null };
  }
}
