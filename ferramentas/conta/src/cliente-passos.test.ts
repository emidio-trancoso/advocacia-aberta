import { describe, expect, test } from "bun:test";
import { acertarPeloServidor, corpoDosAceites, ENTRAR_DE_NOVO, lerEstadoDosAceites, pedidoAoGoogle, resultadoDaGravacao, resultadoDeApagar, sairDaConta, temMudanca, UmPorVez } from "./cliente-passos";

const caixa = (finalidade: string, marcado: boolean, daPagina: boolean, tocado: boolean) => ({ finalidade, marcado, daPagina, tocado });

describe("o que a tela envia em POST /aceites", () => {
  test("vai a versão do texto e só o aceite em que a pessoa clicou", () => {
    expect(corpoDosAceites("2027-01-02", [caixa("boletim", true, true, false), caixa("contato_apolus", true, false, true)])).toEqual({ versao: "2027-01-02", contato_apolus: true });
  });

  test("aba antiga não reenvia a tela inteira: o aceite que ela mostra ligado e ninguém clicou não vai", () => {
    // A página abriu com o boletim ligado; em outra aba ele foi desligado. Aqui a pessoa só desliga o contato.
    const corpo = corpoDosAceites("2027-01-02", [caixa("boletim", true, true, false), caixa("contato_apolus", false, true, true)]);
    expect(corpo).toEqual({ versao: "2027-01-02", contato_apolus: false });
    expect("boletim" in corpo).toBe(false);
  });

  test("caixa marcada que a pessoa não tocou (reposta pelo navegador ao restaurar a aba) não vai", () => {
    expect(corpoDosAceites("2027-01-02", [caixa("boletim", true, false, false), caixa("contato_apolus", false, false, false)])).toEqual({ versao: "2027-01-02" });
  });

  test("clicar e voltar atrás não envia nada daquele aceite", () => {
    expect(corpoDosAceites("2027-01-02", [caixa("boletim", false, false, true), caixa("contato_apolus", true, true, true)])).toEqual({ versao: "2027-01-02" });
  });

  test("página sem versão: o pedido vai sem ela, e o servidor decide", () => {
    expect(corpoDosAceites(undefined, [caixa("boletim", false, true, true)])).toEqual({ boletim: false });
    expect(corpoDosAceites("", [caixa("boletim", true, false, true)])).toEqual({ boletim: true });
  });
});

describe("o que a resposta de /aceites quer dizer", () => {
  test("409 é texto que mudou: a tela recarrega", () => {
    expect(resultadoDaGravacao(409)).toBe("texto-mudou");
  });

  test("os outros casos", () => {
    expect(resultadoDaGravacao(200)).toBe("ok");
    expect(resultadoDaGravacao(401)).toBe("sem-sessao");
    for (const status of [0, 400, 403, 413, 500, 503]) expect(resultadoDaGravacao(status)).toBe("falha");
  });
});

describe("o que a resposta de /conta/apagar quer dizer", () => {
  test("403 de login antigo leva a entrar de novo; outro 403 é falha", () => {
    expect(resultadoDeApagar(403, "login antigo")).toBe("login-antigo");
    expect(resultadoDeApagar(403, "origem recusada")).toBe("falha");
    expect(resultadoDeApagar(403)).toBe("falha");
  });

  test("os outros casos", () => {
    expect(resultadoDeApagar(200)).toBe("apagada");
    expect(resultadoDeApagar(404, "conta não encontrada")).toBe("apagada");
    expect(resultadoDeApagar(400, "e-mail não confere")).toBe("email");
    expect(resultadoDeApagar(401)).toBe("sem-sessao");
    for (const status of [0, 413, 500, 503]) expect(resultadoDeApagar(status)).toBe("falha");
  });
});

describe("um pedido por vez", () => {
  test("enquanto o pedido está em curso o botão fica desligado e outro clique não dispara o segundo", async () => {
    const estados: boolean[] = [];
    const vez = new UmPorVez((emCurso) => estados.push(emCurso));
    let soltar!: () => void;
    let pedidos = 0;
    const acao = () => {
      pedidos += 1;
      return new Promise<void>((resolve) => (soltar = resolve));
    };
    const primeiro = vez.rodar(acao);
    expect(vez.emCurso).toBe(true);
    expect(await vez.rodar(acao)).toBe(false);
    expect(pedidos).toBe(1);
    expect(estados).toEqual([true]);
    soltar();
    expect(await primeiro).toBe(true);
    expect(vez.emCurso).toBe(false);
    expect(estados).toEqual([true, false]);
  });

  test("pedido que falha devolve o botão", async () => {
    const estados: boolean[] = [];
    const vez = new UmPorVez((emCurso) => estados.push(emCurso));
    await expect(vez.rodar(async () => { throw new Error("rede"); })).rejects.toThrow("rede");
    expect(vez.emCurso).toBe(false);
    expect(estados).toEqual([true, false]);
    expect(await vez.rodar(async () => {})).toBe(true);
  });
});

