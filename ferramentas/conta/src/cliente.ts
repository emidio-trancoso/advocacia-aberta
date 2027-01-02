// Código das duas telas, empacotado pelo servidor e servido em /app.js.
// O cliente da biblioteca leva consigo o pedido de autorização que está no endereço da
// página: depois de entrar, a pessoa volta sozinha para o programa que pediu o login.
import { createAuthClient } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const auth = createAuthClient({ plugins: [emailOTPClient(), oauthProviderClient()] });

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

/** Todo aviso tem tom: erro, salvo quando quem chama diz que deu certo. */
function aviso(texto: string, tom: "certo" | "erro" = "erro"): void {
  const caixa = $("aviso");
  if (!caixa) return;
  caixa.textContent = texto;
  caixa.hidden = texto === "";
  if (texto === "") delete caixa.dataset.tom;
  else caixa.dataset.tom = tom;
}

// O pedido de conexão vem assinado no endereço e vale dez minutos. Vencido, nada do que a
// pessoa fizer nesta tela funciona: o único caminho é recomeçar pelo assistente.
const consulta = new URLSearchParams(window.location.search);
const conectando = consulta.has("sig");
const VENCEU = "O pedido de conexão venceu. Volte ao assistente e conecte de novo.";
function venceu(): boolean {
  const ate = Number(consulta.get("exp"));
  return conectando && Number.isFinite(ate) && ate > 0 && ate * 1000 < Date.now();
}

function ocupado(botao: HTMLButtonElement | null, sim: boolean): void {
  if (botao) botao.disabled = sim;
}

// ── Tela de entrar ───────────────────────────────────────────────────────────

const google = $<HTMLButtonElement>("google");
google?.addEventListener("click", async () => {
  aviso("");
  ocupado(google, true);
  if (venceu()) return aviso(VENCEU);
  // Conectando um programa, a volta do Google cai na tela dos aceites com o mesmo pedido
  // assinado; quem veio direto vai para a conta. Desistir no Google volta para cá.
  const { error } = await auth.signIn.social({
    provider: "google",
    callbackURL: conectando ? `/autorizar${window.location.search}` : "/conta",
    errorCallbackURL: `/nao-entrou${window.location.search}`,
  });
  if (error) {
    aviso("A tela para entrar com o Google não abriu. Tente de novo.");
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
  if (error) return aviso(venceu() ? VENCEU : "O código não foi enviado. Confira o e-mail e tente de novo.");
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
  else aviso("Outro código foi enviado.", "certo");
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
    return aviso(venceu() ? VENCEU : "O código está incorreto ou venceu. Confira e tente de novo.");
  }
  // Com pedido de autorização, a resposta traz para onde seguir; sem ele, vai para a conta.
  const destino = (data as { url?: string } | null)?.url;
  window.location.assign(destino ?? "/conta");
});

// ── Tela dos aceites ─────────────────────────────────────────────────────────

const formAceites = $<HTMLFormElement>("form-aceites");

async function gravarAceites(): Promise<"ok" | "sem-sessao" | "falha"> {
  try {
    const resposta = await fetch("/aceites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        boletim: $<HTMLInputElement>("boletim")?.checked === true,
        contato_apolus: $<HTMLInputElement>("contato_apolus")?.checked === true,
      }),
    });
    if (resposta.status === 401) return "sem-sessao";
    return resposta.ok ? "ok" : "falha";
  } catch {
    return "falha";
  }
}

/** Leva a pessoa de volta ao programa. Aplicativo que não devolve o navegador ganha a tela de "conectado". */
function voltarAoPrograma(destino: string): void {
  window.location.assign(destino);
  if (/^https?:/i.test(destino)) return;
  const cliente = consulta.get("client_id");
  setTimeout(() => window.location.assign(`/conectado${cliente ? `?client_id=${encodeURIComponent(cliente)}` : ""}`), 1200);
}

const destinoDe = (data: unknown) => (data as { url?: string; uri?: string } | null)?.url ?? (data as { uri?: string } | null)?.uri;

