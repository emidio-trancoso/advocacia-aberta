/** As três telas do serviço: entrar, aceites (ao conectar) e conta. HTML simples, sem framework. */

import type { Finalidade } from "./aceites";
import type { ResumoDoUso } from "./uso";

const escapar = (texto: string): string =>
  texto.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// A cara é a do site novo (advocaciaaberta.org): um fundo só, EB Garamond no título, Inter no
// resto, quatro tamanhos de letra e o azul só no botão que conecta. O tema escuro segue o aparelho.
// Fonte e imagem vêm de /arquivos/; os dois desenhos (símbolo e G do Google) vão embutidos em SVG.
const ESTILO = `
  @font-face { font-family: "EB Garamond"; src: url(/arquivos/eb-garamond-latin-400-normal.woff2) format("woff2"); font-weight: 400; font-display: swap; }
  @font-face { font-family: "EB Garamond"; src: url(/arquivos/eb-garamond-latin-600-normal.woff2) format("woff2"); font-weight: 600; font-display: swap; }
  @font-face { font-family: "Inter Variable"; src: url(/arquivos/inter-latin-wght-normal.woff2) format("woff2-variations"); font-weight: 100 900; font-display: swap; }
  :root {
    color-scheme: light dark;
    --fundo: #FAFAF8; --superficie: #F1F0EA; --branco: #FFF; --borda: #D8D6CE; --fio: #B9B6AB;
    --texto: #111; --texto-2: #52504A; --link: #1D4ED8; --azul: #2563EB; --azul-forte: #1D4ED8;
    --botao: #FFF; --borda-botao: #D8D6CE; --controle: #85827A; --alerta: #B91C1C; --certo: #1F6B32;
    --serifa: "EB Garamond", Garamond, Georgia, serif;
    --sans: "Inter Variable", "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --t-titulo: 1.875rem; --t-marca: 1.25rem; --t-corpo: 1.0625rem; --t-apoio: .9375rem;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fundo: #111; --superficie: #171717; --branco: #1E1E1E; --borda: #2E2E2E; --fio: #75726B;
      --texto: #F1F0EA; --texto-2: #A8A6A0; --link: #60A5FA;
      --botao: #2A2A2A; --borda-botao: #45443F; --controle: #85827A; --alerta: #F87171; --certo: #74D181;
    }
    main { --borda: #3A3A38; }
    .forte .g { background: none; margin-left: -8px; }
  }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh; padding: 20px 20px 48px;
    display: flex; flex-direction: column; align-items: center;
    background: var(--fundo); color: var(--texto);
    font: 400 var(--t-apoio)/1.5 var(--sans); overflow-wrap: break-word; -webkit-font-smoothing: antialiased;
  }
  .folha { width: 100%; max-width: 400px; }
  .marca { display: flex; align-items: center; gap: 8px; min-height: 44px; margin-bottom: 36px; font: 600 var(--t-marca)/1 var(--serifa); letter-spacing: -.01em; }
  .marca svg { display: block; width: 32px; height: 32px; flex: none; margin-left: -4px; }
  h1 { margin: 0 0 10px; font: 600 var(--t-titulo)/1.12 var(--serifa); letter-spacing: -.008em; text-wrap: balance; }
  p { margin: 0 0 20px; text-wrap: pretty; }
  .apoio { margin-bottom: 28px; font-size: var(--t-corpo); color: var(--texto-2); }
  strong { font-weight: 600; }
  .apoio strong { color: var(--texto); font-size: var(--t-apoio); }
  a { color: var(--link); text-decoration-thickness: 1px; text-underline-offset: .2em; }
  a:hover { text-decoration-thickness: 2px; }
  :focus-visible { outline: 3px solid var(--link); outline-offset: 2px; border-radius: 6px; }

  button, .botao {
    display: flex; align-items: center; justify-content: center; gap: 12px; width: 100%; min-height: 48px; padding: 10px 20px;
    border: 1px solid var(--borda-botao); border-radius: 6px; background: var(--superficie); color: var(--texto);
    font: 500 var(--t-apoio)/1.3 var(--sans); text-align: center; text-decoration: none; cursor: pointer;
  }
  button:hover, .botao:hover { border-color: var(--texto-2); }
  .conectar, .forte { min-height: 56px; border-color: transparent; font-weight: 600; font-size: var(--t-corpo); }
  .conectar { background: var(--azul); color: #fff; }
  .conectar:hover { background: var(--azul-forte); border-color: transparent; }
  .forte { background: var(--texto); color: var(--fundo); }
  .forte:hover { background: color-mix(in srgb, var(--texto) 86%, var(--fundo)); border-color: transparent; }
  button.discreto { min-height: 44px; margin-top: 8px; border-color: transparent; background: none; color: var(--texto-2); font-weight: 400; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: .2em; }
  button.discreto:hover { border-color: transparent; color: var(--texto); }
  button.discreto + button.discreto { margin-top: 0; }
  button:disabled { opacity: .6; cursor: progress; }
  .g { display: grid; place-items: center; width: 30px; height: 30px; flex: none; margin-left: -6px; border-radius: 4px; background: #fff; }
  .g svg { display: block; width: 18px; height: 18px; }

  .ou { display: flex; align-items: center; gap: 12px; margin: 24px 0; color: var(--texto-2); }
  .ou::before, .ou::after { content: ""; flex: 1; height: 1px; background: var(--borda); }

  /* na hora do código, o Google e o "ou" saem: fica só o que a pessoa tem de fazer */
  main:has(#form-codigo:not([hidden])) #google, main:has(#form-codigo:not([hidden])) .ou { display: none; }

  label { display: block; margin-bottom: 8px; font-weight: 500; }
  input[type=email], input[type=text] {
    display: block; width: 100%; min-height: 48px; margin-bottom: 12px; padding: 10px 14px;
    border: 1px solid var(--controle); border-radius: 6px; background: var(--branco); color: var(--texto);
    font: 400 var(--t-corpo)/1.3 var(--sans);
  }
  input::placeholder { color: var(--texto-2); opacity: .7; }
  input[aria-invalid=true] { border-color: var(--alerta); box-shadow: 0 0 0 1px var(--alerta); }
  #codigo { font-size: var(--t-marca); font-variant-numeric: tabular-nums; letter-spacing: .3em; text-align: center; }

  label.aceite { display: grid; grid-template-columns: auto 1fr; gap: 14px; align-items: start; margin: 0; padding: 18px 0; border-top: 1px solid var(--borda); cursor: pointer; }
  label.aceite:last-of-type { margin-bottom: 28px; border-bottom: 1px solid var(--borda); }
  label.aceite input { -webkit-appearance: none; appearance: none; display: grid; place-content: center; width: 22px; height: 22px; margin: 0; border: 1.5px solid var(--controle); border-radius: 4px; background: transparent; cursor: pointer; }
  label.aceite input::before { content: ""; width: 13px; height: 13px; background: #fff; clip-path: polygon(14% 52%, 0 66%, 38% 100%, 100% 22%, 86% 9%, 37% 70%); transform: scale(0); }
  label.aceite input:checked { border-color: var(--azul); background: var(--azul); }
  label.aceite input:checked::before { transform: scale(1); }
  @media (hover: hover) { label.aceite:hover input { border-color: var(--texto-2); } label.aceite:hover input:checked { border-color: var(--azul); } }
  label.aceite small { display: block; margin-top: 4px; font-size: 1em; font-weight: 400; color: var(--texto-2); }

  .miudo { margin: 32px 0 0; padding-top: 20px; border-top: 1px solid var(--borda); color: var(--texto-2); }
  #aviso { margin-bottom: 20px; padding: 12px 14px; border-left: 3px solid var(--alerta); border-radius: 0 6px 6px 0; background: var(--superficie); }
  #aviso[role=status], #aviso[data-tom=certo] { border-left-color: var(--certo); }
  #aviso[data-tom=erro] { border-left-color: var(--alerta); }
  form #aviso { margin: 12px 0 0; }

  @media (min-width: 600px) {
    body { padding: clamp(40px, 11vh, 120px) 32px 64px; }
    .folha { max-width: 480px; }
    .marca { margin-bottom: 20px; padding-inline: 41px; }
    main { padding: 40px; border: 1px solid var(--borda); border-radius: 10px; background: var(--branco); }
  }
  @media (min-width: 1080px) { :root { --t-titulo: 2.125rem; --t-marca: 1.625rem; } .marca svg { width: 40px; height: 40px; } }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: .01ms !important; } }
`;

