/** As três telas do serviço: entrar, aceites (ao conectar) e conta. HTML simples, sem framework. */

import { VERSAO_DO_TEXTO, type Finalidade } from "./aceites";
import type { Conexao } from "./conexoes";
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
    --botao: #FFF; --borda-botao: #D8D6CE; --controle: #85827A; --alerta: #B91C1C; --sobre-alerta: #FFF; --certo: #1F6B32;
    --serifa: "EB Garamond", Garamond, Georgia, serif;
    --sans: "Inter Variable", "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --t-titulo: 1.875rem; --t-marca: 1.25rem; --t-corpo: 1.0625rem; --t-apoio: .9375rem;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fundo: #111; --superficie: #171717; --branco: #1E1E1E; --borda: #2E2E2E; --fio: #75726B;
      --texto: #F1F0EA; --texto-2: #A8A6A0; --link: #60A5FA;
      --botao: #2A2A2A; --borda-botao: #45443F; --controle: #85827A; --alerta: #F87171; --sobre-alerta: #111; --certo: #74D181;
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
  .junto { white-space: nowrap; }
  label.aceite small { display: block; margin-top: 4px; font-size: 1em; font-weight: 400; color: var(--texto-2); }

  .miudo { margin: 32px 0 0; padding-top: 20px; border-top: 1px solid var(--borda); color: var(--texto-2); }
  #aviso, #aviso-apagar, #aviso-conexoes { margin-bottom: 20px; padding: 12px 14px; border-left: 3px solid var(--alerta); border-radius: 0 6px 6px 0; background: var(--superficie); }
  #aviso[role=status], #aviso[data-tom=certo] { border-left-color: var(--certo); }
  #aviso[data-tom=erro] { border-left-color: var(--alerta); }
  form #aviso { margin: 12px 0 0; }

  /* ── A página de conta: largura de página, o uso à esquerda e as escolhas ao lado ── */
  .conta { padding: 0; align-items: stretch; --t-numero: 2.75rem; --lei: #1F6B32; --stj: #9A4A06; --stf: #5E2D7A; --trilha: #EBEAE3; }
  .largura { width: 100%; max-width: 1048px; margin-inline: auto; padding-inline: 20px; }
  .topo { border-bottom: 1px solid var(--borda); }
  .topo .largura { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 64px; padding-block: 10px; }
  .conta .marca { margin: 0; padding: 0; color: inherit; text-decoration: none; }
  .conta button { width: auto; }
  .sair { gap: 8px; min-height: 44px; padding: 8px 14px; background: none; }
  .sair svg, .sigilo svg, summary svg { display: block; width: 16px; height: 16px; flex: none; }
  .conta main { padding: 28px 20px 56px; border: 0; border-radius: 0; background: none; }
  .cabeca { display: flex; flex-direction: column; gap: 8px; margin-bottom: 24px; padding-bottom: 24px; border-bottom: 1px solid var(--borda); }
  .cabeca h1 { margin: 0; }
  .cabeca p { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
  .grade, .lado { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; align-items: start; }
  .cartao { border: 1px solid var(--borda); border-radius: 6px; background: var(--branco); }
  .cartao > header { padding: 20px 20px 16px; border-bottom: 1px solid var(--borda); }
  h2 { margin: 0; font: 600 var(--t-marca)/1.2 var(--serifa); letter-spacing: -.008em; }
  h3 { margin: 0; font: 600 var(--t-corpo)/1.3 var(--sans); }
  .cartao > header p { margin: 4px 0 0; color: var(--texto-2); }
  .sigilo { display: flex; align-items: flex-start; gap: 10px; padding: 12px 20px; border-bottom: 1px solid var(--borda); background: var(--superficie); color: var(--texto-2); }
  .sigilo svg { margin-top: 3px; color: var(--texto); }
  .sigilo p { margin: 0; }
  .metricas { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-bottom: 1px solid var(--borda); }
  .metricas div { padding: 18px 20px; }
  .metricas div:first-child { grid-column: 1 / -1; border-bottom: 1px solid var(--borda); }
  .metricas div:nth-child(3) { border-left: 1px solid var(--borda); }
  .metricas b { display: block; font: 600 var(--t-titulo)/1.05 var(--serifa); font-variant-numeric: lining-nums tabular-nums; }
  .metricas div:first-child b { font-size: var(--t-numero); }
  .metricas span { display: block; margin-top: 6px; color: var(--texto-2); text-wrap: balance; }
  .periodo { display: grid; gap: 8px; margin: 0; padding: 14px 20px; border-bottom: 1px solid var(--borda); background: var(--fundo); }
  .periodo div { display: flex; flex-direction: column; gap: 2px; }
  .periodo dt { color: var(--texto-2); }
  .periodo dd { margin: 0; font-weight: 500; font-variant-numeric: tabular-nums; }
  .por-ferramenta { padding: 20px; }
  .por-ferramenta > div { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; margin-bottom: 16px; }
  .legenda { display: flex; flex-wrap: wrap; gap: 12px; margin: 0; color: var(--texto-2); }
  .legenda span { display: inline-flex; align-items: center; gap: 6px; }
  .legenda i { width: 8px; height: 8px; border-radius: 1px; background: var(--cor, var(--texto-2)); }
  .lei { --cor: var(--lei); } .stj { --cor: var(--stj); } .stf { --cor: var(--stf); }
  .ferramentas { display: grid; gap: 14px; margin: 0; padding: 0; list-style: none; }
  .ferramentas li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 12px; --cor: var(--texto-2); }
  .ferramentas li.lei { --cor: var(--lei); } .ferramentas li.stj { --cor: var(--stj); } .ferramentas li.stf { --cor: var(--stf); }
  .ferramentas b { font-weight: 500; font-variant-numeric: tabular-nums; }
  .ferramentas progress { grid-column: 1 / -1; -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 5px; border: 0; border-radius: 1px; background: var(--trilha); overflow: hidden; }
  .ferramentas progress::-webkit-progress-bar { background: var(--trilha); }
  .ferramentas progress::-webkit-progress-value { background: var(--cor); border-radius: 1px; }
  .ferramentas progress::-moz-progress-bar { background: var(--cor); border-radius: 1px; }
  .pe { margin: 0; padding: 13px 20px; border-top: 1px solid var(--borda); color: var(--texto-2); }
  #lista-conexoes { margin: 0; padding: 0 20px; list-style: none; }
  #lista-conexoes li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 16px; padding: 14px 0; }
  #lista-conexoes li + li { border-top: 1px solid var(--borda); }
  #lista-conexoes strong { font-weight: 500; overflow-wrap: anywhere; }
  #lista-conexoes small { grid-column: 1 / -1; font-size: 1em; color: var(--texto-2); text-wrap: balance; }
  #lista-conexoes button { grid-column: 2; grid-row: 1; min-width: 124px; min-height: 44px; padding: 8px 14px; background: var(--branco); }
  #lista-conexoes button[data-confirmar] { border-color: var(--alerta); color: var(--alerta); font-weight: 600; }
  #aviso-conexoes { margin: 0 20px 20px; color: var(--texto); }
  #titulo-conexoes:focus { outline: none; }
  #conexoes-vazio { padding: 20px; color: var(--texto-2); }
  #conexoes-vazio p { margin: 0; }
  .vazio { padding: 28px 20px 24px; }
  .vazio b { display: block; margin-bottom: 12px; font: 600 var(--t-numero)/1 var(--serifa); font-variant-numeric: lining-nums; color: var(--texto-2); }
  .vazio p { max-width: 48ch; margin: 8px 0 0; color: var(--texto-2); }
  .conta #form-aceites { padding: 0 20px 20px; }
  .conta label.aceite:first-of-type { border-top: 0; }
  .conta label.aceite:last-of-type { margin-bottom: 20px; }
  .conta label.aceite input::before { background: var(--fundo); }
  .conta label.aceite input:checked, .conta label.aceite:hover input:checked { border-color: var(--texto); background: var(--texto); }
  .conta #form-aceites .forte { width: 100%; min-height: 48px; font-size: var(--t-apoio); }
  details { border: 1px solid var(--borda); border-radius: 6px; }
  summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; padding: 12px 20px; border-radius: 6px; color: var(--texto-2); font-weight: 500; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary:hover { color: var(--texto); }
  details[open] summary { border-bottom: 1px solid var(--borda); border-radius: 6px 6px 0 0; background: var(--superficie); color: var(--texto); }
  details[open] summary svg { transform: rotate(180deg); }
  .encerrar { padding: 18px 20px 20px; border-radius: 0 0 6px 6px; background: var(--branco); }
  .encerrar p, dialog p { margin: 0 0 12px; color: var(--texto-2); }
  .encerrar ul, dialog ul { display: grid; gap: 4px; margin: 0 0 12px; padding-left: 20px; }
  .encerrar strong { color: var(--alerta); font-weight: 500; }
  #apagar { margin-top: 4px; border-color: color-mix(in srgb, var(--alerta) 45%, var(--branco)); background: var(--branco); color: var(--alerta); }
  #apagar:hover { border-color: var(--alerta); }
  dialog { width: min(460px, calc(100% - 32px)); padding: 0; border: 1px solid var(--borda); border-top: 3px solid var(--alerta); border-radius: 6px; background: var(--branco); color: var(--texto); }
  dialog::backdrop { background: rgb(0 0 0 / .6); }
  dialog > div:first-child { padding: 24px 20px 8px; }
  dialog h2 { margin-bottom: 12px; }
  dialog ul { padding: 12px 14px 12px 32px; border: 1px solid var(--borda); border-radius: 6px; background: var(--superficie); }
  dialog label { margin-top: 16px; font-weight: 400; color: var(--texto-2); }
  dialog label strong { color: var(--texto); overflow-wrap: anywhere; }
  .acoes { display: flex; flex-direction: column; gap: 10px; padding: 16px 20px 20px; border-top: 1px solid var(--borda); background: var(--fundo); }
  .conta .acoes button { width: 100%; }
  .perigo { border-color: transparent; background: var(--alerta); color: var(--sobre-alerta); font-weight: 600; }
  .perigo:hover { border-color: transparent; background: color-mix(in srgb, var(--alerta) 88%, var(--texto)); }
  .perigo:disabled { opacity: .4; cursor: not-allowed; }
  @media (prefers-color-scheme: dark) { .conta { --lei: #43A45D; --stj: #DF8635; --stf: #AE7BD1; --trilha: #2C2B28; } }
  @media (min-width: 560px) {
    .metricas { grid-template-columns: 1.2fr 1fr .8fr; }
    .metricas div:first-child { grid-column: auto; border-bottom: 0; }
    .metricas div + div { border-left: 1px solid var(--borda); }
    .periodo { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    .acoes { flex-direction: row; justify-content: flex-end; }
    .conta .acoes button { width: auto; }
  }
  @media (min-width: 860px) {
    .largura, .conta main { padding-inline: 24px; }
    .conta main { padding-top: 40px; padding-bottom: 72px; }
    .cabeca { flex-direction: row; align-items: baseline; justify-content: space-between; margin-bottom: 28px; }
    .grade { grid-template-columns: minmax(0, 1.38fr) minmax(300px, .92fr); gap: 28px; }
    .cartao > header, .sigilo, .periodo, .por-ferramenta, .pe, .vazio, #lista-conexoes, #conexoes-vazio { padding-inline: 24px; }
    #aviso-conexoes { margin-inline: 24px; }
    .metricas div { padding: 22px 24px; }
    .conta #form-aceites { padding: 0 24px 24px; }
    .conta #form-aceites .forte { width: auto; min-width: 132px; }
  }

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

const CABECA = (titulo: string): string => `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapar(titulo)} · Advocacia Aberta</title>
<link rel="icon" href="/arquivos/favicon.svg" type="image/svg+xml">
<style>${ESTILO}</style>
</head>`;

function moldura(titulo: string, corpo: string): string {
  return `${CABECA(titulo)}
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

// A página de conta usa a largura da página: a marca e o Sair no alto, o conteúdo em grade.
const ICONE_SAIR = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 5l3 3-3 3M6.5 8H13" stroke="currentColor" stroke-width="1.4"/></svg>`;
const ICONE_CADEADO = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 7.25v-2a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" stroke-width="1.3"/></svg>`;
const ICONE_SETA = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5"/></svg>`;

function molduraDaConta(titulo: string, corpo: string): string {
  return `${CABECA(titulo)}
<body class="conta">
<header class="topo">
<div class="largura">
<a class="marca" href="https://advocaciaaberta.org/">${SIMBOLO}<span>Advocacia Aberta</span></a>
<button id="sair" type="button" class="sair">${ICONE_SAIR}<span>Sair</span></button>
</div>
</header>
<main class="largura">
${corpo}
</main>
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
  <label for="email">${opcoes.google ? "Receba um código por e-mail" : "Seu e-mail"}</label>
  <input id="email" type="email" autocomplete="email" inputmode="email" required placeholder="voce@exemplo.com.br">
  <button type="submit"${opcoes.google ? "" : ` class="${principal}"`}>Enviar código</button>
</form>
<form id="form-codigo" hidden>
  <p>Um código de 6 dígitos foi enviado para <strong id="destino"></strong> e vale por 10 minutos.</p>
  <label for="codigo">Código</label>
  <input id="codigo" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" required>
  <button type="submit" class="${principal}">Entrar</button>
  <button id="reenviar" type="button" class="discreto">Enviar outro código</button>
  <button id="trocar-email" type="button" class="discreto">Usar outro e-mail</button>
</form>`
    : "";
  return moldura(
    "Entrar",
    `<h1>${opcoes.conectando ? "Entrar para conectar o acervo" : "Entrar"}</h1>
<p class="apoio">${opcoes.conectando ? "Entre com sua conta do Google para usar o acervo no seu assistente, sem custo." : "Entre para ver sua conta e mudar suas escolhas."}</p>
<div id="aviso" role="alert" hidden></div>
${botaoGoogle}
${formularios}
<p class="miudo">Ficam guardados o seu e-mail, o seu nome e quanto você usa cada ferramenta. O que você pesquisa não é registrado, e o resto está na <a href="https://advocaciaaberta.org/privacidade/" target="_blank" rel="noopener">Política de Privacidade</a>.</p>`,
  );
}

function camposDosAceites(estado: Record<Finalidade, boolean>): string {
  return `<label class="aceite">
  <input id="boletim" type="checkbox"${estado.boletim ? " checked" : ""}>
  <span>Quero receber por <span class="junto">e-mail</span> as mudanças na lei, no STJ e no STF.<small>O e-mail chega nas semanas em que houver mudança, no máximo uma vez por semana, e você cancela com um clique.</small></span>
</label>
<label class="aceite">
  <input id="contato_apolus" type="checkbox"${estado.contato_apolus ? " checked" : ""}>
  <span>A Apolus pode me procurar por <span class="junto">e-mail</span> para falar de inteligência artificial no meu escritório ou departamento jurídico.<small>A Apolus hospeda a Advocacia Aberta e implementa inteligência artificial em escritórios de advocacia e departamentos jurídicos. Se você marcar, a Apolus recebe o seu nome e o seu e-mail. Você desmarca quando quiser na sua conta.</small></span>
</label>`;
}

export function paginaAutorizar(opcoes: { email: string; programa: string; destino: string; aceites: Record<Finalidade, boolean> }): string {
  return moldura(
    "Conectar",
    `<h1>Conectar ${escapar(opcoes.programa)}</h1>
<p class="apoio">Você entrou como <strong>${escapar(opcoes.email)}</strong>. As duas escolhas abaixo são opcionais e a conexão funciona sem elas.</p>
<p class="miudo">O nome ${escapar(opcoes.programa)} foi informado pelo próprio assistente. Ao continuar, a conexão vai para <strong>${escapar(opcoes.destino)}</strong>.</p>
<form id="form-aceites" data-versao="${VERSAO_DO_TEXTO}">
${camposDosAceites(opcoes.aceites)}
  <button type="submit" class="conectar">Continuar</button>
  <div id="aviso" role="alert" hidden></div>
  <button id="recusar" type="button" class="discreto">Cancelar</button>
</form>`,
  );
}

// O nome de gente de cada ferramenta do catálogo. Nome que não está aqui aparece como veio.
const NOME_DA_FERRAMENTA: Record<string, string> = {
  buscar_legislacao: "Legislação",
  buscar_sumula: "Súmulas",
  buscar_tema: "Temas repetitivos e de relevância do STJ",
  buscar_tema_rg: "Temas de repercussão geral do STF",
  buscar_tese: "Jurisprudência em Teses do STJ",
  buscar_informativo: "Informativos",
  buscar_espelho: "Acórdãos do STJ",
  buscar_novidades: "Novidades",
  cobertura_da_base: "Cobertura do acervo",
};

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const numero = (n: number): string => n.toLocaleString("pt-BR");
/** "2026-12-03" vira "3 de dezembro de 2026". A data é partida como texto, sem fuso. */
function porExtenso(data: string): string {
  const [ano, mes, dia] = data.split("-").map(Number);
  if (!ano || !mes || !dia || !MESES[mes - 1]) return data;
  return `${dia === 1 ? "1º" : dia} de ${MESES[mes - 1]} de ${ano}`;
}

// A cor da barra diz de onde vem o texto: lei, STJ ou STF. O que junta mais de uma fonte fica neutro.
const FONTE_DA_FERRAMENTA: Record<string, string> = {
  buscar_legislacao: "lei",
  buscar_tema: "stj",
  buscar_tese: "stj",
  buscar_espelho: "stj",
  buscar_tema_rg: "stf",
};

// O texto vem de login/texto_login_v5.md (cérebro de marketing); não se ajusta frase à mão.
function blocoDoUso(uso: ResumoDoUso): string {
  const topo = `<header>
<h2 id="titulo-uso">Uso do acervo</h2>
<p>Consultas feitas pelos assistentes que você conectou.</p>
</header>
<div class="sigilo">${ICONE_CADEADO}<p>A contagem guarda quantas consultas você fez. O que você pesquisa não é registrado.</p></div>`;
  if (uso.total <= 0) {
    return `<section class="cartao" aria-labelledby="titulo-uso">
${topo}
<div class="vazio">
<b aria-hidden="true">0</b>
<h3>Nenhuma consulta até agora</h3>
<p>Veja os passos de conectar em <a href="https://advocaciaaberta.org/#conectar">advocaciaaberta.org/#conectar</a>.</p>
</div>
</section>`;
  }
  const periodo = uso.desde && uso.ultimoDia
    ? `<dl class="periodo">
<div><dt>Primeiro dia com uso</dt><dd>${porExtenso(uso.desde)}</dd></div>
<div><dt>Último dia com uso</dt><dd>${porExtenso(uso.ultimoDia)}</dd></div>
</dl>`
    : "";
  const maior = Math.max(1, ...uso.porFerramenta.map((f) => f.chamadas));
  const linhas = uso.porFerramenta
    .map((f) => {
      const fonte = FONTE_DA_FERRAMENTA[f.nome];
      return `<li${fonte ? ` class="${fonte}"` : ""}><span>${escapar(NOME_DA_FERRAMENTA[f.nome] ?? f.nome)}</span><b>${numero(f.chamadas)}</b><progress value="${f.chamadas}" max="${maior}" aria-hidden="true"></progress></li>`;
    })
    .join("\n");
  // A legenda só nomeia as cores que aparecem nas barras, e o cinza também tem nome.
  const presentes = new Set(uso.porFerramenta.map((f) => FONTE_DA_FERRAMENTA[f.nome] ?? ""));
  const legenda = ([["lei", "Lei"], ["stj", "STJ"], ["stf", "STF"], ["", "Outras"]] as const)
    .filter(([classe]) => presentes.has(classe))
    .map(([classe, nome]) => `<span${classe ? ` class="${classe}"` : ""}><i></i>${nome}</span>`)
    .join("");
  const porFerramenta = uso.porFerramenta.length
    ? `<div class="por-ferramenta">
<div>
<h3>Por ferramenta</h3>
<p class="legenda" aria-hidden="true">${legenda}</p>
</div>
<ol class="ferramentas">
${linhas}
</ol>
</div>`
    : "";
  return `<section class="cartao" aria-labelledby="titulo-uso">
${topo}
<div class="metricas">
<div><b>${numero(uso.total)}</b><span>${uso.total === 1 ? "consulta no total" : "consultas no total"}</span></div>
<div><b>${numero(uso.ultimos30)}</b><span>nos últimos 30 dias</span></div>
<div><b>${numero(uso.dias)}</b><span>${uso.dias === 1 ? "dia com uso" : "dias com uso"}</span></div>
</div>
${periodo}
${porFerramenta}
<p class="pe">Uma consulta pode levar alguns minutos para aparecer na contagem.</p>
</section>`;
}

/**
 * Os assistentes conectados, um item por `client_id` (dois com o mesmo nome são duas linhas).
 * MARCAÇÃO PROVISÓRIA: só o que o cliente.ts precisa para funcionar, com as classes que já
 * existem. O contrato com o cliente.ts: `#conexoes` (a seção), `#lista-conexoes` (a lista,
 * ausente quando não há conexão), `li[data-conexao]`, `button[data-desconectar]` com
 * `data-rotulo-confirmar`, `#conexoes-vazio` (nasce `hidden` quando há conexão) e
 * `#aviso-conexoes`, que leva em `data-erro` e `data-sem-sessao` as frases de falha.
 * O nome é autodeclarado pelo assistente: sai sempre escapado.
 */
function blocoDasConexoes(conexoes: readonly Conexao[]): string {
  const SEM_NOME = "Assistente sem nome"; // TEXTO PROVISÓRIO
  // O último acesso (dia em que o assistente renovou o acesso) não aparece: confunde com a última consulta.
  const itens = conexoes
    .map((c, i) => {
      const id = escapar(c.id);
      // TEXTO PROVISÓRIO: "Conectado desde", "Desconectar" e "Confirmar".
      return `<li data-conexao="${id}"><strong id="conexao-${i}">${escapar(c.nome || SEM_NOME)}</strong><button type="button" data-desconectar="${id}" data-rotulo-confirmar="Confirmar" aria-describedby="conexao-${i}">Desconectar</button><small>Conectado desde ${porExtenso(c.desde)}</small></li>`;
    })
    .join("\n");
  const lista = conexoes.length ? `<ul id="lista-conexoes">\n${itens}\n</ul>\n` : "";
  // TEXTO PROVISÓRIO: o título, o apoio, o estado vazio e as duas frases de falha.
  return `<section id="conexoes" class="cartao" aria-labelledby="titulo-conexoes">
<header>
<h2 id="titulo-conexoes">Assistentes conectados</h2>${conexoes.length ? `
<p>O assistente desconectado perde o acesso em até uma hora. A contagem de uso continua na conta.</p>` : ""}
</header>
${lista}<p id="aviso-conexoes" role="alert" hidden data-erro="O assistente não foi desconectado. Tente de novo em instantes." data-sem-sessao="A sessão acabou. Entre de novo para desconectar o assistente."></p>
<div id="conexoes-vazio" class="vazio"${conexoes.length ? " hidden" : ""}>
<p>Nenhum assistente conectado</p>
</div>
</section>`;
}

export function paginaConta(opcoes: { email: string; aceites: Record<Finalidade, boolean>; uso: ResumoDoUso; conexoes: readonly Conexao[] }): string {
  // O texto vem de login/texto_login_v5.md (cérebro de marketing); não se ajusta frase à mão.
  // Apagar pede três gestos: abrir a dobra, apertar o botão e digitar o próprio e-mail. O botão final nasce
  // desligado, e quem o liga é o cliente.ts, quando o texto de #confirmar-email bate com data-email.
  const email = escapar(opcoes.email);
  // Mostrada pelo cliente.ts quando o servidor recusa apagar porque o login é antigo.
  const LOGIN_ANTIGO = "Para apagar a conta, entre de novo."; // TEXTO PROVISÓRIO
  return molduraDaConta(
    "Sua conta",
    `<div class="cabeca">
<h1>Sua conta</h1>
<p>${email}</p>
</div>
<div class="grade">
${blocoDoUso(opcoes.uso)}
<div class="lado">
<section class="cartao" aria-labelledby="titulo-noticias">
<header>
<h2 id="titulo-noticias">Notícias e contato</h2>
<p>As duas escolhas são opcionais.</p>
</header>
<form id="form-aceites" data-modo="conta" data-versao="${VERSAO_DO_TEXTO}">
${camposDosAceites(opcoes.aceites)}
  <button type="submit" class="forte">Salvar</button>
  <div id="aviso" role="status" hidden></div>
</form>
</section>
${blocoDasConexoes(opcoes.conexoes)}
<details>
<summary><span>Apagar a conta</span>${ICONE_SETA}</summary>
<div class="encerrar">
<p>Os assistentes conectados perdem o acesso em até uma hora. Depois de apagar, não dá para desfazer.</p>
<button id="apagar" type="button">Apagar a minha conta</button>
</div>
</details>
</div>
</div>
<dialog id="confirmacao-apagar" aria-labelledby="titulo-apagar" data-email="${email}">
<div>
  <h2 id="titulo-apagar">Apagar a conta?</h2>
  <p>Apagar a conta remove:</p>
  <ul>
  <li>o seu e-mail, o seu nome e as duas escolhas</li>
  <li>a contagem de uso ligada à sua conta</li>
  <li>as conexões dos seus assistentes</li>
  </ul>
  <label for="confirmar-email">Digite o e-mail da conta para confirmar.</label>
  <input id="confirmar-email" type="email" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="email">
  <div id="aviso-apagar" role="alert" hidden data-login-antigo="${LOGIN_ANTIGO}"></div>
</div>
<div class="acoes">
  <button id="cancelar-apagar" type="button" autofocus>Cancelar</button>
  <button id="confirmar-apagar" type="button" class="perigo" disabled>Apagar a conta</button>
</div>
</dialog>`,
  );
}

/** Depois de apagar a conta: sem sessão e sem dados da pessoa. */
export function paginaContaApagada(): string {
  return moldura(
    "Conta apagada",
    `<h1>Conta apagada</h1>
<p class="apoio">Sua conta, as duas escolhas e a contagem de uso ligada à conta foram apagadas. Por até 90 dias, sobra no registro da máquina uma soma de uso sem nome nem e-mail. Os assistentes que você conectou perdem o acesso em até uma hora.</p>
<a class="botao" href="https://advocaciaaberta.org/">Ir para o site</a>`,
  );
}

/** Quando o login com o Google não se conclui (a pessoa desistiu ou o Google recusou). `voltar` é o endereço para tentar de novo. */
export function paginaNaoEntrou(opcoes: { voltar: string; conectando: boolean }): string {
  return moldura(
    "Entrar",
    `<h1>A entrada não foi concluída</h1>
<p class="apoio">A entrada com o Google parou antes do fim.</p>
<a class="botao ${opcoes.conectando ? "conectar" : "forte"}" href="${escapar(opcoes.voltar)}">Tentar de novo</a>`,
  );
}

/** Depois de conectar, quando o programa não traz a pessoa de volta sozinho. */
export function paginaConectado(opcoes: { programa: string }): string {
  return moldura(
    "Conectado",
    `<h1>Conexão feita</h1>
<p class="apoio">A conexão com ${escapar(opcoes.programa)} está ativa. Você já pode fechar esta janela.</p>`,
  );
}