formAceites?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  aviso("");
  const botao = formAceites.querySelector<HTMLButtonElement>("button[type=submit]");
  const naConta = formAceites.dataset.modo === "conta";
  // Pedido vencido não grava nada: a pessoa não fica com aceite salvo e conexão recusada.
  if (!naConta && venceu()) return aviso(VENCEU);
  ocupado(botao, true);
  const gravou = await gravarAceites();
  if (gravou !== "ok") {
    ocupado(botao, false);
    return aviso(gravou === "sem-sessao" ? "A sessão acabou. Entre de novo para continuar." : "As escolhas não foram salvas. Tente de novo.");
  }
  // Na página de conta não há pedido de autorização: é só salvar.
  if (naConta) {
    ocupado(botao, false);
    return aviso("Escolhas salvas", "certo");
  }
  const { data, error } = await auth.oauth2.consent({ accept: true });
  const destino = destinoDe(data);
  if (error || !destino) {
    ocupado(botao, false);
    return aviso(venceu() ? VENCEU : "A conexão não foi concluída. Feche esta janela e conecte de novo no assistente.");
  }
  voltarAoPrograma(destino);
});

$("recusar")?.addEventListener("click", async () => {
  aviso("");
  const { data, error } = await auth.oauth2.consent({ accept: false });
  const destino = destinoDe(data);
  if (error || !destino) return aviso("Nada foi conectado. Você pode fechar esta janela.", "certo");
  window.location.assign(destino);
});

// ── Apagar a conta ───────────────────────────────────────────────────────────

const confirmacao = $<HTMLDialogElement>("confirmacao-apagar");

function avisoDeApagar(texto: string): void {
  const caixa = $("aviso-apagar");
  if (!caixa) return;
  caixa.textContent = texto;
  caixa.hidden = texto === "";
  if (texto === "") delete caixa.dataset.tom;
  else caixa.dataset.tom = "erro";
}

const confirmarEmail = $<HTMLInputElement>("confirmar-email");
const normal = (texto: string | undefined | null) => (texto ?? "").trim().toLowerCase();
/** O botão de apagar só liga quando o e-mail digitado é o da conta. */
function emailConfere(): boolean {
  const esperado = normal(confirmacao?.dataset.email);
  return esperado !== "" && normal(confirmarEmail?.value) === esperado;
}
function ajustarConfirmar(): void {
  const botao = $<HTMLButtonElement>("confirmar-apagar");
  if (botao) botao.disabled = !emailConfere();
}
confirmarEmail?.addEventListener("input", ajustarConfirmar);

$("apagar")?.addEventListener("click", () => {
  avisoDeApagar("");
  if (confirmarEmail) confirmarEmail.value = "";
  ajustarConfirmar();
  confirmacao?.showModal();
});

$("cancelar-apagar")?.addEventListener("click", () => confirmacao?.close());

const confirmarApagar = $<HTMLButtonElement>("confirmar-apagar");
confirmarApagar?.addEventListener("click", async () => {
  if (!emailConfere()) return ajustarConfirmar();
  avisoDeApagar("");
  ocupado(confirmarApagar, true);
  let status = 0;
  try {
    const resposta = await fetch("/conta/apagar", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: confirmarEmail?.value ?? "" }),
    });
    status = resposta.status;
  } catch {
    status = 0;
  }
  // 404: a conta já tinha sido apagada em outra aba. O resultado para a pessoa é o mesmo.
  if (status === 200 || status === 404) return window.location.assign("/conta-apagada");
  ocupado(confirmarApagar, false);
  ajustarConfirmar();
  if (status === 400) return avisoDeApagar("O e-mail digitado não é o da conta. Confira e tente de novo.");
  avisoDeApagar(status === 401 ? "A sessão acabou. Entre de novo para apagar a conta." : "A conta não foi apagada. Tente de novo em instantes.");
});

// ── Desconectar um assistente ────────────────────────────────────────────────

