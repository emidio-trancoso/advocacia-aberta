// Código das duas telas, empacotado pelo servidor e servido em /app.js.
// O cliente da biblioteca leva consigo o pedido de autorização que está no endereço da
// página: depois de entrar, a pessoa volta sozinha para o programa que pediu o login.
import { createAuthClient } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { acertarPeloServidor, corpoDosAceites, ENTRAR_DE_NOVO, lerEstadoDosAceites, pedidoAoGoogle, resultadoDaGravacao, resultadoDeApagar, sairDaConta, temMudanca, UmPorVez, type CaixaDeAceite, type Gravacao } from "./cliente-passos";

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
    // Quem veio confirmar o login para apagar a conta passa pela reautenticação do Google.
    additionalParams: pedidoAoGoogle(consulta),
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

// As caixas dos aceites. Vai ao servidor só aquela em que a pessoa mexeu nesta aba (ver
// corpoDosAceites): "como a página trouxe" é o atributo `checked` do HTML, não o que o
// navegador tenha reposto na caixa ao restaurar a aba.
const caixasDeAceite = ["boletim", "contato_apolus"].flatMap((finalidade) => {
  const caixa = $<HTMLInputElement>(finalidade);
  return caixa ? [{ finalidade, caixa }] : [];
});
const aceitesTocados = new Set<string>();
for (const { finalidade, caixa } of caixasDeAceite) caixa.addEventListener("change", () => aceitesTocados.add(finalidade));
// Aba restaurada pelo navegador pode voltar com a marcação antiga na caixa. Caixa em que a
// pessoa não mexeu mostra o que o servidor mandou, para a tela não dizer uma coisa e o
// cadastro outra.
window.addEventListener("pageshow", () => {
  for (const { finalidade, caixa } of caixasDeAceite) if (!aceitesTocados.has(finalidade)) caixa.checked = caixa.defaultChecked;
});

const caixasComoEstao = (): CaixaDeAceite[] =>
  caixasDeAceite.map(({ finalidade, caixa }) => ({ finalidade, marcado: caixa.checked, daPagina: caixa.defaultChecked, tocado: aceitesTocados.has(finalidade) }));

/** Põe na tela o que uma consulta ao servidor acertou: a caixa e o valor "que a página trouxe". */
function mostrar(caixas: readonly CaixaDeAceite[]): void {
  for (const { finalidade, caixa } of caixasDeAceite) {
    const acertada = caixas.find((c) => c.finalidade === finalidade);
    if (!acertada) continue;
    caixa.checked = acertada.marcado;
    caixa.defaultChecked = acertada.daPagina;
  }
}