describe("sair", () => {
  const destinos = () => {
    const idas: string[] = [];
    return { idas, ir: (para: string) => void idas.push(para) };
  };

  test("saída que deu certo leva para a tela de entrar, depois de terminar", async () => {
    const { idas, ir } = destinos();
    let saiu = false;
    await sairDaConta(async () => { saiu = true; }, (para) => { expect(saiu).toBe(true); ir(para); });
    expect(idas).toEqual(["/entrar"]);
  });

  test("falha de rede (erro lançado na hora ou promessa rejeitada) leva para a tela de entrar assim mesmo", async () => {
    const { idas, ir } = destinos();
    await sairDaConta(() => Promise.reject(new TypeError("Failed to fetch")), ir);
    await sairDaConta(() => { throw new Error("sem rede"); }, ir);
    expect(idas).toEqual(["/entrar", "/entrar"]);
  });

  test("resposta de erro sem exceção também leva para a tela de entrar", async () => {
    const { idas, ir } = destinos();
    await sairDaConta(async () => ({ data: null, error: { status: 500 } }), ir);
    expect(idas).toEqual(["/entrar"]);
  });

  test("saída que não responde não prende a pessoa: passado o prazo, vai para a tela de entrar", async () => {
    const { idas, ir } = destinos();
    await sairDaConta(() => new Promise(() => {}), ir, 20);
    expect(idas).toEqual(["/entrar"]);
  });
});

describe("a tela se acerta pelo que está gravado", () => {
  const VERSAO = "2027-01-02";

  test("aba desatualizada não confirma o que não está gravado: o clique da pessoa vira envio", () => {
    // A aba abriu com o boletim ligado; outra aba o desligou. Aqui a pessoa desmarca e marca de novo.
    const tela = [caixa("boletim", true, true, true), caixa("contato_apolus", false, false, false)];
    expect(temMudanca(corpoDosAceites(VERSAO, tela))).toBe(false);
    // Sem nada para enviar, a tela consulta o servidor antes de confirmar.
    const acertada = acertarPeloServidor(tela, { boletim: false, contato_apolus: false });
    const corpo = corpoDosAceites(VERSAO, acertada);
    expect(temMudanca(corpo)).toBe(true);
    expect(corpo).toEqual({ versao: VERSAO, boletim: true });
  });

  test("caixa em que a pessoa não mexeu passa a mostrar o gravado, e nada é enviado: nunca liga sem clique", () => {
    // A aba mostra o boletim ligado, outra aba o desligou, e aqui ninguém clicou em nada.
    const tela = [caixa("boletim", true, true, false), caixa("contato_apolus", false, false, false)];
    const acertada = acertarPeloServidor(tela, { boletim: false, contato_apolus: true });
    expect(acertada).toEqual([caixa("boletim", false, false, false), caixa("contato_apolus", true, true, false)]);
    expect(temMudanca(corpoDosAceites(VERSAO, acertada))).toBe(false);
  });

  test("tela igual ao gravado: nada muda e nada é enviado", () => {
    const tela = [caixa("boletim", true, true, true), caixa("contato_apolus", false, false, false)];
    const acertada = acertarPeloServidor(tela, { boletim: true, contato_apolus: false });
    expect(acertada).toEqual(tela);
    expect(temMudanca(corpoDosAceites(VERSAO, acertada))).toBe(false);
  });

  test("finalidade que o servidor não devolveu fica como está", () => {
    const tela = [caixa("boletim", true, false, true)];
    expect(acertarPeloServidor(tela, {})).toEqual(tela);
  });

  test("só a versão no corpo não é mudança", () => {
    expect(temMudanca({ versao: VERSAO })).toBe(false);
    expect(temMudanca({})).toBe(false);
    expect(temMudanca({ versao: VERSAO, contato_apolus: false })).toBe(true);
  });

  test("o estado só vale se vier como o servidor o devolve", () => {
    expect(lerEstadoDosAceites({ ok: true, aceites: { boletim: true, contato_apolus: false } })).toEqual({ boletim: true, contato_apolus: false });
    for (const resposta of [null, undefined, "x", {}, { ok: true }, { aceites: null }, { aceites: [true] }, { aceites: { boletim: "sim" } }]) expect(lerEstadoDosAceites(resposta)).toBeNull();
  });
});

describe("entrar de novo para apagar a conta", () => {
  test("a recusa por login antigo leva à tela de entrar com um parâmetro só, e ela pede a reautenticação ao Google", () => {
    expect(ENTRAR_DE_NOVO).toBe("/entrar?confirmar=1");
    expect(pedidoAoGoogle(new URL(ENTRAR_DE_NOVO, "http://localhost").searchParams)).toEqual({ prompt: "login" });
  });

  test("sem o parâmetro, ou com outro valor, o pedido ao Google é o de sempre", () => {
    for (const consulta of ["", "confirmar=", "confirmar=0", "confirmar=sim", "confirmar=1&confirmar=1", "confirmar=1&confirmar=0", "prompt=login", "sig=abc"]) {
      expect(pedidoAoGoogle(new URLSearchParams(consulta))).toBeUndefined();
    }
  });
});