// Dois cliques no mesmo botão: o primeiro arma (data-confirmar="1" e o rótulo de
// data-rotulo-confirmar), o segundo desconecta. Armado, o botão volta sozinho se a pessoa
// clicar fora ou esperar. As frases vêm todas da página: aqui não há texto.
const conexoes = $("conexoes");
const VOLTA_SOZINHO_MS = 6000;
// Um duplo clique não pode armar e confirmar de uma vez: a confirmação só vale depois
// deste intervalo, tempo de a pessoa ver que o rótulo mudou.
const ESPERA_DA_CONFIRMACAO_MS = 500;
const armados = new Map<HTMLButtonElement, { rotulo: string; quando: number; relogio: ReturnType<typeof setTimeout> }>();

function avisoDeConexoes(qual: "" | "erro" | "semSessao"): void {
  const caixa = $("aviso-conexoes");
  if (!caixa) return;
  const texto = qual === "" ? "" : (caixa.dataset[qual] ?? "");
  caixa.textContent = texto;
  caixa.hidden = texto === "";
  if (texto === "") delete caixa.dataset.tom;
  else caixa.dataset.tom = "erro";
}

function desarmar(botao: HTMLButtonElement): void {
  const armado = armados.get(botao);
  if (!armado) return;
  clearTimeout(armado.relogio);
  armados.delete(botao);
  delete botao.dataset.confirmar;
  botao.textContent = armado.rotulo;
}

function armar(botao: HTMLButtonElement): void {
  const rotulo = botao.textContent ?? "";
  armados.set(botao, { rotulo, quando: Date.now(), relogio: setTimeout(() => desarmar(botao), VOLTA_SOZINHO_MS) });
  botao.dataset.confirmar = "1";
  botao.textContent = botao.dataset.rotuloConfirmar || rotulo;
}

async function desconectar(botao: HTMLButtonElement): Promise<void> {
  const cliente = botao.dataset.desconectar ?? "";
  desarmar(botao);
  ocupado(botao, true);
  let status = 0;
  try {
    const resposta = await fetch("/conta/desconectar", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cliente }),
    });
    status = resposta.status;
  } catch {
    status = 0;
  }
  // 404: a conexão já tinha sido desfeita em outra aba. O resultado para a pessoa é o mesmo.
  if (status === 200 || status === 404) {
    const lista = $("lista-conexoes");
    const linha = botao.closest<HTMLElement>("[data-conexao]");
    // O botão em foco some com a linha. Quem usa teclado ou leitor de tela segue para o
    // botão da linha seguinte (ou da anterior); sem linhas, para o título do bloco.
    const botoes = [...(lista?.querySelectorAll<HTMLButtonElement>("button[data-desconectar]") ?? [])];
    const lugar = botoes.indexOf(botao);
    const proximo = botoes[lugar + 1] ?? botoes[lugar - 1] ?? null;
    (linha ?? botao).remove();
    if (proximo) proximo.focus();
    else {
      const titulo = $("titulo-conexoes");
      if (titulo) {
        titulo.tabIndex = -1;
        titulo.focus();
      }
    }
    // Saiu a última: a lista some e aparece o estado vazio, que já está na página.
    if (lista && !lista.querySelector("[data-conexao]")) {
      lista.remove();
      const vazio = $("conexoes-vazio");
      if (vazio) vazio.hidden = false;
    }
    return;
  }
  ocupado(botao, false);
  avisoDeConexoes(status === 401 ? "semSessao" : "erro");
}

conexoes?.addEventListener("click", (evento) => {
  const botao = (evento.target as Element | null)?.closest<HTMLButtonElement>("button[data-desconectar]");
  if (!botao || botao.disabled) return;
  avisoDeConexoes("");
  const armado = armados.get(botao);
  if (!armado) armar(botao);
  else if (Date.now() - armado.quando >= ESPERA_DA_CONFIRMACAO_MS) void desconectar(botao);
});

// Clique em qualquer outro lugar desfaz a confirmação pendente.
document.addEventListener("click", (evento) => {
  const alvo = (evento.target as Element | null)?.closest?.("button[data-desconectar]") ?? null;
  for (const botao of [...armados.keys()]) if (botao !== alvo) desarmar(botao);
});

$("sair")?.addEventListener("click", async () => {
  await auth.signOut();
  window.location.assign("/entrar");
});
