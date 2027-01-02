import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { conferirSaude, respostaDeSaude } from "./saude";

function banco(): Database {
  const b = new Database(":memory:");
  b.run("CREATE TABLE user (id TEXT PRIMARY KEY)");
  b.run("CREATE TABLE jwks (id TEXT PRIMARY KEY, publicKey TEXT, privateKey TEXT)");
  b.run("INSERT INTO jwks VALUES ('1', 'publica', 'privada')");
  return b;
}

describe("/saude", () => {
  test("banco respondendo e chaves no lugar: a resposta que os scripts de implantação conferem", async () => {
    const resposta = respostaDeSaude(banco());
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ status: "ok", service: "conta" });
  });

  test("banco que não responde: 503, motivo banco, sem o erro de dentro", async () => {
    const b = banco();
    b.close();
    const resposta = respostaDeSaude(b);
    expect(resposta.status).toBe(503);
    expect(await resposta.json()).toEqual({ status: "falha", motivo: "banco" });
  });

  test("banco sem as tabelas do login: motivo banco", () => {
    expect(conferirSaude(new Database(":memory:"))).toEqual({ ok: false, motivo: "banco" });
  });

  test("sem chave de assinatura: 503, motivo chaves", async () => {
    const b = banco();
    b.run("DELETE FROM jwks");
    const resposta = respostaDeSaude(b);
    expect(resposta.status).toBe(503);
    expect(await resposta.json()).toEqual({ status: "falha", motivo: "chaves" });
  });

  test("sem a tabela das chaves: motivo chaves", () => {
    const b = banco();
    b.run("DROP TABLE jwks");
    expect(conferirSaude(b)).toEqual({ ok: false, motivo: "chaves" });
  });

  test("a conferência é feita a cada chamada", () => {
    const b = banco();
    expect(conferirSaude(b)).toEqual({ ok: true });
    b.run("DELETE FROM jwks");
    expect(conferirSaude(b)).toEqual({ ok: false, motivo: "chaves" });
    b.run("INSERT INTO jwks VALUES ('2', 'publica', 'privada')");
    expect(conferirSaude(b)).toEqual({ ok: true });
  });
});
