// O serviço sobe sobre um banco que já existia, criado pela versão anterior: as tabelas
// novas aparecem na subida, o que estava guardado fica como estava, e o que depende delas
// passa a funcionar. O banco antigo é montado aqui com as tabelas da biblioteca de login
// e com as quatro que o serviço criava antes (o texto dos CREATE é o da versão anterior).
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getMigrations } from "better-auth/db/migration";
import { criarAuth } from "./auth";

const PRAZO = 60_000;
const SEGREDO = "k3Jq9vLx2Zp7Wm4Rt8Yb1Nc6Hd5Fg0Sa-teste";
const pasta = mkdtempSync(join(tmpdir(), "conta-migracao-"));
const arquivo = join(pasta, "conta.sqlite");
afterAll(() => rmSync(pasta, { recursive: true, force: true }));

const NOVAS = ["apagadas_por_dia", "configuracao_interna", "desconexoes_por_dia", "entrada_original", "exportacao_resumo", "retirada_pendente", "uso_instante"];

async function bancoDaVersaoAnterior(): Promise<void> {
  const b = new Database(arquivo, { create: true });
  b.run("PRAGMA journal_mode = WAL");
  const auth = criarAuth({ url: "http://127.0.0.1:1", segredo: SEGREDO, recursos: ["http://127.0.0.1:8099/mcp"], banco: arquivo, porta: 0, google: null, customerio: null, remetente: "teste", codigoNoRegistro: false }, b);
  await (await getMigrations(auth.options)).runMigrations();
  b.run(`CREATE TABLE IF NOT EXISTS aceite (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    finalidade TEXT NOT NULL,
    aceito INTEGER NOT NULL,
    versao_do_texto TEXT NOT NULL,
    em TEXT NOT NULL
  )`);
  b.run("CREATE INDEX IF NOT EXISTS aceite_por_pessoa ON aceite (user_id, finalidade, id)");
  b.run(`CREATE TABLE IF NOT EXISTS uso (
    user_id TEXT NOT NULL,
    dia TEXT NOT NULL,
    ferramenta TEXT NOT NULL,
    programa TEXT NOT NULL,
    chamadas INTEGER NOT NULL,
    PRIMARY KEY (user_id, dia, ferramenta, programa)
  )`);
  b.run("CREATE TABLE IF NOT EXISTS uso_lote (id TEXT PRIMARY KEY, quando INTEGER NOT NULL)");
  b.run("CREATE TABLE IF NOT EXISTS conta_apagada (id TEXT PRIMARY KEY, quando INTEGER NOT NULL)");
  const { adapter } = await auth.$context;
  const criada = new Date("2026-12-01T12:00:00Z");
  for (const nome of ["ana", "bia"]) {
    await adapter.create({ model: "user", data: { id: nome, name: nome, email: `${nome}@exemplo.test`, emailVerified: true, createdAt: criada, updatedAt: criada }, forceAllowId: true });
  }
  b.run("INSERT INTO aceite (user_id, finalidade, aceito, versao_do_texto, em) VALUES ('ana', 'boletim', 1, '2026-12-01', '2026-12-02T12:00:00.000Z')");
  b.run("INSERT INTO uso VALUES ('ana', '2026-12-05', 'buscar_sumula', 'Claude', 7)");
  b.run("INSERT INTO uso_lote VALUES ('lote-antigo-1', ?)", [Date.now()]);
  b.close();
}

async function subir(): Promise<{ url: string; parar(): Promise<void> }> {
  const provisorio = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const porta = provisorio.port as number;
  await provisorio.stop(true);
  const url = `http://127.0.0.1:${porta}`;
  const processo = Bun.spawn(["bun", "run", join(import.meta.dir, "servidor.ts")], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CONTA_URL: url, CONTA_SEGREDO: SEGREDO, CONTA_RECURSOS: "http://127.0.0.1:8099/mcp", CONTA_BANCO: arquivo, CONTA_CODIGO_NO_REGISTRO: "1", PORT: String(porta) },
    stdout: "ignore",
    stderr: "inherit",
  });
  const limite = Date.now() + PRAZO;
  for (;;) {
    if (Date.now() > limite || processo.exitCode !== null) throw new Error("o serviço de conta não subiu sobre o banco antigo");
    const de_pe = await fetch(`${url}/saude`).then((r) => r.status === 200, () => false);
    if (de_pe) break;
    await Bun.sleep(50);
  }
  return {
    url,
    async parar() {
      processo.kill();
      await processo.exited;
    },
  };
}

