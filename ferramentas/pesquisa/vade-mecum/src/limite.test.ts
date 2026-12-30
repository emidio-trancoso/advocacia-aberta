import { expect, test } from "bun:test";
import type { Ator } from "./identidade.js";
import { JANELA_MS, LimiteDeTaxa } from "./limite.js";

const comIdentificador = (subject: string): Ator => ({
  chave: `openai:${subject}`,
  origem: "openai-subject",
  cliente: "ChatGPT",
  identificaPessoa: true,
});
const semIdentificador = (ip: string): Ator => ({
  chave: `ip:${ip}`,
  origem: "ip",
  cliente: "claude.ai",
  identificaPessoa: false,
});

function limite(porAtor: number, porOrigem: number) {
  let agora = 1_000_000;
  const l = new LimiteDeTaxa(porAtor, porOrigem, () => agora);
  return { l, avancar: (ms: number) => (agora += ms) };
}

test("o mesmo identificador para na cota do ator", () => {
  const { l } = limite(3, 10);
  const vereditos = Array.from({ length: 5 }, () => l.conferir(comIdentificador("a"), "203.0.113.7"));
  expect(vereditos.map((v) => v.excedeu)).toEqual([false, false, false, true, true]);
  expect(vereditos[3]!.motivo).toBe("ator");
});

test("trocar o identificador a cada requisição não abre cota nova: o IP tem teto", () => {
  const { l } = limite(3, 10);
  const vereditos = Array.from({ length: 14 }, (_, i) => l.conferir(comIdentificador(`rotativo-${i}`), "203.0.113.7"));
  expect(vereditos.filter((v) => !v.excedeu)).toHaveLength(10);
  expect(vereditos.slice(10).every((v) => v.excedeu && v.motivo === "origem")).toBe(true);
});

test("o teto de um IP não alcança quem chega por outro", () => {
  const { l } = limite(3, 4);
  for (let i = 0; i < 6; i++) l.conferir(comIdentificador(`rotativo-${i}`), "203.0.113.7");
  expect(l.conferir(comIdentificador("outra-pessoa"), "198.51.100.9").excedeu).toBe(false);
});

test("várias pessoas no mesmo IP, cada uma dentro da cota, passam enquanto o teto do IP não chega", () => {
  const { l } = limite(3, 10);
  const vereditos = ["a", "b", "c"].flatMap((s) => [1, 2, 3].map(() => l.conferir(comIdentificador(s), "203.0.113.7")));
  expect(vereditos.every((v) => !v.excedeu)).toBe(true);
});

test("sem identificador, a cota é a do IP e o teto de origem não entra na conta", () => {
  const { l } = limite(3, 2);
  const vereditos = Array.from({ length: 5 }, () => l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1"));
  expect(vereditos.map((v) => v.excedeu)).toEqual([false, false, false, true, true]);
  expect(vereditos[3]!.motivo).toBe("ator");
  // Uma chave só: a do ator. A de origem não foi criada.
  expect(l.chaves).toBe(1);
});

test("a janela desliza: depois de um minuto a cota volta", () => {
  const { l, avancar } = limite(2, 10);
  l.conferir(comIdentificador("a"), "203.0.113.7");
  l.conferir(comIdentificador("a"), "203.0.113.7");
  expect(l.conferir(comIdentificador("a"), "203.0.113.7").excedeu).toBe(true);
  avancar(JANELA_MS + 1);
  expect(l.conferir(comIdentificador("a"), "203.0.113.7").excedeu).toBe(false);
});

test("insistir depois de barrado mantém a janela cheia", () => {
  const { l, avancar } = limite(2, 10);
  for (let i = 0; i < 3; i++) l.conferir(comIdentificador("a"), "203.0.113.7");
  avancar(JANELA_MS - 1000);
  expect(l.conferir(comIdentificador("a"), "203.0.113.7").excedeu).toBe(true);
  avancar(2000);
  // As três primeiras saíram da janela; a insistência de 59 s ainda está nela.
  expect(l.conferir(comIdentificador("a"), "203.0.113.7").excedeu).toBe(false);
});

test("limpar esquece as chaves paradas", () => {
  const { l, avancar } = limite(3, 10);
  l.conferir(comIdentificador("a"), "203.0.113.7");
  expect(l.chaves).toBe(2);
  avancar(JANELA_MS + 1);
  l.limpar();
  expect(l.chaves).toBe(0);
});

test("quem estoura a própria cota não gasta o teto do IP dos outros", () => {
  const { l } = limite(3, 6);
  for (let i = 0; i < 50; i++) l.conferir(comIdentificador("insistente"), "203.0.113.7");
  // O insistente ocupou 3 do teto de 6; sobram 3 para quem chega pelo mesmo IP.
  const outros = ["b", "c", "d", "e"].map((s) => l.conferir(comIdentificador(s), "203.0.113.7"));
  expect(outros.map((v) => v.excedeu)).toEqual([false, false, false, true]);
  expect(outros[3]!.motivo).toBe("origem");
});

test("sob ataque a memória não cresce: identificador forjado além do teto não cria chave", () => {
  const { l } = limite(3, 10);
  for (let i = 0; i < 5000; i++) l.conferir(comIdentificador(`forjado-${i}`), "203.0.113.7");
  // Dez chaves de ator, as que passaram, mais a do IP.
  expect(l.chaves).toBe(11);
  // Um instante por ator que passou, e teto + 1 na chave do IP.
  expect(l.instantes).toBe(10 + 11);
});

test("sob ataque a memória não cresce: insistir com o mesmo identificador não alonga a lista", () => {
  const { l } = limite(3, 10);
  for (let i = 0; i < 5000; i++) l.conferir(comIdentificador("insistente"), "203.0.113.7");
  expect(l.chaves).toBe(2);
  expect(l.instantes).toBe(4 + 3);
});

test("sem identificador, insistir também não alonga a lista", () => {
  const { l } = limite(3, 10);
  for (let i = 0; i < 5000; i++) l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1");
  expect(l.chaves).toBe(1);
  expect(l.instantes).toBe(4);
});

test("identificador enorme conta como qualquer outro", () => {
  const { l } = limite(2, 10);
  const enorme = "x".repeat(8000);
  const vereditos = [1, 2, 3].map(() => l.conferir(comIdentificador(enorme), "203.0.113.7"));
  expect(vereditos.map((v) => v.excedeu)).toEqual([false, false, true]);
  // Outro identificador enorme, diferente no fim, é outro ator.
  expect(l.conferir(comIdentificador(`${enorme}y`), "203.0.113.7").excedeu).toBe(false);
});
