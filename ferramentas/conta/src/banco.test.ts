import { describe, expect, test } from "bun:test";
import { abrirBanco, ESPERA_DA_TRAVA_MS } from "./banco";

describe("como o serviço abre o banco", () => {
  test("a escrita espera por outra conexão em vez de falhar na hora, e as chaves estrangeiras valem", () => {
    const b = abrirBanco(":memory:");
    expect(ESPERA_DA_TRAVA_MS).toBe(5000);
    expect(b.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(b.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  });
});
