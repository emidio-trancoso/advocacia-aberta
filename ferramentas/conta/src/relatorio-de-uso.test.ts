import { expect, test } from "bun:test";

import { lerLinhas, somarPorConta } from "./relatorio-de-uso";

const REGISTRO = [
  'Vade Mecum MCP (HTTP) ouvindo em :8080/mcp',
  '{"evento":"uso_diario","dia":"2027-01-02","tool":"buscar_sumula","ator":"conta:abc","cliente":"claude.ai","pessoa":true,"chamadas":3,"com_resultado":3,"sem_resultado":0,"falhas":0,"bloqueios":0,"ms":40,"bytes":900}',
  '{"evento":"uso_diario","dia":"2027-01-03","tool":"buscar_tese","ator":"conta:abc","cliente":"Claude Code","pessoa":true,"chamadas":2,"com_resultado":1,"sem_resultado":1,"falhas":0,"bloqueios":0,"ms":40,"bytes":900}',
  'jan 03 bun[1]: {"evento":"uso_diario","dia":"2027-01-03","tool":"buscar_sumula","ator":"conta:sumiu","cliente":"ChatGPT","pessoa":true,"chamadas":1,"com_resultado":1,"sem_resultado":0,"falhas":0,"bloqueios":0,"ms":4,"bytes":90}',
  '{"evento":"uso_diario","dia":"2027-01-03","tool":"buscar_sumula","ator":"ip:189.4.12.0/24","cliente":"Claude Code","pessoa":true,"chamadas":7,"com_resultado":7,"sem_resultado":0,"falhas":0,"bloqueios":0,"ms":4,"bytes":90}',
  '{"evento":"uso_diario","dia":"2027-01-03","tool":"(limite excedido)","ator":"ip:189.4.12.0/24","cliente":"outro","pessoa":false,"chamadas":0,"com_resultado":0,"sem_resultado":0,"falhas":0,"bloqueios":4,"ms":0,"bytes":0}',
  '{"evento":"uso_diario","dia":"2027-01-03","tool":"buscar_',
].join("\n");

test("só as somas de uso entram, e a linha cortada ou só de bloqueio fica de fora", () => {
  const linhas = lerLinhas(REGISTRO);
  expect(linhas).toHaveLength(4);
  expect(linhas[2]!.ator).toBe("conta:sumiu");
});

test("a soma sai por conta, com o e-mail vindo do serviço de conta", () => {
  const pessoas = new Map([["abc", { email: "pessoa@exemplo.test", nome: "Pessoa" }]]);
  const usos = somarPorConta(lerLinhas(REGISTRO), pessoas);
  expect(usos.map((u) => [u.email, u.chamadas])).toEqual([
    ["(sem conta)", 7],
    ["pessoa@exemplo.test", 5],
    ["(conta apagada)", 1],
  ]);
  const pessoa = usos[1]!;
  expect(pessoa.dias.size).toBe(2);
  expect(pessoa.primeiroDia).toBe("2027-01-02");
  expect(pessoa.ultimoDia).toBe("2027-01-03");
  expect(pessoa.porFerramenta.get("buscar_sumula")).toBe(3);
});
