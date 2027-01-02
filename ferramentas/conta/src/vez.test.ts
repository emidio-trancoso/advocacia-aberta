import { expect, test } from "bun:test";

import { Vez } from "./vez";

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("desfazer espera a emissão em curso terminar", async () => {
  const vez = new Vez();
  const ordem: string[] = [];
  const emissao = vez.emitir(async () => {
    await espera(40);
    ordem.push("emitiu");
  });
  const desfeito = await vez.desfazer(() => ordem.push("desfez"));
  await emissao;
  expect(ordem).toEqual(["emitiu", "desfez"]);
  expect(desfeito).not.toBeNull();
});

test("emissão que chega enquanto se desfaz espera a sua vez", async () => {
  const vez = new Vez();
  const ordem: string[] = [];
  const longa = vez.emitir(async () => {
    await espera(40);
    ordem.push("emissão 1");
  });
  const desfazendo = vez.desfazer(() => ordem.push("desfez"));
  const nova = vez.emitir(async () => {
    ordem.push("emissão 2");
  });
  await Promise.all([longa, desfazendo, nova]);
  expect(ordem).toEqual(["emissão 1", "desfez", "emissão 2"]);
});

test("emissões correm juntas quando ninguém está desfazendo", async () => {
  const vez = new Vez();
  let juntas = 0;
  let pico = 0;
  const uma = () =>
    vez.emitir(async () => {
      pico = Math.max(pico, ++juntas);
      await espera(20);
      juntas -= 1;
    });
  await Promise.all([uma(), uma(), uma()]);
  expect(pico).toBe(3);
});

test("emissão que não termina no prazo: não desfaz, e a vez é devolvida", async () => {
  const vez = new Vez();
  let soltar!: () => void;
  const presa = vez.emitir(() => new Promise<void>((r) => (soltar = r)));
  let rodou = false;
  expect(await vez.desfazer(() => (rodou = true), 30)).toBeNull();
  expect(rodou).toBe(false);
  // Quem vem depois não fica preso atrás do pedido que desistiu.
  let entrou = false;
  const nova = vez.emitir(async () => {
    entrou = true;
  });
  await nova;
  expect(entrou).toBe(true);
  soltar();
  await presa;
  expect(await vez.desfazer(() => "feito")).toEqual({ valor: "feito" });
});

test("emissão que falha devolve a vez", async () => {
  const vez = new Vez();
  await expect(vez.emitir(async () => Promise.reject(new Error("caiu")))).rejects.toThrow("caiu");
  expect(await vez.desfazer(() => 1)).toEqual({ valor: 1 });
});
