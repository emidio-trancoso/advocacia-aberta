// Código das duas telas, empacotado pelo servidor e servido em /app.js.
// O cliente da biblioteca leva consigo o pedido de autorização que está no endereço da
// página: depois de entrar, a pessoa volta sozinha para o programa que pediu o login.
import { createAuthClient } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const auth = createAuthClient({ plugins: [emailOTPClient(), oauthProviderClient()] });

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

/** `certo` marca o aviso de sucesso, que a tela pinta diferente do de erro. */
function aviso(texto: string, tom?: "certo"): void {
  const caixa = $("aviso");
  if (!caixa) return;
  caixa.textContent = texto;
  caixa.hidden = texto === "";
  if (tom && texto !== "") caixa.dataset.tom = tom;
  else delete caixa.dataset.tom;
}

function ocupado(botao: HTMLButtonElement | null, sim: boolean): void {
  if (botao) botao.disabled = sim;
}

// ── Tela de entrar ───────────────────────────────────────────────────────────

const google = $<HTMLButtonElement>("google");
google?.addEventListener("click", async () => {
  aviso("");
  ocupado(google, true);
  // Sem pedido de autorização no endereço, a pessoa veio direto: vai para a conta.
  const { error } = await auth.signIn.social({ provider: "google", callbackURL: "/conta" });
  if (error) {
    aviso("Não foi possível abrir o login do Google. Tente de novo.");
    ocupado(google, false);
  }
});

const formEmail = $<HTMLFormElement>("form-email");
const formCodigo = $<HTMLFormElement>("form-codigo");
let emailInformado = "";

formEmail?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  aviso("");
  const botao = formEmail.querySelector("button");
  ocupado(botao, true);
  emailInformado = ($<HTMLInputElement>("email")?.value ?? "").trim();
  const { error } = await auth.emailOtp.sendVerificationOtp({ email: emailInformado, type: "sign-in" });
  ocupado(botao, false);
  if (error) return aviso("Não foi possível enviar o código. Confira o e-mail e tente de novo.");
  formEmail.hidden = true;
  if (formCodigo) formCodigo.hidden = false;
  const destino = $("destino");
  if (destino) destino.textContent = emailInformado;
  $<HTMLInputElement>("codigo")?.focus();
});

$<HTMLInputElement>("codigo")?.addEventListener("input", (evento) => {
  (evento.target as HTMLInputElement).removeAttribute("aria-invalid");
});

// Saídas da etapa do código: pedir outro código ou voltar para trocar o e-mail.
const reenviar = $<HTMLButtonElement>("reenviar");
reenviar?.addEventListener("click", async () => {
  aviso("");
  ocupado(reenviar, true);
  const { error } = await auth.emailOtp.sendVerificationOtp({ email: emailInformado, type: "sign-in" });
  // Meio minuto até poder pedir de novo, para o botão não virar disparo em série.
  setTimeout(() => ocupado(reenviar, false), 30_000);
  const campo = $<HTMLInputElement>("codigo");
  if (campo) campo.value = "";
  campo?.removeAttribute("aria-invalid");
  campo?.focus();
  if (error) aviso("Não foi possível enviar outro código. Tente de novo em instantes.");
  else aviso("Enviamos outro código.", "certo");
});

$<HTMLButtonElement>("trocar-email")?.addEventListener("click", () => {
  aviso("");
  if (formCodigo) formCodigo.hidden = true;
  if (formEmail) formEmail.hidden = false;
  const campo = $<HTMLInputElement>("codigo");
  if (campo) campo.value = "";
  campo?.removeAttribute("aria-invalid");
  $<HTMLInputElement>("email")?.focus();
});

formCodigo?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  aviso("");
  const botao = formCodigo.querySelector("button");
  ocupado(botao, true);
  const otp = ($<HTMLInputElement>("codigo")?.value ?? "").replace(/\D/g, "");
  const { data, error } = await auth.signIn.emailOtp({ email: emailInformado, otp });
  if (error) {
    ocupado(botao, false);
    // Marca o campo como errado e deixa os dígitos selecionados, para digitar por cima.
    const campo = $<HTMLInputElement>("codigo");
    campo?.setAttribute("aria-invalid", "true");
    campo?.focus();
    campo?.select();
    return aviso("Código incorreto ou vencido. Confira e tente de novo.");
  }
  // Com pedido de autorização, a resposta traz para onde seguir; sem ele, vai para a conta.
  const destino = (data as { url?: string } | null)?.url;
  window.location.assign(destino ?? "/conta");
});

// ── Tela dos aceites ─────────────────────────────────────────────────────────

const formAceites = $<HTMLFormElement>("form-aceites");

async function gravarAceites(): Promise<boolean> {
  const resposta = await fetch("/aceites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      boletim: $<HTMLInputElement>("boletim")?.checked === true,
      contato_apolus: $<HTMLInputElement>("contato_apolus")?.checked === true,
    }),
  });
  return resposta.ok;
}

formAceites?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  aviso("");
  const botao = formAceites.querySelector<HTMLButtonElement>("button[type=submit]");
  ocupado(botao, true);
  if (!(await gravarAceites())) {
    ocupado(botao, false);
    return aviso("Não foi possível salvar. Tente de novo.");
  }
  // Na página de conta não há pedido de autorização: é só salvar.
  if (formAceites.dataset.modo === "conta") {
    ocupado(botao, false);
    return aviso("Salvo.", "certo");
  }
  const { data, error } = await auth.oauth2.consent({ accept: true });
  if (error) {
    ocupado(botao, false);
    return aviso("Não foi possível concluir a conexão. Feche esta janela e conecte de novo.");
  }
  const destino = (data as { url?: string; uri?: string } | null)?.url ?? (data as { uri?: string } | null)?.uri;
  if (destino) window.location.assign(destino);
});

$("recusar")?.addEventListener("click", async () => {
  const { data } = await auth.oauth2.consent({ accept: false });
  const destino = (data as { url?: string; uri?: string } | null)?.url ?? (data as { uri?: string } | null)?.uri;
  if (destino) window.location.assign(destino);
});

$("sair")?.addEventListener("click", async () => {
  await auth.signOut();
  window.location.assign("/entrar");
});
