# Advocacia Aberta

Seu assistente de IA consulta a legislação federal brasileira e a jurisprudência do STF e do STJ e
mostra o link oficial de cada item. É um servidor MCP (Model Context Protocol) aberto.

Funciona no Claude, no ChatGPT e no Gemini. Não precisa instalar nada e o conector não tem custo.
Cole este endereço como conector personalizado nas configurações do assistente:

```text
https://mcp.advocaciaaberta.org/mcp
```

[advocaciaaberta.org](https://advocaciaaberta.org) · [Licença MIT](LICENSE) · [English](#in-english)

## Como conectar

- **Claude:** Configurações → Conectores → *Adicionar conector personalizado* → cole o endereço.
- **ChatGPT:** barra lateral → *Plugins* → no alto, *Adicionar* → *Adicionar servidor MCP
  personalizado* → dê um nome, como `Advocacia Aberta` → cole o endereço em *URL do servidor* →
  em Autenticação, *Sem autenticação* → marque *Entendo e quero continuar* → *Criar como plugin*.
- **Gemini** (testado no plano Pro): barra lateral → *Personalizar* → *Conectores* →
  *Personalizado* → cole o endereço, marque o aceite do aviso do Google e conecte. Comece a
  conversa com `@Advocacia Aberta`. Sem o `@`, o Gemini responde pela busca do Google.
  Funcionou em 31/12/2026 numa conta Pro no Brasil, em português. A
  [ajuda do Google](https://support.google.com/gemini/answer/17209137) diz que, por enquanto, o
  recurso é para conta pessoal nos EUA, em inglês. Se a opção não aparecer para você, é por isso.

Depois pergunte em português, por exemplo: "O que diz a Súmula 7 do STJ?" ou "Existe tema
repetitivo sobre comissão de corretagem?". A resposta vem com o link do tribunal ou do Planalto
para você conferir.

Conector personalizado é recurso de cada assistente e depende do plano que você tem lá. O
passo a passo do ChatGPT está em vídeo de 3 minutos:
[Uma ferramenta para reduzir o risco de quem usa IA generativa no Direito](https://www.youtube.com/watch?v=boFnDG1CeSU).

## O que tem no acervo

| Coleção | Tamanho | Fonte |
|---|---|---|
| Legislação federal | 277 diplomas, mais de 23 mil dispositivos: Constituição, Código Civil, CPC, Código Penal, CPP, CLT, CDC, CTN e leis especiais | Planalto |
| Súmulas | 1.475, do STJ, do STF e vinculantes | STJ e STF |
| Jurisprudência em Teses | mais de 3.500 teses em 284 edições | STJ |
| Temas repetitivos | mais de 1.500 | STJ |
| Temas de repercussão geral | mais de 1.500 | STF |
| Informativo STF | mais de 11 mil julgados resumidos | STF |
| Espelhos de acórdãos | mais de 15 mil, da Corte Especial e das Seções | STJ |

A contagem exata é gerada a cada atualização e fica no
[catálogo da base](base-juridica/CATALOGO.md), junto com as limitações conhecidas. Uma rotina
automática confere o Planalto e o STJ de hora em hora e registra o
[antes e o depois](base-juridica/novidades.json) de cada mudança. O material do STF entra pelo
arquivo oficial, baixado à parte. O roteiro está em [ATUALIZACAO.md](base-juridica/ATUALIZACAO.md).

## Limites

- O acervo é uma cópia organizada das fontes oficiais. Antes de usar em peça, abra o link e
  confira o texto e a vigência na fonte.
- O conector cobre só Planalto, STF e STJ. Não tem tribunais estaduais, TRFs, TST nem TSE, e não
  tem todos os acórdãos do STJ: os espelhos são só dos órgãos que uniformizam a jurisprudência.
- A busca é por palavras. Em pergunta ampla o artigo certo pode não vir entre os primeiros.
- Achou erro ou link quebrado? Abra uma
  [issue](https://github.com/emidio-trancoso/advocacia-aberta/issues).

## Além do conector: 10 protocolos

O repositório também traz procedimentos escritos em português que um agente de IA executa passo a
passo: `organizar-caso`, `transcrever`, `diagnosticar`, `buscar-fontes`, `buscar-tjpr`,
`redigir-peca`, `revisar-peca`, `diagramar-peca`, `criar-protocolo` e `preparar-ambiente`. O que
cada um faz está em [AGENTS.md](AGENTS.md#protocolos-disponíveis).

Para usar, baixe esta pasta e abra no Claude Code ou no Codex. No Claude Code também dá para
instalar como plugin:

```text
/plugin marketplace add emidio-trancoso/advocacia-aberta
/plugin install advocacia-aberta
```

Cada protocolo é um texto em [.agents/skills/](.agents/skills/): também dá para abrir e colar no
chat de qualquer assistente. A maioria roda sem instalar nada; a busca no TJPR, a transcrição e a
diagramação só funcionam na sua máquina. Quando faltar alguma ferramenta, o protocolo
`preparar-ambiente` instala só o necessário.

Para ver o resultado antes de testar: um
[caso fictício resolvido do início ao fim](casos/exemplo-trafico-sintetico/) e um
[parecer diagramado em PDF](templates/parecer-trafico-drogas.pdf).

## Seus casos ficam com você

O método é público. Autos, áudios, dados pessoais, estratégias e peças de clientes não são. A
pasta `casos/` fica fora do Git por padrão. Leia a [política de sigilo e dados](SIGILO-E-DADOS.md)
antes de trabalhar com material real.

## Quem faz

Criado e mantido por [Emidio Trancoso](https://github.com/emidio-trancoso), CEO da
[Apolus](https://apolus.ai). A Apolus hospeda e opera a infraestrutura. O acervo e o método são
abertos: quem preferir não depender do endereço hospedado clona o repositório e roda tudo na
própria máquina.

Quem já contribuiu está em [CREDITOS.md](CREDITOS.md#contribuições). Para corrigir um dado ou
propor um protocolo, veja [CONTRIBUTING.md](CONTRIBUTING.md). O
[Manifesto](MANIFESTO.md) reúne os princípios do projeto e a lista de quem assina.

## Para quem programa

O conector é um servidor MCP em TypeScript e Bun, sem autenticação, com 9 ferramentas só de
leitura (`buscar_legislacao`, `buscar_leis_novas`, `buscar_sumula`, `buscar_tese`, `buscar_tema`, `buscar_tema_rg`,
`buscar_informativo`, `buscar_espelho` e `cobertura_da_base`), em [ferramentas/pesquisa/vade-mecum/](ferramentas/pesquisa/vade-mecum/). A ficha no
registro oficial de MCP é [`server.json`](server.json), com o nome `org.advocaciaaberta/acervo`.
A busca tem uma [suíte de avaliação](base-juridica/AVALIACAO-RECUPERACAO.md) com consultas julgadas
à mão. A
[arquitetura](docs/ARQUITETURA.md) e o [glossário](docs/GLOSSARIO.md) estão em `docs/`.

## Licença

Código, protocolos e documentação são distribuídos sob a licença [MIT](LICENSE). Leis, decisões e
outros textos de fontes oficiais mantêm a situação jurídica de origem (ver
[CREDITOS.md](CREDITOS.md)).

## In English

**Advocacia Aberta** is an open MCP server (Model Context Protocol) for Brazilian law: federal
statutes (Constitution, Civil Code, Civil Procedure Code, Penal Code, Labor Code, Consumer Code and
others) and case law from the Supreme Federal Court (STF) and the Superior Court of Justice (STJ).
It works with Claude, ChatGPT and Gemini at `https://mcp.advocaciaaberta.org/mcp`, free of charge,
and every item carries a link to the official source. The repository also ships ten agent skills
for legal work in Claude Code and Codex. Created and maintained by Emidio Trancoso, CEO of
[Apolus](https://apolus.ai), which hosts and operates the infrastructure. MIT licensed.
