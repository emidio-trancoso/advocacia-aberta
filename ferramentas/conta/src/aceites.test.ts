import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { estadoDosAceites, lerPedidoDeAceites, prepararAceites, registrarAceites, VERSAO_DO_TEXTO } from "./aceites";
import { paginaAutorizar, paginaConta } from "./paginas";
import { prepararUso, resumoDoUso } from "./uso";

function banco(): Database {
  const b = new Database(":memory:");
  prepararAceites(b);
  return b;
}
const linhas = (b: Database) => b.query("SELECT finalidade, aceito, versao_do_texto AS versao FROM aceite ORDER BY id").all();

describe("o pedido de POST /aceites", () => {
  test("ligar com a versão atual do texto vale", () => {
    expect(lerPedidoDeAceites({ versao: VERSAO_DO_TEXTO, boletim: true })).toEqual({ mudancas: { boletim: true } });
    expect(lerPedidoDeAceites({ versao: VERSAO_DO_TEXTO, boletim: true, contato_apolus: false })).toEqual({ mudancas: { boletim: true, contato_apolus: false } });
  });

  test("ligar com a versão de uma aba antiga é recusado com 409, mesmo que o outro aceite só desligue", () => {
    expect(lerPedidoDeAceites({ versao: "2020-01-01", boletim: true })).toEqual({ erro: "texto mudou", status: 409 });
    expect(lerPedidoDeAceites({ versao: "2020-01-01", boletim: false, contato_apolus: true })).toEqual({ erro: "texto mudou", status: 409 });
  });

  test("ligar sem dizer a versão é 400", () => {
    expect(lerPedidoDeAceites({ boletim: true })).toEqual({ erro: "versão ausente", status: 400 });
    expect(lerPedidoDeAceites({ versao: "", contato_apolus: true })).toEqual({ erro: "versão ausente", status: 400 });
  });

  test("desligar vale sempre: com a versão atual, com uma antiga ou sem versão", () => {
    for (const versao of [VERSAO_DO_TEXTO, "2020-01-01", undefined]) {
      expect(lerPedidoDeAceites({ versao, boletim: false, contato_apolus: false })).toEqual({ mudancas: { boletim: false, contato_apolus: false } });
    }
    expect(lerPedidoDeAceites({ contato_apolus: false })).toEqual({ mudancas: { contato_apolus: false } });
  });

  test("sem versão, repetir como ligado o que já está ligado passa: não liga nada novo", () => {
    // A aba aberta antes de a tela aprender a mandar a versão reenvia os dois aceites.
    const gravado = { boletim: true, contato_apolus: false };
    expect(lerPedidoDeAceites({ boletim: true, contato_apolus: false }, gravado)).toEqual({ mudancas: { boletim: true, contato_apolus: false } });
    expect(lerPedidoDeAceites({ boletim: false, contato_apolus: false }, gravado)).toEqual({ mudancas: { boletim: false, contato_apolus: false } });
    expect(lerPedidoDeAceites({ boletim: true, contato_apolus: true }, { boletim: true, contato_apolus: true })).toEqual({ mudancas: { boletim: true, contato_apolus: true } });
  });

  test("sem versão, ligar de fato continua 400, mesmo junto de um aceite que já estava ligado", () => {
    const gravado = { boletim: true, contato_apolus: false };
    expect(lerPedidoDeAceites({ boletim: true, contato_apolus: true }, gravado)).toEqual({ erro: "versão ausente", status: 400 });
    expect(lerPedidoDeAceites({ contato_apolus: true }, gravado)).toEqual({ erro: "versão ausente", status: 400 });
    // A aba velha que ainda mostra ligado o que outra aba desligou não religa.
    expect(lerPedidoDeAceites({ boletim: true, contato_apolus: false }, { boletim: false, contato_apolus: false })).toEqual({ erro: "versão ausente", status: 400 });
  });

  test("com a versão de uma aba antiga, ligar de fato é 409; repetir o que já está ligado passa", () => {
    const gravado = { boletim: true, contato_apolus: false };
    expect(lerPedidoDeAceites({ versao: "2020-01-01", contato_apolus: true }, gravado)).toEqual({ erro: "texto mudou", status: 409 });
    expect(lerPedidoDeAceites({ versao: "2020-01-01", boletim: true }, gravado)).toEqual({ mudancas: { boletim: true } });
  });

  test("pedido sem aceite nenhum não muda nada e não pede versão", () => {
    expect(lerPedidoDeAceites({})).toEqual({ mudancas: {} });
    expect(lerPedidoDeAceites({ versao: "2020-01-01" })).toEqual({ mudancas: {} });
  });

  test("corpo que não é o esperado é 400", () => {
    for (const corpo of [null, undefined, "texto", 7, [], [{ boletim: true }], { boletim: "sim" }, { boletim: 1, versao: VERSAO_DO_TEXTO }, { contato_apolus: null }, { boletim: false, versao: 2027 }]) {
      expect(lerPedidoDeAceites(corpo)).toEqual({ erro: "corpo inválido", status: 400 });
    }
  });
});