// O símbolo da marca, como no cabeçalho do site: as seis cores e a face que segue a cor do texto.
const SIMBOLO = `<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path d="M24.7 12h20.3v7h-20.3z" fill="#EA2D29"/><path d="M5 12h20v7h-20z" fill="#F28423"/><path d="M5 19h7v13.3h-7z" fill="#F7E614"/><path d="M5 32h7v13h-7z" fill="#46AE4B"/><path d="M5 45h20.3v7h-20.3z" fill="#2B76B9"/><path d="M25 45h20v7h-20z" fill="#6C388B"/><path d="M45 12L61.79 13.80V60.66L45 52z" fill="currentColor"/></svg>`;

// O G do Google, nas cores dele, sobre a pastilha branca que a marca pede.
const G_DO_GOOGLE = `<span class="g"><svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"/><path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"/><path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"/></svg></span>`;

function moldura(titulo: string, corpo: string): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapar(titulo)} · Advocacia Aberta</title>
<link rel="icon" href="/arquivos/favicon.svg" type="image/svg+xml">
<style>${ESTILO}</style>
</head>
<body>
<div class="folha">
<div class="marca">${SIMBOLO}<span>Advocacia Aberta</span></div>
<main>
${corpo}
</main>
</div>
<script type="module" src="/app.js"></script>
</body>
</html>`;
}

export function paginaEntrar(opcoes: { google: boolean; codigo: boolean; conectando: boolean }): string {
  // O azul é só do botão que conecta; quem veio ver a própria conta recebe o botão escuro.
  const principal = opcoes.conectando ? "conectar" : "forte";
  const botaoGoogle = opcoes.google
    ? `<button id="google" class="${principal}" type="button">${G_DO_GOOGLE}<span>Entrar com Google</span></button>${opcoes.codigo ? `\n<div class="ou">ou</div>` : ""}`
    : "";
  // Sem como enviar o código, a tela não oferece o que não consegue cumprir.
  const formularios = opcoes.codigo
    ? `<form id="form-email">
  <label for="email">${opcoes.google ? "Receber um código por e-mail" : "Seu e-mail"}</label>
  <input id="email" type="email" autocomplete="email" inputmode="email" required placeholder="voce@exemplo.com.br">
  <button type="submit"${opcoes.google ? "" : ` class="${principal}"`}>Enviar código</button>
