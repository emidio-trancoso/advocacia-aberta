/**
 * A entrada de uma requisição do MCP: quem é, e se passa no limite de frequência.
 *
 * O token é conferido antes do limite, para o limite saber quem é a conta: quem entrou é
 * contado pela conta, de qualquer IP e em qualquer assistente. A conferência só lê o
 * cabeçalho.
 *
 * Conferir antes de limitar tem um preço, que é cobrado aqui: a assinatura de um JWT custa
 * processador, e quem manda JWT com os campos certos e a assinatura inventada faria o
 * servidor conferir uma a cada pedido, mesmo já barrado. Por isso cada IP tem uma cota de
 * assinaturas que não valeram: cheia, a resposta é 429 sem conferir mais nada. A cota é
 * das que não valeram, e não a janela do IP inteira, porque o IP pode ser de muitos (o
 * endereço de um assistente): pedidos sem login de outras pessoas não podem virar 429
 * para quem chega com token bom. Token que vale não gasta essa cota. Com ela cheia, porém,
 * nenhuma assinatura vinda daquele IP é conferida até a janela abrir, nem a de token bom:
 * sem conferir não há como saber qual é qual.
 *
 * Mora fora do servidor HTTP para o teste poder contar quantas vezes o token foi conferido.
 */

import type { IncomingMessage } from "node:http";
import type { Conferencia, ConferirToken } from "./autorizacao.js";
import { atorDaConta, type Ator } from "./identidade.js";
import type { LimiteDeTaxa, TetoGlobal, Veredito } from "./limite.js";

export type Entrada =
  /** Recusada pelo limite. `ator` é quem estourou, para a contagem de bloqueios. */
  | { readonly passa: false; readonly ator: Ator; readonly veredito: Veredito; readonly esperaS?: number; readonly avisar?: boolean }
  /** Segue. `conferencia` é null com o login desligado. */
  | { readonly passa: true; readonly conferencia: Conferencia | null; readonly conta: Ator | null };

export interface Portaria {
  readonly limite: LimiteDeTaxa;
  readonly conferirToken: ConferirToken | null;
  /** Conta apagada há pouco: o token ainda passa na assinatura, mas a pessoa já não existe. */
  readonly apagada?: (sub: string) => boolean;
  /** Teto por minuto das requisições de todas as contas, somadas. */
  readonly tetoDasContas?: TetoGlobal;
}

/** A chave da cota de assinaturas que não valeram, por IP. */
function assinaturasDe(ip: string, cliente: string): Ator {
  return { chave: `assinatura:${ip}`, origem: "ip", cliente, identificaPessoa: false };
}

export async function admitir(portaria: Portaria, req: IncomingMessage, ip: string, ator: Ator): Promise<Entrada> {
  const { limite, conferirToken } = portaria;
  const recusa = (contado: Ator): Entrada | null => {
    const veredito = limite.conferir(contado, ip);
    return veredito.excedeu ? { passa: false, ator: contado, veredito } : null;
  };

  let conferencia: Conferencia | null = null;
  let contouARede = false;
  if (conferirToken) {
    const assinaturas = conferirToken.confereAssinatura(req) ? assinaturasDe(ip, ator.cliente) : null;
    if (assinaturas && limite.cheia(assinaturas, ip)) {
      // A recusa conta, como as outras: insistir mantém a janela cheia.
      limite.conferir(assinaturas, ip);
      return { passa: false, ator, veredito: { excedeu: true, motivo: "origem" } };
    }
    // A única conferência que custa uma chamada ao emissor é a de token opaco ainda não
    // visto, e essa a origem de rede paga antes, para token inventado em série não virar
    // chamada em série ao serviço de conta.
    if (conferirToken.consultaOEmissor(req)) {
      const barrada = recusa(ator);
      if (barrada) return barrada;
      contouARede = true;
    }
    conferencia = await conferirToken(req);
    // Assinatura que não valeu, ou que ficou sem conferência porque o emissor não respondeu
    // (cada tentativa dessas é uma busca de chave no emissor).
    if (assinaturas && conferencia.estado !== "valido") limite.conferir(assinaturas, ip);
    if (conferencia.estado === "valido" && portaria.apagada?.(conferencia.pessoa.sub)) {
      conferencia = { estado: "invalido", motivo: "conta apagada" };
    }
  }
  const conta = conferencia?.estado === "valido" ? atorDaConta(conferencia.pessoa.sub, ator.cliente) : null;
  if (conta || !contouARede) {
    const barrada = recusa(conta ?? ator);
    if (barrada) return barrada;
  }
  // Por último, para a conta que estourou a própria cota não gastar o teto de todas.
  const global = conta ? portaria.tetoDasContas?.conferir() : undefined;
  if (conta && global && !global.passa) {
    return { passa: false, ator: conta, veredito: { excedeu: true, motivo: "global" }, esperaS: global.esperaS, avisar: global.primeira };
  }
  return { passa: true, conferencia, conta };
}