describe("gravar os aceites", () => {
  test("só a finalidade que veio muda; a outra fica como está", () => {
    const b = banco();
    registrarAceites(b, "ana", { boletim: true, contato_apolus: true });
    registrarAceites(b, "ana", { contato_apolus: false });
    expect(estadoDosAceites(b, "ana")).toEqual({ boletim: true, contato_apolus: false });
    registrarAceites(b, "ana", {});
    expect(estadoDosAceites(b, "ana")).toEqual({ boletim: true, contato_apolus: false });
    expect(linhas(b)).toEqual([
      { finalidade: "boletim", aceito: 1, versao: VERSAO_DO_TEXTO },
      { finalidade: "contato_apolus", aceito: 1, versao: VERSAO_DO_TEXTO },
      { finalidade: "contato_apolus", aceito: 0, versao: VERSAO_DO_TEXTO },
    ]);
  });

  test("aba antiga não religa o que foi desligado em outra aba: o pedido dela leva só o que foi clicado nela", () => {
    const b = banco();
    // As duas abas abriram com o boletim ligado.
    registrarAceites(b, "ana", { boletim: true });
    // Na aba nova a pessoa desliga o boletim.
    const naAbaNova = lerPedidoDeAceites({ versao: VERSAO_DO_TEXTO, boletim: false });
    if ("erro" in naAbaNova) throw new Error(naAbaNova.erro);
    registrarAceites(b, "ana", naAbaNova.mudancas);
    // Na aba velha, que ainda mostra o boletim ligado, ela clica só no contato.
    const naAbaVelha = lerPedidoDeAceites({ versao: VERSAO_DO_TEXTO, contato_apolus: true });
    if ("erro" in naAbaVelha) throw new Error(naAbaVelha.erro);
    registrarAceites(b, "ana", naAbaVelha.mudancas);
    expect(estadoDosAceites(b, "ana")).toEqual({ boletim: false, contato_apolus: true });
  });
});

describe("a versão do texto na página", () => {
  const versaoNa = (html: string) => /<form id="form-aceites"[^>]*\sdata-versao="([^"]*)"/.exec(html)?.[1];

  test("a tela de conectar e a da conta levam a versão do texto no formulário dos aceites", () => {
    const aceites = { boletim: false, contato_apolus: false };
    const b = banco();
    prepararUso(b);
    const uso = resumoDoUso(b, "ana");
    expect(versaoNa(paginaAutorizar({ email: "ana@exemplo.test", programa: "Claude", destino: "claude.ai", aceites }))).toBe(VERSAO_DO_TEXTO);
    expect(versaoNa(paginaConta({ email: "ana@exemplo.test", aceites, uso, conexoes: [] }))).toBe(VERSAO_DO_TEXTO);
  });
});
