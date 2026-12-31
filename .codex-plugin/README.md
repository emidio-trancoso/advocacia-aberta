# Adaptador de plugin OpenAI/Codex

Este diretório torna a Advocacia Aberta instalável como **plugin da OpenAI** (Work Mode
no ChatGPT Web e no Codex). Ele coexiste com `.claude-plugin/` — um não substitui o outro.

## O que este plugin publica (v0.3)

Um **bundle curado de 5 skills** que cobrem o fluxo completo no ChatGPT Web hospedado,
operando sobre documentos **anexados na conversa**:

- `organizar-caso` → `SUMARIO.md`
- `diagnosticar` → `DIAGNOSTICO.md`
- `buscar-fontes` → pesquisa no acervo jurídico (via **MCP**, ver abaixo)
- `redigir-peca` → a peça
- `revisar-peca` → o relatório de revisão

A `buscar-fontes` (e, por dependerem dela, `redigir`/`revisar`) usa o servidor **MCP** do
Vade Mecum quando conectado; no repositório, cai no CLI do Bun. As skills puramente locais —
`buscar-tjpr` (scraping), `transcrever` (whisper), `diagramar-peca` (typst) — **não** entram
neste bundle; seguem disponíveis para quem usa o Codex/desktop sobre o repositório completo.

## Layout

```text
.codex-plugin/
├── plugin.json     # manifesto (metadados + bloco interface)
├── skills/         # BUNDLE CURADO — gerado, nunca editado à mão
└── README.md
```

- `skills/` é **gerado** a partir da fonte canônica `.agents/skills/` por
  `ferramentas/manutencao/sincronizar-skills.sh` (só as skills da whitelist) e validado
  por `ferramentas/manutencao/verificar_compatibilidade.py` como subconjunto byte-idêntico.
  Não edite `skills/` diretamente: edite `.agents/skills/` e rode o sincronizador.
- O campo `"skills": "./skills/"` do manifesto assume resolução **relativa ao diretório do
  manifesto** (`.codex-plugin/`). **A confirmar** com o `@plugin-creator`/marketplace local
  antes da submissão: se a resolução for relativa à raiz do plugin (raiz do repo), trocar
  para `"./.codex-plugin/skills/"`. Não deixar `"./skills/"` apontar para o `skills/` da
  raiz — aquele é o espelho completo de 10 skills, usado pelo `.claude-plugin/`.

## Caminhos portáveis

Scripts empacotados devem referenciar a raiz do plugin por variável de ambiente, na ordem:
`${PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:-.}}` — `PLUGIN_ROOT`/`PLUGIN_DATA` são as do Codex;
`CLAUDE_PLUGIN_ROOT`/`CLAUDE_PLUGIN_DATA` são aliases legados que o Codex também exporta.

## Conectar o MCP jurídico (v0.3)

O servidor MCP (Vade Mecum) é um só, consumido pelos dois agentes a partir da URL pública
`https://mcp.advocaciaaberta.org/mcp`:

- **Claude** — em claude.ai, adicione um **connector remoto** por URL (Settings →
  Connectors). No Claude Code, o plugin de `.claude-plugin/` já declara o servidor em
  `mcpServers` (desde a v0.2.0): instalar o plugin conecta o acervo.
- **Codex/OpenAI** — desde a v0.4.0 o manifesto declara o servidor remoto em `mcpServers`
  (`"type": "http"`, `"url"`), no mesmo formato do Claude. O Codex aceita esse objeto no
  manifesto (`codex-rs/core-plugins/src/manifest.rs`, `resolve_manifest_mcp_servers`) e o
  transporte HTTP (`codex-rs/codex-mcp/src/plugin_config.rs`), conferido no código-fonte em
  28/10/2026. **Falta testar** num Codex ou no Work Mode instalado. Na submissão pública, o MCP
  remoto é registrado como app com a URL + verificação de domínio em
  `/.well-known/openai-apps-challenge`.

## Envio à loja de plugins da OpenAI

