# Advocacia Aberta

Seu assistente de IA consulta a legislação federal e a jurisprudência do STF e do STJ e mostra o
link oficial de cada item.

Funciona no Claude, no ChatGPT e no Gemini. Não precisa instalar nada e não tem custo. Cole este
endereço como conector (MCP) nas configurações do assistente:

```text
https://mcp.advocaciaaberta.org/mcp
```

[advocaciaaberta.org](https://advocaciaaberta.org) · [Licença MIT](LICENSE) · [English](#in-english)

## Como conectar

- **Claude:** Configurações → Conectores → *Adicionar conector personalizado* → cole o endereço.
- **ChatGPT:** barra lateral → *Plugins* → no alto, *Adicionar* → *Adicionar servidor MCP
  personalizado* → cole o endereço → em Autenticação, *Sem autenticação*.
- **Gemini** (testado no plano Pro): barra lateral → *Personalizar* → *Conectores* →
  *Personalizado* → cole o endereço, marque o aceite do aviso do Google e conecte. Comece a
  conversa com `@Advocacia Aberta`. Sem o `@`, o Gemini responde pela busca do Google.

Depois pergunte em português, por exemplo: "O que diz a Súmula 7 do STJ?" ou "Existe tema
repetitivo sobre comissão de corretagem?". A resposta vem com o link do tribunal ou do Planalto
para você conferir.

Conector personalizado é recurso de cada assistente e depende do plano que você tem lá. O
passo a passo do ChatGPT está em vídeo de 3 minutos:
[Uma ferramenta para reduzir o risco de quem usa IA generativa no Direito](https://www.youtube.com/watch?v=boFnDG1CeSU).

## O que tem no acervo

| Coleção | Tamanho em 31/12/2026 | Fonte |
|---|---|---|
| Legislação federal | 277 diplomas, mais de 23 mil dispositivos | Planalto |
| Súmulas | 1.475, do STJ, do STF e vinculantes | STJ e STF |
| Jurisprudência em Teses | mais de 3.500 teses em 284 edições | STJ |
| Temas repetitivos | mais de 1.500 | STJ |
| Temas de repercussão geral | mais de 1.500 | STF |
| Informativo STF | mais de 11 mil julgados resumidos | STF |
| Espelhos de acórdãos | mais de 15 mil, da Corte Especial e das Seções | STJ |

A contagem exata é gerada a cada atualização e fica no
[catálogo da base](base-juridica/CATALOGO.md). Uma rotina automática confere as fontes oficiais e
registra o [antes e o depois](base-juridica/novidades.json) de cada mudança. O roteiro está em
[ATUALIZACAO.md](base-juridica/ATUALIZACAO.md).

## Limites

- O acervo é uma cópia organizada das fontes oficiais. Antes de usar em peça, abra o link e
  confira o texto e a vigência na fonte.
- Não cobre tribunais estaduais nem todos os acórdãos do STJ. Os espelhos são só dos órgãos que
  uniformizam a jurisprudência.
- A busca é por palavras. Em pergunta ampla o artigo certo pode não vir entre os primeiros.
- As limitações conhecidas estão declaradas no [catálogo](base-juridica/CATALOGO.md) e no
  [backlog](base-juridica/BACKLOG.md), e o próprio conector as informa ao assistente.
- Nada aqui substitui a revisão de quem assina o trabalho.

## Além do conector: 10 protocolos

O repositório também traz procedimentos escritos em português que um agente de IA executa passo a
passo: organizar um caso, transcrever áudio, diagnosticar forças e fragilidades, buscar fontes,
redigir, revisar e diagramar uma peça. A lista está em [AGENTS.md](AGENTS.md#protocolos-disponíveis).

Para usar, baixe esta pasta e abra no Claude Code ou no Codex. No Claude Code também dá para
instalar como plugin:

```text
/plugin marketplace add emidio-trancoso/advocacia-aberta
/plugin install advocacia-aberta
```

A maioria dos protocolos roda sem instalar nada. Quando faltar alguma ferramenta, o protocolo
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

O conector é um servidor MCP em TypeScript e Bun, com 8 ferramentas só de leitura e sem
autenticação, em [ferramentas/pesquisa/vade-mecum/](ferramentas/pesquisa/vade-mecum/). A ficha no
registro oficial de MCP é [`server.json`](server.json), com o nome `org.advocaciaaberta/acervo`.
Toda mudança na busca passa por uma
[avaliação com consultas julgadas à mão](base-juridica/AVALIACAO-RECUPERACAO.md). A
[arquitetura](docs/ARQUITETURA.md) e o [glossário](docs/GLOSSARIO.md) estão em `docs/`.

## Licença

Código, protocolos e documentação são distribuídos sob a licença [MIT](LICENSE). Leis, decisões e
outros textos de fontes oficiais mantêm a situação jurídica de origem (ver
[CREDITOS.md](CREDITOS.md)).

## In English

**Advocacia Aberta** is an open corpus of Brazilian federal statutes and case law from the Supreme
Federal Court (STF) and the Superior Court of Justice (STJ), served to Claude, ChatGPT and Gemini
through a free MCP connector (`https://mcp.advocaciaaberta.org/mcp`). Every item carries a link to
the official source. The repository also ships ten protocols for legal work with AI agents.
Created and maintained by Emidio Trancoso, CEO of [Apolus](https://apolus.ai), which hosts and
operates the infrastructure. MIT licensed.