</form>
<form id="form-codigo" hidden>
  <p>Enviamos um código de 6 dígitos para <strong id="destino"></strong>. Ele vale por 10 minutos.</p>
  <label for="codigo">Código</label>
  <input id="codigo" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" required>
  <button type="submit" class="${principal}">Entrar</button>
  <button id="reenviar" type="button" class="discreto">Enviar outro código</button>
  <button id="trocar-email" type="button" class="discreto">Usar outro e-mail</button>
</form>`
    : "";
  return moldura(
    "Entrar",
    `<h1>${opcoes.conectando ? "Entre para conectar" : "Entrar"}</h1>
<p class="apoio">${opcoes.conectando ? "A Advocacia Aberta pede que você se identifique para usar a pesquisa no seu assistente. É gratuito." : "Entre para ver a sua conta."}</p>
<div id="aviso" role="alert" hidden></div>
${botaoGoogle}
${formularios}
<p class="miudo">Ao entrar, você concorda com a <a href="https://advocaciaaberta.org/privacidade/" target="_blank" rel="noopener">política de privacidade</a>. Guardamos o seu e-mail e a contagem de quanto você usa cada ferramenta. Não guardamos o que você pesquisa.</p>`,
  );
}

function camposDosAceites(estado: Record<Finalidade, boolean>): string {
  return `<label class="aceite">
  <input id="boletim" type="checkbox"${estado.boletim ? " checked" : ""}>
  <span>Quero receber o boletim por e-mail<small>As mudanças de lei e de jurisprudência da semana. Dá para sair a qualquer momento.</small></span>
</label>
<label class="aceite">
  <input id="contato_apolus" type="checkbox"${estado.contato_apolus ? " checked" : ""}>
  <span>A Apolus pode entrar em contato comigo<small>A Apolus patrocina a Advocacia Aberta e implementa IA em escritórios. Sem este aceite, ela não recebe o seu contato.</small></span>
