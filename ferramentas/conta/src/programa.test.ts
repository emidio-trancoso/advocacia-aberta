import { expect, test } from "bun:test";

import { categoriaDoPrograma } from "./programa";

test("o assistente que se registra com a pasta entre parênteses entra na categoria, sem o texto", () => {
  expect(categoriaDoPrograma("Claude Code (meu-projeto)")).toBe("Claude Code");
  expect(categoriaDoPrograma("Claude Code (ana@exemplo.test)")).toBe("Claude Code");
  expect(categoriaDoPrograma("Claude Code (a) de ana@exemplo.test")).toBe("outros");
  expect(categoriaDoPrograma("Claude Code ()")).toBe("outros");
});

test("os nomes vistos em produção caem na categoria esperada", () => {
  expect(categoriaDoPrograma("Claude")).toBe("claude.ai");
  expect(categoriaDoPrograma("ChatGPT")).toBe("ChatGPT");
  expect(categoriaDoPrograma("Codex")).toBe("Codex");
  expect(categoriaDoPrograma("Google")).toBe("Gemini");
  expect(categoriaDoPrograma("Google Antigravity")).toBe("outros");
});
