import { describe, expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import type { Conferencia, ConferirToken } from "./autorizacao";
import { identificarAtor } from "./identidade";
import { LimiteDeTaxa, TetoGlobal } from "./limite";
import { admitir, type Portaria } from "./portaria";

// A entrada da requisição sem servidor: o teste entrega uma conferência de mentira e conta
// quantas assinaturas ela conferiu. Os tokens aqui são rótulos: "jwt:<sub>" vale,
// "jwt-forjado" tem os campos certos e a assinatura errada, "jwt-lixo" nem chega à assinatura.

function montar(opcoes: { porAtor?: number; global?: number; fora?: boolean } = {}) {
  const conferidas = { assinaturas: 0 };
  const token = (req: IncomingMessage) => String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  const conferir = async (req: IncomingMessage): Promise<Conferencia> => {
    const t = token(req);
    if (!t) return { estado: "ausente" };
    if (t === "jwt-lixo") return { estado: "invalido", motivo: "token fora do formato" };
    conferidas.assinaturas += 1;
    if (opcoes.fora) return { estado: "indisponivel", via: "chaves", motivo: "sem resposta" };
    if (t.startsWith("jwt:")) return { estado: "valido", formato: "jwt", token: t, pessoa: { sub: t.slice(4), emissor: "e", escopos: [] } };
    return { estado: "invalido", motivo: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" };
  };
  const conferirToken: ConferirToken = Object.assign(conferir, {
    consultaOEmissor: () => false,
    confereAssinatura: (req: IncomingMessage) => token(req).startsWith("jwt:") || token(req) === "jwt-forjado",
  });
  let agora = 1_000_000;
  const portaria: Portaria = {
    limite: new LimiteDeTaxa(opcoes.porAtor ?? 3, 10, () => agora),
    conferirToken,
    tetoDasContas: opcoes.global ? new TetoGlobal(opcoes.global, () => agora) : undefined,
  };
  const chegar = (ip: string, credencial?: string) => {
    const req = { headers: { "user-agent": "Claude-User", ...(credencial ? { authorization: `Bearer ${credencial}` } : {}) } } as IncomingMessage;
    return admitir(portaria, req, ip, identificarAtor(req, ip));
  };
  return { chegar, conferidas, avancar: (ms: number) => (agora += ms) };
}

describe("assinatura forjada em série", () => {
  test("depois da cota de assinaturas que não valeram, o IP recebe 429 sem conferir mais nenhuma", async () => {
    const { chegar, conferidas } = montar({ porAtor: 3 });
    const respostas = [];
    for (let i = 0; i < 20; i++) respostas.push((await chegar("203.0.113.7", "jwt-forjado")).passa);
    // As três primeiras são conferidas (e saem como token inválido); daí em diante, nenhuma.
    expect(conferidas.assinaturas).toBe(3);
    expect(respostas.slice(3).every((passa) => !passa)).toBe(true);
  });

  test("IP já barrado por outro motivo não ganha assinaturas além da cota", async () => {
    const { chegar, conferidas } = montar({ porAtor: 3 });
    for (let i = 0; i < 10; i++) await chegar("203.0.113.7");
    for (let i = 0; i < 50; i++) expect((await chegar("203.0.113.7", "jwt-forjado")).passa).toBe(false);
    expect(conferidas.assinaturas).toBe(3);
  });

  test("insistir mantém a janela cheia; parar por um minuto devolve a cota", async () => {
    const { chegar, conferidas, avancar } = montar({ porAtor: 3 });
    for (let i = 0; i < 5; i++) await chegar("203.0.113.7", "jwt-forjado");
    // Três minutos insistindo, um pedido a cada dez segundos: nenhuma assinatura a mais.
    for (let i = 0; i < 18; i++) {
      avancar(10_000);
      await chegar("203.0.113.7", "jwt-forjado");
    }
    expect(conferidas.assinaturas).toBe(3);
    avancar(60_000);
    await chegar("203.0.113.7", "jwt-forjado");
    expect(conferidas.assinaturas).toBe(4);
  });

  test("quem forja de um IP não tira a entrada de quem chega por outro", async () => {
    const { chegar } = montar({ porAtor: 3 });
    for (let i = 0; i < 10; i++) await chegar("203.0.113.7", "jwt-forjado");
    expect((await chegar("198.51.100.9", "jwt:pessoa-1")).passa).toBe(true);
  });

  test("IP de muitos, cheio de pedidos sem login, não barra a conta com token bom", async () => {
    // É o caso do endereço de um assistente, por onde chegam pessoas sem relação entre si:
    // a janela do IP cheia de convites a entrar não pode virar 429 para quem já entrou.
    const { chegar } = montar({ porAtor: 3 });
    for (let i = 0; i < 10; i++) await chegar("203.0.113.7");
    for (let i = 0; i < 3; i++) expect((await chegar("203.0.113.7", "jwt:pessoa-1")).passa).toBe(true);
  });

  test("token que vale não gasta a cota de assinaturas; o que nem chega à assinatura também não", async () => {
    const { chegar, conferidas } = montar({ porAtor: 3 });
    for (let i = 0; i < 9; i++) expect((await chegar("203.0.113.7", `jwt:pessoa-${i}`)).passa).toBe(true);
    for (let i = 0; i < 2; i++) await chegar("203.0.113.7", "jwt-lixo");
    expect((await chegar("203.0.113.7", "jwt:pessoa-9")).passa).toBe(true);
    expect(conferidas.assinaturas).toBe(10);
  });

  test("emissor fora do ar: as tentativas também têm cota por IP", async () => {
    const { chegar, conferidas } = montar({ porAtor: 3, fora: true });
    for (let i = 0; i < 20; i++) await chegar("203.0.113.7", "jwt-forjado");
    expect(conferidas.assinaturas).toBe(3);
  });
});

describe("teto das contas, somadas", () => {
  test("muitas contas, cada uma dentro da cota, param no teto do processo e recebem o tempo de espera", async () => {
    const { chegar, avancar } = montar({ porAtor: 3, global: 5 });
    const entradas = [];
    for (let i = 0; i < 7; i++) entradas.push(await chegar("203.0.113.7", `jwt:pessoa-${i}`));
    expect(entradas.map((e) => e.passa)).toEqual([true, true, true, true, true, false, false]);
    expect(entradas[5]).toMatchObject({ passa: false, veredito: { excedeu: true, motivo: "global" }, esperaS: 60, avisar: true });
    expect(entradas[6]).toMatchObject({ passa: false, avisar: false });
    avancar(60_000);
    expect((await chegar("203.0.113.7", "jwt:pessoa-0")).passa).toBe(true);
  });

  test("quem não entrou não gasta nem esbarra no teto das contas", async () => {
    const { chegar } = montar({ porAtor: 3, global: 2 });
    for (let i = 0; i < 3; i++) expect((await chegar(`192.0.2.${i}`)).passa).toBe(true);
    expect((await chegar("203.0.113.7", "jwt:pessoa-1")).passa).toBe(true);
    expect((await chegar("203.0.113.7", "jwt:pessoa-2")).passa).toBe(true);
    expect((await chegar("203.0.113.7", "jwt:pessoa-3")).passa).toBe(false);
    expect((await chegar("192.0.2.9")).passa).toBe(true);
  });

  test("conta que já estourou a própria cota não gasta o teto de todas", async () => {
    const { chegar } = montar({ porAtor: 2, global: 3 });
    for (let i = 0; i < 6; i++) await chegar("203.0.113.7", "jwt:pessoa-1");
    expect((await chegar("203.0.113.7", "jwt:pessoa-2")).passa).toBe(true);
  });
});

test("com a cota de assinaturas do IP cheia, nem o token bom vindo dele é conferido", async () => {
  const { chegar, conferidas, avancar } = montar({ porAtor: 3 });
  for (let i = 0; i < 3; i++) await chegar("203.0.113.7", "jwt-forjado");
  expect((await chegar("203.0.113.7", "jwt:pessoa-1")).passa).toBe(false);
  expect(conferidas.assinaturas).toBe(3);
  avancar(60_000);
  expect((await chegar("203.0.113.7", "jwt:pessoa-1")).passa).toBe(true);
});