</label>`;
}

export function paginaAutorizar(opcoes: { email: string; programa: string; destino: string; aceites: Record<Finalidade, boolean> }): string {
  return moldura(
    "Conectar",
    `<h1>Conectar ${escapar(opcoes.programa)}</h1>
<p class="apoio">Você entrou como <strong>${escapar(opcoes.email)}</strong>. Os dois itens abaixo são opcionais.</p>
<p class="miudo">O nome acima é o que o programa informou. Ao continuar, a conexão é entregue a <strong>${escapar(opcoes.destino)}</strong>.</p>
<form id="form-aceites">
${camposDosAceites(opcoes.aceites)}
  <button type="submit" class="conectar">Continuar</button>
  <div id="aviso" role="alert" hidden></div>
  <button id="recusar" type="button" class="discreto">Cancelar</button>
</form>`,
  );
}

export function paginaConta(opcoes: { email: string; aceites: Record<Finalidade, boolean>; uso: ResumoDoUso }): string {
  const uso = opcoes.uso;
  const blocoDoUso =
    uso.total === 0
      ? `<p>Ainda não há pesquisa feita com esta conta.</p>`
      : `<p><strong>${uso.total}</strong> pesquisas em ${uso.dias} dia(s), desde ${escapar(uso.desde ?? "")}. Nos últimos 30 dias: ${uso.ultimos30}. Último dia com uso: ${escapar(uso.ultimoDia ?? "")}.</p>
<details><summary>Por ferramenta</summary><ul>${uso.porFerramenta.map((f) => `<li>${escapar(f.nome)}: ${f.chamadas}</li>`).join("")}</ul></details>`;
  return moldura(
    "Sua conta",
    `<h1>Sua conta</h1>
<p class="apoio">Você entrou como <strong>${escapar(opcoes.email)}</strong>.</p>
<h2>Quanto você usou</h2>
${blocoDoUso}
<p class="miudo">Contamos quantas pesquisas você fez, por dia e por ferramenta. Não guardamos o que você pesquisou.</p>
<h2>Notícias</h2>
<form id="form-aceites" data-modo="conta">
${camposDosAceites(opcoes.aceites)}
  <button type="submit" class="forte">Salvar</button>
  <div id="aviso" role="status" hidden></div>
</form>
<h2>Conta</h2>
<button id="sair" type="button" class="discreto">Sair</button>
<button id="apagar" type="button" class="discreto">Apagar a conta</button>
<dialog id="confirmacao-apagar">
  <h2>Apagar a conta?</h2>
  <p>Apagamos o seu e-mail, os aceites, a contagem de uso e as conexões dos seus programas. Não dá para desfazer.</p>
  <div id="aviso-apagar" role="alert" hidden></div>
  <button id="confirmar-apagar" type="button" class="forte">Apagar a conta</button>
  <button id="cancelar-apagar" type="button" class="discreto">Cancelar</button>
</dialog>`,
  );
}

/** Depois de apagar: não há mais sessão nem conta. */
export function paginaContaApagada(): string {
  return moldura(
    "Conta apagada",
    `<h1>Conta apagada</h1>
<p class="apoio">Apagamos a sua conta. Os programas que você conectou deixam de ter acesso em até uma hora.</p>`,
  );
}

// As duas telas abaixo têm frase PROVISÓRIA, curta e factual, à espera do sim do Emidio.

/** Quando o login com o Google não se conclui (a pessoa desistiu ou o Google recusou). `voltar` é o endereço para tentar de novo. */
export function paginaNaoEntrou(opcoes: { voltar: string; conectando: boolean }): string {
  return moldura(
    "Entrar",
    `<h1>O login não foi concluído</h1>
<p class="apoio">A entrada com o Google foi interrompida antes do fim.</p>
<a class="botao ${opcoes.conectando ? "conectar" : "forte"}" href="${escapar(opcoes.voltar)}">Tentar de novo</a>`,
  );
}

/** Depois de conectar, quando o programa não traz a pessoa de volta sozinho. */
export function paginaConectado(opcoes: { programa: string }): string {
  return moldura(
    "Conectado",
    `<h1>Conexão feita</h1>
<p class="apoio">A conexão com ${escapar(opcoes.programa)} está ativa. Você pode fechar esta janela.</p>`,
  );
}