function noBanco<T>(usar: (b: Database) => T): T {
  const b = new Database(arquivo);
  b.run("PRAGMA busy_timeout = 5000");
  try {
    return usar(b);
  } finally {
    b.close();
  }
}
const tabelas = () => noBanco((b) => b.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((l) => l.name));
const entregar = (url: string, lote: string, linhas: unknown[]) =>
  fetch(`${url}/interno/uso`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lote, linhas }) });

describe("subida sobre um banco da versão anterior", () => {
  test("as tabelas novas aparecem, o que estava guardado fica, e a segunda subida não muda nada", async () => {
    await bancoDaVersaoAnterior();
    for (const nome of NOVAS) expect(tabelas()).not.toContain(nome);
    const antes = noBanco((b) => ({
      pessoas: b.query("SELECT id, email, createdAt FROM user ORDER BY id").all(),
      aceites: b.query("SELECT * FROM aceite").all(),
      uso: b.query("SELECT * FROM uso").all(),
      lotes: b.query("SELECT id FROM uso_lote").all(),
    }));

    let servico = await subir();
    try {
      for (const nome of NOVAS) expect(tabelas()).toContain(nome);
      const depois = noBanco((b) => ({
        pessoas: b.query("SELECT id, email, createdAt FROM user ORDER BY id").all(),
        aceites: b.query("SELECT * FROM aceite").all(),
        uso: b.query("SELECT * FROM uso").all(),
        lotes: b.query("SELECT id FROM uso_lote").all(),
      }));
      expect(depois).toEqual(antes);
      // Nada é inventado para as contas que já existiam.
      expect(noBanco((b) => [b.query("SELECT * FROM entrada_original").all(), b.query("SELECT * FROM uso_instante").all(), b.query("SELECT * FROM apagadas_por_dia").all()])).toEqual([[], [], []]);
      const desde = noBanco((b) => b.query<{ valor: string }, []>("SELECT valor FROM configuracao_interna WHERE chave = 'rastros_desde'").get()!.valor);
      expect(desde).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      // O uso que chega agora: a conta antiga, que já consultava, fica sem a hora da
      // primeira consulta; a que nunca tinha consultado ganha a dela.
      const hoje = new Date().toISOString().slice(0, 10);
      const resposta = await entregar(servico.url, "lote-novo-0001", [
        { conta: "ana", dia: hoje, ferramenta: "buscar_sumula", programa: "Claude", chamadas: 2 },
        { conta: "bia", dia: hoje, ferramenta: "buscar_sumula", programa: "Claude", chamadas: 1 },
      ]);
      expect(await resposta.json()).toMatchObject({ ok: true, linhas: 2 });
      const instantes = noBanco((b) => b.query<{ user_id: string; primeiro: number | null; ultimo: number }, []>("SELECT user_id, primeiro, ultimo FROM uso_instante ORDER BY user_id").all());
      expect(instantes.map((l) => [l.user_id, l.primeiro === null])).toEqual([["ana", true], ["bia", false]]);
      expect(Math.abs(instantes[1]!.ultimo - Date.now())).toBeLessThan(PRAZO);

      await servico.parar();
      const copia = noBanco((b) => JSON.stringify(b.query("SELECT chave, valor FROM configuracao_interna ORDER BY chave").all()));
      servico = await subir();
      expect(noBanco((b) => JSON.stringify(b.query("SELECT chave, valor FROM configuracao_interna ORDER BY chave").all()))).toBe(copia);
      expect(noBanco((b) => b.query("SELECT * FROM uso_instante").all())).toHaveLength(2);
      expect(noBanco((b) => (b.query("SELECT SUM(chamadas) AS n FROM uso WHERE user_id = 'ana'").get() as { n: number }).n)).toBe(9);
    } finally {
      await servico.parar();
    }
  }, 3 * PRAZO);
});
