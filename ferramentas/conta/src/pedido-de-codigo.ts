/**
 * O que cerca o envio do código de entrada: limite por destinatário e no total, e a falha
 * dita a quem pediu.
 *
 * A biblioteca já limita por endereço de rede (3 por minuto), o que não impede vários
 * endereços de encherem a caixa de uma pessoa só. E ela engole o erro do envio: a tela diria
 * "código enviado" sem nada ter saído. Aqui o resultado do envio é anotado no próprio pedido.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { corpoGrande, lerInteiro, TETO_DA_PAGINA } from "./corpo";

export const CAMINHO_DO_CODIGO = "/api/auth/email-otp/send-verification-otp";

const HORA_MS = 3_600_000;
export const MAX_POR_PESSOA = 6;
export const MAX_NO_TOTAL = 300;

/** "fulano+1@" e "fulano+2@" caem na mesma caixa. */
const caixa = (email: string): string => email.trim().toLowerCase().replace(/\+[^@]*(?=@)/, "");

/** Conta os envios da última hora, na memória: o serviço é um processo só. */
export class LimiteDeEnvio {
  private porPessoa = new Map<string, number[]>();
  private todos: number[] = [];

  /** Diz se cabe mais um envio, sem contar. */
  cabe(email: string, agora = Date.now()): boolean {
    const recente = (quando: number) => agora - quando < HORA_MS;
    return (this.porPessoa.get(caixa(email)) ?? []).filter(recente).length < MAX_POR_PESSOA
      && this.todos.filter(recente).length < MAX_NO_TOTAL;
  }

  /** Registra o pedido e diz se ele pode sair. */
  permite(email: string, agora = Date.now()): boolean {
    const recente = (quando: number) => agora - quando < HORA_MS;
    this.todos = this.todos.filter(recente);
    for (const [quem, envios] of this.porPessoa) if (!envios.some(recente)) this.porPessoa.delete(quem);
    const pessoa = caixa(email);
    const dela = (this.porPessoa.get(pessoa) ?? []).filter(recente);
    if (dela.length >= MAX_POR_PESSOA || this.todos.length >= MAX_NO_TOTAL) return false;
    this.porPessoa.set(pessoa, [...dela, agora]);
    this.todos.push(agora);
    return true;
  }

  /** O envio falhou: a pessoa não recebeu nada, e a tentativa não conta contra ela. */
  devolver(email: string): void {
    this.porPessoa.get(caixa(email))?.pop();
  }
}

type Resultado = { situacao: "nada" | "enviado" | "limite" | "falhou" };
const pedido = new AsyncLocalStorage<Resultado>();

/** Envia dentro do limite e anota o que aconteceu no pedido em curso. */
export async function enviarComLimite(limite: LimiteDeEnvio, email: string, enviar: () => Promise<void>): Promise<void> {
  const resultado = pedido.getStore() ?? { situacao: "nada" };
  if (!limite.permite(email)) {
    resultado.situacao = "limite";
    console.error(JSON.stringify({ evento: "codigo_acima_do_limite" }));
    return;
  }
  try {
    await enviar();
    resultado.situacao = "enviado";
  } catch {
    // enviarCodigo já registrou o motivo, sem e-mail nem código.
    limite.devolver(email);
    resultado.situacao = "falhou";
  }
}

/**
 * Atende o pedido de código; se o e-mail não saiu, a resposta é de erro. O limite é olhado
 * antes de chamar a biblioteca, porque ela troca o código guardado antes de mandar enviar: o
 * pedido recusado invalidaria o código que a pessoa já tem na caixa.
 */
export async function atenderPedidoDeCodigo(
  req: Request, limite: LimiteDeEnvio, atender: (req: Request) => Promise<Response>,
): Promise<Response> {
  const inteiro = await lerInteiro(req, TETO_DA_PAGINA);
  if (!inteiro) return corpoGrande();
  const corpo = (await inteiro.clone().json().catch(() => null)) as { email?: unknown } | null;
  const resultado: Resultado = { situacao: "nada" };
  let resposta = new Response();
  if (typeof corpo?.email === "string" && !limite.cabe(corpo.email)) resultado.situacao = "limite";
  else resposta = await pedido.run(resultado, () => atender(inteiro));
  const erro = (status: number, message: string) => Response.json({ message }, { status, headers: { "cache-control": "no-store" } });
  if (resultado.situacao === "limite") return erro(429, "Muitos códigos pedidos. Tente de novo em uma hora.");
  if (resultado.situacao === "falhou") return erro(502, "O código não foi enviado.");
  return resposta;
}
