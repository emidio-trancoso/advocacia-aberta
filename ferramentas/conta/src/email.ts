/**
 * Envio do código de entrada por e-mail, pela mensagem transacional do Customer.io.
 * https://docs.customer.io/messaging/send/transactional/api/
 */

import type { Config } from "./config";

const ENDERECO = "https://api.customer.io/v1/send/email";

export async function enviarCodigo(config: Config, email: string, codigo: string, enviar: typeof fetch = fetch): Promise<void> {
  if (config.codigoNoRegistro) {
    console.log(JSON.stringify({ evento: "codigo_de_entrada", email, codigo }));
  }
  if (!config.customerio) {
    if (config.codigoNoRegistro) return;
    // A tela não oferece o código sem provedor; pedido direto ao endereço é recusado.
    throw new Error("O envio do código por e-mail não está configurado.");
  }
  const falhou = (motivo: number | string) => {
    // Sem o corpo da resposta nem o destinatário: o registro não guarda e-mail nem código.
    console.error(JSON.stringify({ evento: "falha_no_envio_do_codigo", motivo }));
    return new Error("Não foi possível enviar o código agora.");
  };
  let resposta: Response;
  try {
    resposta = await enviar(ENDERECO, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.customerio.token}`,
        "x-workspace-id": config.customerio.espaco,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        // Um perfil genérico só, para todos os códigos. Sem isto, o Customer.io cria um perfil
        // com o e-mail da pessoa no mesmo espaço de onde saem as campanhas, e quem só pediu
        // um código não aceitou isso (medido em 02/01/2027).
        identifiers: { id: "advocacia-aberta-codigo-de-entrada" },
        transactional_message_id: "advocacia-aberta-codigo-de-entrada",
        auto_create: true,
        from: config.remetente,
        to: email,
        // O código fica fora do assunto: `disable_message_retention` só alcança o corpo.
        subject: "Seu código para entrar na Advocacia Aberta",
        body: `<p>O código para entrar na Advocacia Aberta é</p><p style="font-size:28px;letter-spacing:4px"><strong>${codigo}</strong></p><p>Ele vale por 10 minutos. Se você não pediu, pode ignorar este e-mail.</p>`,
        body_plain: `O código para entrar na Advocacia Aberta é ${codigo}. Ele vale por 10 minutos. Se você não pediu, pode ignorar este e-mail.`,
        disable_message_retention: true,
        tracked: false,
        // Quem saiu das notícias continua podendo entrar na conta.
        send_to_unsubscribed: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (erro) {
    throw falhou(erro instanceof Error ? erro.name : "desconhecido");
  }
  if (!resposta.ok) throw falhou(resposta.status);
}
