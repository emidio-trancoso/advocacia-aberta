/** Envio do código de entrada por e-mail. */

import type { Config } from "./config";

export async function enviarCodigo(config: Config, email: string, codigo: string): Promise<void> {
  if (config.codigoNoRegistro) {
    console.log(JSON.stringify({ evento: "codigo_de_entrada", email, codigo }));
  }
  if (!config.resend) {
    if (config.codigoNoRegistro) return;
    // A tela não oferece o código sem provedor; pedido direto ao endereço é recusado.
    throw new Error("O envio do código por e-mail não está configurado.");
  }
  const texto = `O código para entrar na Advocacia Aberta é ${codigo}. Ele vale por 10 minutos. Se você não pediu, pode ignorar este e-mail.`;
  const resposta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${config.resend}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: config.remetente,
      to: [email],
      subject: `${codigo} é o código para entrar na Advocacia Aberta`,
      text: texto,
      html: `<p>O código para entrar na Advocacia Aberta é</p><p style="font-size:28px;letter-spacing:4px"><strong>${codigo}</strong></p><p>Ele vale por 10 minutos. Se você não pediu, pode ignorar este e-mail.</p>`,
    }),
  });
  if (!resposta.ok) {
    // O corpo do erro do provedor não traz o código; o e-mail do destinatário fica fora.
    console.error(JSON.stringify({ evento: "falha_no_envio_do_codigo", status: resposta.status }));
    throw new Error("Não foi possível enviar o código agora.");
  }
}
