# Arquitetura da Advocacia Aberta

Este documento explica quais ativos o repositório possui e como eles se relacionam.
Descreve só o que existe hoje.

## A unidade do projeto

A Advocacia Aberta existe para que o trabalho jurídico com IA seja **eficaz e confiável** —
e sustenta que isso se resolve nos dados e no método, não no discurso (ver o
[Manifesto](../MANIFESTO.md)). Para entregar isso, combina três ativos principais:

1. **conhecimento jurídico estruturado** — legislação, súmulas, temas e teses;
2. **método jurídico explícito** — protocolos de contexto e de execução do trabalho;
3. **capacidade operacional** — motores locais de pesquisa e processamento.

Adaptadores permitem que agentes diferentes executem esses ativos, enquanto a pasta
de casos mantém os dados privados fora da camada pública.

```text
Dados do caso
    ↓
Protocolo de contexto
    ↓
Protocolo operacional
    ↓
Motor ou ferramenta ↔ Base jurídica curada
    ↓
Resultado rastreável
    ↓
Revisão profissional
```

## As seis camadas

### 1. Base jurídica curada

É o acervo estruturado consultado pelos motores de pesquisa. O repositório contém hoje
snapshots de legislação, súmulas, temas repetitivos e Jurisprudência em Teses.

O valor dessa camada não está apenas no texto público, mas na reunião, normalização,
indexação, classificação, preservação de links e conexão com os protocolos.

Requisitos desta camada:

- catálogo de cobertura;
- proveniência por conjunto de dados;
- data de coleta e data de referência;
- rotina reproduzível de atualização;
- comparação entre versões;
- validação contra a fonte oficial correspondente;
- indicação clara de limitações.

### 2. Protocolos fundamentais

São regras que governam todos os demais trabalhos:

- gerenciamento de contexto;
- verificação de fontes;
- proteção de sigilo e dados;
- registro de incerteza;
- separação entre documento, síntese e conclusão.

O atual `GERENCIAR-CONTEXTO.md` é o primeiro protocolo fundamental do projeto.

### 3. Protocolos operacionais

Descrevem tarefas jurídicas com entrada, saída, passos, critérios de qualidade e
condições de parada. O acervo atual inclui organização, transcrição, diagnóstico,
pesquisa, redação, revisão e diagramação.

Esses protocolos são distribuídos como Agent Skills: o **protocolo** é a fonte conceitual e a
skill é a forma de distribuição e execução.

### 4. Motores e ferramentas

Executam busca, transformação ou geração de artefatos. Não são responsáveis pela
conclusão jurídica: fornecem capacidade operacional ao protocolo.

Exemplos atuais:

- motor local de pesquisa jurídica **Vade Mecum** (`vade-mecum`);
- pesquisa de acórdãos do TJPR;
- transcrição local de áudio e vídeo;
- separação de autos extensos;
- diagramação de peças em PDF.

### 5. Adaptadores

Traduzem os protocolos para as superfícies de execução. Hoje o projeto mantém:

- `.agents/skills/` para o padrão Agent Skills e Codex (fonte canônica);
- `.claude/skills/` para Claude Code, nível projeto (espelho gerado);
- `.claude-plugin/` mais `skills/` para distribuição e instalação como plugin do Claude
  Code (espelho gerado a partir da mesma fonte);
- `.codex-plugin/` para distribuição como plugin da OpenAI (ChatGPT Web e Codex). A v0.2
  publicou um **bundle curado** com só as skills autônomas (`organizar-caso`,
  `diagnosticar`), que rodam no ChatGPT Web hospedado sobre documentos anexados, sem
  ferramenta externa; é gerado da mesma fonte canônica (ver `.codex-plugin/README.md`).
  A v0.3 acrescenta um **MCP hospedado** (`mcp.advocaciaaberta.org/mcp`) que conecta o
  acervo — busca de legislação, súmulas, temas, teses e julgados — direto ao Claude e ao
  ChatGPT; buscas ao vivo (TJPR) e ferramentas locais seguem na via plena;
- `AGENTS.md` e `CLAUDE.md` para instruções persistentes.

Adaptadores não devem conter conhecimento jurídico exclusivo. Se uma regra existe
somente em um adaptador, ela corre o risco de desaparecer ao trocar de plataforma. Por
isso todos os espelhos de skills são gerados de `.agents/skills/`, nunca editados à mão.

### 6. Espaço privado de casos

`casos/` é o espaço operacional do usuário. Nele ficam autos, transcrições, análises,
fundamentação específica e peças. Essa camada não integra o acervo público e é ignorada
pelo Git por padrão, exceto pelo modelo vazio e sua documentação.

## Inventário atual

| Ativo | Local atual | Papel conceitual |
|---|---|---|
| Catálogo e backlog | `base-juridica/` | Governança inicial da base jurídica |
| Manifesto e pipeline de atualização | `base-juridica/fontes.json` e `ferramentas/manutencao/` | Coleta, transformação, validação e promoção controlada |
| Legislação, súmulas, temas e teses | `ferramentas/pesquisa/vade-mecum/data/` | Base jurídica curada |
| Vade Mecum — motor de busca local | `ferramentas/pesquisa/vade-mecum/src/` | Motor jurídico |
| Busca TJPR | `ferramentas/pesquisa/busca-tjpr/` | Motor jurídico externo |
| Transcrição | `ferramentas/processamento/transcrever/` | Motor de processamento |
| Skills canônicas | `.agents/skills/` | Protocolos + adaptador atual |
| Skills Claude | `.claude/skills/` | Espelho de compatibilidade |
| Gestão de contexto | `GERENCIAR-CONTEXTO.md` | Protocolo fundamental |
| Casos | `casos/` | Espaço privado de trabalho |

## Regras de dependência

Para evitar novo acoplamento:

1. protocolos podem consultar a base por meio de motores;
2. motores não tomam a decisão jurídica final;
3. dados voláteis não ficam copiados dentro dos protocolos;
4. adaptadores não guardam lógica jurídica exclusiva;
5. casos privados nunca alimentam automaticamente a base pública;
6. resultados derivados devem apontar documento ou fonte de origem;
7. ausência de fonte é um estado válido e deve ser registrada.

## Critério de sucesso

A arquitetura estará cumprindo sua função quando for possível trocar o agente de IA,
atualizar o motor de pesquisa ou ampliar a base jurídica sem reescrever o método de
trabalho e sem expor os dados dos casos.