O plugin foi enviado para análise em 30/12/2026, em `platform.openai.com/plugins`, na versão
0.4.0. O pacote enviado sai deste diretório por um script, sem edição à mão:

```bash
ferramentas/manutencao/empacotar-plugin-openai.sh   # gera advocacia-aberta-plugin.zip
```

A plataforma pede uma disposição diferente da que o Codex lê do clone, e o script faz a
conversão: as skills vão para `skills/<nome>/SKILL.md` na raiz do ZIP, o servidor MCP vai para
`.mcp.json` com `"auth": {"type": "none"}`, e o manifesto passa a apontar para os dois. O
bloco `interface` (ícone, site, suporte, privacidade, termos) e o bloco
`extensions.com.openai` (cinco casos de teste positivos, três negativos, vídeo de demonstração
e notas de versão) moram no `plugin.json` daqui e seguem iguais no pacote.

As regras da loja recusam descrição que mande acionar a ferramenta além do que a pessoa
pediu. A da skill `buscar-fontes` e as instruções do conector ficam dentro do propósito
("toda pergunta de direito brasileiro"), sem "mesmo que a pessoa não peça".

Três regras da checagem automática que custaram um reenvio: `tools_triggered` é texto, e não
lista; `shortDescription` tem no máximo 30 caracteres; e a descrição não pode prometer
resultado ("não inventa citações" foi lido como garantia e trocado pela descrição do que as
skills orientam o assistente a fazer). A posse do domínio se prova com o código do painel
servido em `https://mcp.advocaciaaberta.org/.well-known/openai-apps-challenge`.

## Teste privado (sem submeter nada) — app desktop / Codex

Plugins não publicados são **desktop-only**: só dá para instalá-los no app desktop do
ChatGPT (Work Mode) ou no Codex, não no ChatGPT Web hospedado.

Fluxo recomendado:

1. No Work Mode/Codex, use o `@plugin-creator` para validar o manifesto e **gerar o
   entry do marketplace local** — ele é a fonte de verdade do esquema atual.
2. Reinicie o app desktop; em **Plugins**, escolha o marketplace no seletor e instale o
   plugin. Ele é instalado em `~/.codex/plugins/cache/$MARKETPLACE/$PLUGIN/local/`.
3. Invoque as skills: `@organizar-caso` / `@diagnosticar` (Work Mode) ou `$organizar-caso`
   (Codex CLI), anexando PDFs sintéticos.
4. Confirme que o `SUMARIO.md`/`DIAGNOSTICO.md` são entregues como arquivos e que nenhuma
   afirmação sem fonte é inventada.

Sobre `.agents/plugins/marketplace.json`: o esquema real usa `source` como objeto
(`{"source": "local", "path": "./..."}`), `policy` e `interface`. O `source.path` de uma
fonte `local` precisa ficar **dentro da raiz do marketplace** — como o plugin mora na raiz
do repositório, o arquivo aqui é um ponto de partida; **confirme/regenere com o
`@plugin-creator`** (ou use uma fonte `git-subdir` apontando para o repo).

## Pendências antes da submissão pública (não são código)

O manifesto ainda **não** declara os itens abaixo de propósito — referenciar URL ou asset
que não abre viola o princípio "a fonte tem que abrir". Preencher e adicionar ao `interface`
antes de submeter:

- `privacyPolicyURL` e `termsOfServiceURL` — páginas https públicas (ex.: GitHub Pages).
- `composerIcon`, `logo`, `logoDark`, `screenshots` — assets PNG de marca.
- Confirmar o valor de `category` contra a lista aceita no portal.
- Identidade verificada na OpenAI Platform + permissão `Apps Management: Write`.
- 5 casos de teste positivos + 3 negativos e os países de disponibilidade.

Referências oficiais: [Build plugins](https://learn.chatgpt.com/docs/build-plugins) ·
[plugin.json spec](https://github.com/openai/codex/blob/main/codex-rs/skills/src/assets/samples/plugin-creator/references/plugin-json-spec.md) ·
[Submit plugins](https://learn.chatgpt.com/docs/submit-plugins).