async function pedirAceites(corpo?: Record<string, string | boolean>): Promise<{ status: number; estado: Record<string, boolean> | null }> {
  try {
    const resposta = await fetch("/aceites", {
      method: corpo ? "POST" : "GET",
      headers: corpo ? { "content-type": "application/json" } : {},
      credentials: "same-origin",
      cache: "no-store",
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    return { status: resposta.status, estado: resposta.ok ? lerEstadoDosAceites(await resposta.json().catch(() => null)) : null };
  } catch {
    return { status: 0, estado: null };
  }
}

async function gravarAceites(): Promise<Gravacao> {
  let corpo = corpoDosAceites(formAceites?.dataset.versao, caixasComoEstao());
  // Nada diferente do que a página trouxe: antes de dizer que está salvo, a tela confere o
  // que está gravado. Outra aba pode ter mudado o cadastro, e então ou a tela se acerta,
  // ou o que a pessoa clicou aqui passa a ser uma mudança e é enviado.
  if (!temMudanca(corpo)) {
    const lido = await pedirAceites();
    const resultado = resultadoDaGravacao(lido.status);
    if (resultado !== "ok") return resultado;
    if (!lido.estado) return "falha";
    const antes = JSON.stringify(caixasComoEstao());
    const acertadas = acertarPeloServidor(caixasComoEstao(), lido.estado);
    mostrar(acertadas);
    soAcertou = JSON.stringify(caixasComoEstao()) !== antes;
    corpo = corpoDosAceites(formAceites?.dataset.versao, acertadas);
    if (!temMudanca(corpo)) {
      aceitesTocados.clear();
      return "ok";
    }
  }
  // Daqui em diante há envio de verdade: o que a pessoa clicou vai ser gravado.
  soAcertou = false;
  const envio = await pedirAceites(corpo);
  const resultado = resultadoDaGravacao(envio.status);
  if (resultado === "ok") {
    // A tela fica como o servidor diz que ficou; sem esse estado na resposta, como foi
    // enviada. Daqui em diante o próximo envio leva só o que mudar.
    for (const { finalidade, caixa } of caixasDeAceite) {
      const gravado = envio.estado?.[finalidade];
      if (gravado !== undefined) caixa.checked = gravado;
      caixa.defaultChecked = caixa.checked;
    }
    aceitesTocados.clear();
  }
  return resultado;
}

/** Leva a pessoa de volta ao programa. Aplicativo que não devolve o navegador ganha a tela de "conectado". */
function voltarAoPrograma(destino: string): void {
  window.location.assign(destino);
  if (/^https?:/i.test(destino)) return;
  const cliente = consulta.get("client_id");
  setTimeout(() => window.location.assign(`/conectado${cliente ? `?client_id=${encodeURIComponent(cliente)}` : ""}`), 1200);
}

const destinoDe = (data: unknown) => (data as { url?: string; uri?: string } | null)?.url ?? (data as { uri?: string } | null)?.uri;

/** A última gravação não enviou nada e só trouxe para a tela o que estava gravado. */
let soAcertou = false;

formAceites?.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  aviso("");
  const botao = formAceites.querySelector<HTMLButtonElement>("button[type=submit]");
  const naConta = formAceites.dataset.modo === "conta";
  // Pedido vencido não grava nada: a pessoa não fica com aceite salvo e conexão recusada.
  if (!naConta && venceu()) return aviso(VENCEU);
  ocupado(botao, true);
  soAcertou = false;
  const gravou = await gravarAceites();
  // O texto dos aceites mudou desde que esta página abriu: recarrega, para a pessoa ler o
  // texto atual antes de aceitar. O botão fica desligado até a página nova chegar.
  if (gravou === "texto-mudou") return window.location.reload();
  if (gravou !== "ok") {
    ocupado(botao, false);
    return aviso(gravou === "sem-sessao" ? "A sessão acabou. Entre de novo para continuar." : "As escolhas não foram salvas. Tente de novo.");
  }
  // Na página de conta não há pedido de autorização: é só salvar.
  if (naConta) {
    ocupado(botao, false);
    // Nada foi enviado e a tela só se acertou pelo que outra aba gravou: dizer "salvas"
    // seria confirmar uma gravação que não houve. A caixa mudada é o aviso.
    if (soAcertou) return;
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
// Com o pedido de apagar em curso o botão fica desligado, mesmo que a pessoa mexa no campo.
const apagando = new UmPorVez(() => ajustarConfirmar());
function ajustarConfirmar(): void {
  const botao = $<HTMLButtonElement>("confirmar-apagar");
  if (botao) botao.disabled = apagando.emCurso || !emailConfere();
  // Com o pedido em curso a janela não fecha: fechada, a resposta de falha apareceria onde
  // a pessoa não vê, e ela ficaria sem saber se a conta foi apagada.
  const cancelar = $<HTMLButtonElement>("cancelar-apagar");
  if (cancelar) cancelar.disabled = apagando.emCurso;
  if (confirmarEmail) confirmarEmail.readOnly = apagando.emCurso;
}
// Esc também fecha a janela; com o pedido em curso, não.
confirmacao?.addEventListener("cancel", (evento) => {
  if (apagando.emCurso) evento.preventDefault();
});
confirmarEmail?.addEventListener("input", ajustarConfirmar);

$("apagar")?.addEventListener("click", () => {
  avisoDeApagar("");
  if (confirmarEmail) confirmarEmail.value = "";
  ajustarConfirmar();
  confirmacao?.showModal();
});

$("cancelar-apagar")?.addEventListener("click", () => confirmacao?.close());

// Tempo para a pessoa ler por que vai ser levada à tela de entrar.
const LEITURA_ANTES_DE_ENTRAR_MS = 4000;

const confirmarApagar = $<HTMLButtonElement>("confirmar-apagar");
confirmarApagar?.addEventListener("click", () => {
  if (!emailConfere()) return ajustarConfirmar();
  void apagando.rodar(async () => {
    avisoDeApagar("");
    let status = 0;
    let erro: unknown;
    try {
      const resposta = await fetch("/conta/apagar", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: confirmarEmail?.value ?? "" }),
      });
      status = resposta.status;
      erro = ((await resposta.json().catch(() => null)) as { erro?: unknown } | null)?.erro;
    } catch {
      status = 0;
    }
    const resultado = resultadoDeApagar(status, erro);
    // A página está de saída nestes dois casos: o pedido segue "em curso" até ela trocar,
    // e o botão não volta a ligar.
    if (resultado === "apagada") {
      window.location.assign("/conta-apagada");
      return new Promise<void>(() => {});
    }
    if (resultado === "login-antigo") {
      // O login é antigo demais para apagar: a frase vem da página, e a pessoa vai entrar
      // de novo. A tela de entrar não guarda para onde voltar; depois de entrar ela cai na conta.
      const frase = $("aviso-apagar")?.dataset.loginAntigo ?? "";
      avisoDeApagar(frase);
      setTimeout(() => window.location.assign(ENTRAR_DE_NOVO), frase === "" ? 0 : LEITURA_ANTES_DE_ENTRAR_MS);
      return new Promise<void>(() => {});
    }
    if (resultado === "email") return avisoDeApagar("O e-mail digitado não é o da conta. Confira e tente de novo.");
    avisoDeApagar(resultado === "sem-sessao" ? "A sessão acabou. Entre de novo para apagar a conta." : "A conta não foi apagada. Tente de novo em instantes.");
  });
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

// Sair leva para a tela de entrar mesmo que o pedido de saída falhe (ver sairDaConta).
const sair = $<HTMLButtonElement>("sair");
sair?.addEventListener("click", () => {
  ocupado(sair, true);
  void sairDaConta(() => auth.signOut(), (para) => window.location.assign(para));
});
