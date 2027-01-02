import { expect, test } from "bun:test";
import { atorDaConta, type Ator } from "./identidade.js";
import { JANELA_MS, LimiteDeTaxa, TetoGlobal } from "./limite.js";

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

function limite(porAtor: number, porOrigem: number, maxChaves?: number) {
  let agora = 1_000_000;
  const l = new LimiteDeTaxa(porAtor, porOrigem, () => agora, maxChaves);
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

test("ataque prolongado: manter atores barrados vivos e criar outros não passa do teto de chaves", () => {
  // Cota de 2 por ator e teto de 5 por IP. A cada minuto o atacante esgota dois atores
  // novos, gastando 4 das 5 vagas do IP, e a cada 30 s insiste três vezes em cada ator já
  // esgotado: a recusa pelo ator não gasta o teto do IP, e a janela do ator nunca esvazia.
  // Sem teto de chaves, seriam duas chaves a mais por minuto, para sempre.
  const TETO = 10;
  const { l, avancar } = limite(2, 5, TETO);
  const esgotados: string[] = [];
  const motivos: Array<string | undefined> = [];
  // O tamanho é conferido depois de cada requisição, e não só no fim de cada meio minuto.
  const pedir = (s: string) => {
    const veredito = l.conferir(comIdentificador(s), "203.0.113.7");
    expect(l.chaves).toBeLessThanOrEqual(TETO);
    motivos.push(veredito.motivo);
    return veredito;
  };
  for (let meioMinuto = 0; meioMinuto < 40; meioMinuto++) {
    for (const s of esgotados) {
      for (let k = 0; k < 3; k++) pedir(s);
    }
    if (meioMinuto % 2 === 0) {
      for (let i = 0; i < 2; i++) {
        const s = `m${meioMinuto}-a${i}`;
        const vereditos = [1, 2, 3].map(() => pedir(s));
        if (vereditos[0]!.motivo !== "lotado") esgotados.push(s);
      }
    }
    avancar(30_000);
  }
  // O teto do IP nunca encheu: o ataque passa por baixo dele.
  expect(motivos).not.toContain("origem");
  // Quem segurou foi o teto de chaves.
  expect(motivos).toContain("lotado");
  expect(esgotados.length).toBe(TETO - 1);
  // Cada chave guarda no máximo o teto dela mais um.
  expect(l.instantes).toBeLessThanOrEqual(TETO * 6);
});

test("com o teto de chaves cheio, quem já está sendo contado segue atendido e quem é novo recebe recusa", () => {
  const { l, avancar } = limite(5, 50, 4);
  expect(l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1").excedeu).toBe(false);
  expect(l.conferir(semIdentificador("192.0.2.2"), "192.0.2.2").excedeu).toBe(false);
  expect(l.conferir(semIdentificador("192.0.2.3"), "192.0.2.3").excedeu).toBe(false);
  expect(l.conferir(semIdentificador("192.0.2.4"), "192.0.2.4").excedeu).toBe(false);
  const novo = l.conferir(semIdentificador("192.0.2.5"), "192.0.2.5");
  expect(novo).toEqual({ excedeu: true, motivo: "lotado" });
  expect(l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1").excedeu).toBe(false);
  // Passado um minuto, as chaves paradas saem e o novo entra.
  avancar(JANELA_MS + 1);
  expect(l.conferir(semIdentificador("192.0.2.5"), "192.0.2.5").excedeu).toBe(false);
  expect(l.chaves).toBe(1);
});

test("recusa pelo teto do IP também ocupa lugar na janela do IP", () => {
  const { l, avancar } = limite(5, 2);
  l.conferir(comIdentificador("a"), "203.0.113.7");
  l.conferir(comIdentificador("b"), "203.0.113.7");
  avancar(59_000);
  expect(l.conferir(comIdentificador("c"), "203.0.113.7").motivo).toBe("origem");
  avancar(1_000);
  // As duas primeiras saíram da janela; a recusa de um segundo atrás ainda está nela.
  expect(l.conferir(comIdentificador("d"), "203.0.113.7").excedeu).toBe(false);
  expect(l.conferir(comIdentificador("e"), "203.0.113.7").motivo).toBe("origem");
});

test("teto zero, negativo ou que não é número é recusado na construção", () => {
  for (const ruim of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => new LimiteDeTaxa(ruim, 10)).toThrow(RangeError);
    expect(() => new LimiteDeTaxa(10, ruim)).toThrow(RangeError);
    expect(() => new LimiteDeTaxa(10, 10, Date.now, ruim)).toThrow(RangeError);
  }
  expect(() => new LimiteDeTaxa(1, 1, Date.now, 2)).not.toThrow();
});

test("a limpeza tira a chave parada e deixa a que teve requisição na última janela", () => {
  const { l, avancar } = limite(5, 50);
  l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1");
  avancar(40_000);
  l.conferir(semIdentificador("192.0.2.2"), "192.0.2.2");
  l.conferir(comIdentificador("a"), "192.0.2.3");
  expect(l.chaves).toBe(4);
  avancar(30_000);
  l.limpar();
  // 192.0.2.1 parou há 70 s; as outras três chaves (um IP, um ator e a origem dele) há 30 s.
  expect(l.chaves).toBe(3);
  avancar(30_000);
  l.limpar();
  expect(l.chaves).toBe(0);
});

// ── Quem entrou com a conta ──────────────────────────────────────────────────

const daConta = (sub: string, cliente = "claude.ai") => atorDaConta(sub, cliente);

test("a conta é a chave: trocar de IP ou de assistente não abre cota nova", () => {
  const { l } = limite(3, 10);
  const vereditos = [
    l.conferir(daConta("pessoa-1", "claude.ai"), "203.0.113.7"),
    l.conferir(daConta("pessoa-1", "ChatGPT"), "198.51.100.9"),
    l.conferir(daConta("pessoa-1", "Claude Code"), "192.0.2.44"),
    l.conferir(daConta("pessoa-1", "Codex"), "2001:db8::1"),
    l.conferir(daConta("pessoa-1", "claude.ai"), "203.0.113.8"),
  ];
  expect(vereditos.map((v) => v.excedeu)).toEqual([false, false, false, true, true]);
  expect(vereditos[3]!.motivo).toBe("ator");
  // Uma chave só, a da conta: nenhuma por IP.
  expect(l.chaves).toBe(1);
});

test("contas diferentes no mesmo IP não dividem cota, nem esbarram no teto do IP", () => {
  // O teto do IP é 4: com ele valendo para a conta, a quinta requisição já pararia.
  const { l } = limite(3, 4);
  const vereditos = ["a", "b", "c", "d"].flatMap((sub) => [1, 2, 3].map(() => l.conferir(daConta(sub), "203.0.113.7")));
  expect(vereditos.every((v) => !v.excedeu)).toBe(true);
  expect(l.conferir(daConta("a"), "203.0.113.7").excedeu).toBe(true);
  expect(l.conferir(daConta("e"), "203.0.113.7").excedeu).toBe(false);
});

test("a cota da conta não se mistura com a do IP de quem não entrou", () => {
  const { l } = limite(2, 10);
  for (let i = 0; i < 3; i++) l.conferir(semIdentificador("203.0.113.7"), "203.0.113.7");
  expect(l.conferir(daConta("pessoa-1"), "203.0.113.7").excedeu).toBe(false);
});

test("tabela cheia de IPs sem login não barra a conta: ela não disputa o teto de chaves", () => {
  const { l } = limite(5, 50, 4);
  for (let i = 0; i < 4; i++) l.conferir(semIdentificador(`192.0.2.${i}`), `192.0.2.${i}`);
  expect(l.conferir(semIdentificador("192.0.2.99"), "192.0.2.99")).toEqual({ excedeu: true, motivo: "lotado" });
  expect(l.conferir(daConta("pessoa-1"), "192.0.2.99").excedeu).toBe(false);
  expect(l.conferir(daConta("pessoa-2"), "203.0.113.7").excedeu).toBe(false);
});

test("as contas têm teto de chaves próprio, que volta quando as paradas saem", () => {
  let agora = 1_000_000;
  const l = new LimiteDeTaxa(5, 50, () => agora, 4, 2);
  expect(l.conferir(daConta("a"), "192.0.2.1").excedeu).toBe(false);
  expect(l.conferir(daConta("b"), "192.0.2.1").excedeu).toBe(false);
  expect(l.conferir(daConta("c"), "192.0.2.1")).toEqual({ excedeu: true, motivo: "lotado" });
  // Quem já está sendo contado segue atendido, e conta cheia não tira lugar de quem não entrou.
  expect(l.conferir(daConta("a"), "192.0.2.1").excedeu).toBe(false);
  expect(l.conferir(semIdentificador("192.0.2.1"), "192.0.2.1").excedeu).toBe(false);
  agora += JANELA_MS;
  expect(l.conferir(daConta("c"), "192.0.2.1").excedeu).toBe(false);
  expect(() => new LimiteDeTaxa(5, 50, Date.now, 4, 0)).toThrow(RangeError);
});

test("dá para saber se a janela está cheia sem contar a requisição", () => {
  const { l, avancar } = limite(2, 10);
  const ator = semIdentificador("192.0.2.1");
  expect(l.cheia(ator, "192.0.2.1")).toBe(false);
  expect(l.chaves).toBe(0);
  l.conferir(ator, "192.0.2.1");
  expect(l.cheia(ator, "192.0.2.1")).toBe(false);
  l.conferir(ator, "192.0.2.1");
  for (let i = 0; i < 5; i++) expect(l.cheia(ator, "192.0.2.1")).toBe(true);
  // Perguntar não ocupou a janela: um minuto depois das duas contadas, ela está vazia.
  avancar(JANELA_MS);
  expect(l.cheia(ator, "192.0.2.1")).toBe(false);
  // Com identificador, o teto do IP cheio também conta como cheia.
  const { l: outro } = limite(5, 2);
  outro.conferir(comIdentificador("a"), "203.0.113.7");
  outro.conferir(comIdentificador("b"), "203.0.113.7");
  expect(outro.cheia(comIdentificador("c"), "203.0.113.7")).toBe(true);
});

test("teto global: passa até o teto, recusa dizendo quanto esperar, e volta na janela seguinte", () => {
  let agora = 0;
  const teto = new TetoGlobal(3, () => agora);
  expect([1, 2, 3].map(() => teto.conferir().passa)).toEqual([true, true, true]);
  agora += 20_000;
  expect(teto.conferir()).toEqual({ passa: false, esperaS: 40, primeira: true });
  agora += 500;
  expect(teto.conferir()).toEqual({ passa: false, esperaS: 40, primeira: false });
  agora += 39_500;
  expect(teto.conferir().passa).toBe(true);
  expect(() => new TetoGlobal(0)).toThrow(RangeError);
});
