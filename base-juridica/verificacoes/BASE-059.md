# BASE-059 — A hierarquia não registrava parte, livro nem subtítulo

**Data da verificação:** 2026-12-30
**Família:** `legislacao` (277 diplomas, adaptador `planalto_html_v1`)
**Origem:** medição feita ao fechar o `BASE-058`
**Severidade:** baixa para a consulta — o conector não exibe a hierarquia —, mas
o registro juntava sob o mesmo título e o mesmo número capítulos que a lei separa

## Sintoma

No Código Civil, "Da Sociedade em Comum" (art. 986) e "Da Sociedade Simples"
(art. 997) estavam ambos como Capítulo I do Título II: a lei os separa em
Subtítulo I e Subtítulo II. Na Lei de Registros Públicos nenhum artigo tinha
título, e os Capítulos I a XII se repetiam. Medido antes: 24 grupos em 7
diplomas.

## Causas (três)

1. O adaptador não reconhecia `PARTE`, `LIVRO` e `SUBTÍTULO` como divisões.
2. Parte das páginas escreve o marcador em cabeçalho (`<h1>TÍTULO I</h1>`) em
   vez de parágrafo, e só parágrafos eram lidos: a Lei de Registros Públicos, o
   Código Penal Militar, a Lei de Drogas e outras ficavam sem títulos ou capítulos.
3. O sufixo de letra seguido de ponto ("CAPÍTULO I-A. DO PATRIMÔNIO DE
   AFETAÇÃO", Lei 4.591) escapava da correção do `BASE-058`.

## Correção

- seis campos novos em `hierarchy`, presentes em todo dispositivo e nulos quando
  a lei não tem a divisão: `part`, `part_name`, `book`, `book_name`, `subtitle`,
  `subtitle_name`. Parte e livro aceitam as formas que não são algarismo romano
  ("Geral", "Especial", "Primeira", "Complementar");
- cada divisão reinicia as que ficam abaixo dela. Antes, os primeiros artigos de
  um livro novo herdavam o título e o capítulo do livro anterior;
- cabeçalho que é marcador de divisão entra na leitura, com a linha do nome;
  os demais cabeçalhos da página ("VETO", "ANEXO") continuam fora;
- "PARTE GERAL" e "TÍTULO I" no mesmo parágrafo (Código Penal) viram parte e título;
- marcador seguido de linha pontilhada é citação de outra lei e não reinicia nada.

Reprocessadas as mesmas páginas baixadas do Planalto em 30/12/2026 (execução
`2026-12-30-livro-e-parte`), sem nova coleta. Nenhum dispositivo entrou ou saiu.

## O que mudou

### Diplomas com a divisão registrada — 16

| Diploma | Divisões |
|---|---|
| `CAG` | livro |
| `CC` | livro, parte, subtítulo |
| `CCOM` | parte |
| `CE` | parte |
| `CP` | parte |
| `CPC` | livro, parte |
| `CPM` | livro, parte |
| `CPP` | livro |
| `CPPM` | livro |
| `CTN` | livro |
| `ECA` | parte |
| `EPD` | parte |
| `LC214` | livro |
| `LC227` | livro |
| `LCP` | parte |
| `LGT` | livro |

### Título, capítulo ou seção corrigidos — 1106 dispositivos em 14 diplomas

`CC` (53), `CF` (8), `CP` (12), `CPC` (28), `CPM` (411), `CPP` (22), `L13988` (28), `L14063` (21), `L14113` (58), `L4591` (6), `LC227` (8), `LD` (99), `LGT` (31), `LRP` (321).

São de dois tipos: artigos que herdavam a divisão do livro anterior e diplomas
cujos marcadores estavam em cabeçalho e não eram lidos.

### Texto — 128 dispositivos em 17 diplomas

`CAG` (2), `CC` (14), `CCOM` (1), `CE` (4), `CF` (1), `CP` (1), `CPC` (9), `CPM` (75), `CPP` (5), `CPPM` (4), `CTN` (2), `ECA` (1), `EPD` (1), `L13465` (1), `LC214` (2), `LC227` (2), `LGT` (3).

Em todos, o texto novo é o antigo **sem o final**: o que saiu é o marcador da
divisão seguinte (ou a rubrica do artigo seguinte), que vinha grudado no fim do
artigo — o art. 78 do Código Civil terminava em "LIVRO II DOS BENS". A conferência
desta verificação comparou os 23.123 textos e nenhum mudou de outro modo. O
índice de vigência ficou com um evento a menos (32.217).

## O que resta — 2 grupos, da própria fonte

- `CBA`, capítulo III: da exploração de serviços aéreos / serviços aéreos públicos
- `CMIN`, capítulo VII: da emprêsa de mineração / das disposições finais

Nos dois a compilação do Planalto mantém, sem riscar, o cabeçalho antigo e o
novo com o mesmo número (capítulo suprimido ou com redação nova). O registro
reproduz a fonte.

## Complemento do mesmo dia — três sobras resolvidas

Reprocessamento das mesmas páginas (execução `2026-12-30-sobras`); nenhum
dispositivo entrou ou saiu e nenhum texto mudou.

- **Nome de divisão partido em dois parágrafos.** Na Constituição, a seção do
  art. 111 ficava "Do Tribunal Superior do Trabalho, dos Tribunais Regionais";
  agora traz também "do Trabalho e dos Juízes do Trabalho". A segunda linha só é
  juntada quando começa em minúscula. Mudou em 8 dispositivos da Constituição e
  em 1 da Lei 9.478 ("Da Importação e Exportação de Petróleo, seus Derivados e
  Gás Natural").
- **Estatuto da Pessoa com Deficiência.** A página escreve "LIVRO I" e, na linha
  seguinte, "PARTE GERAL" (idem "LIVRO II" / "PARTE ESPECIAL"). O registro
  guardava a parte e apagava o livro; agora guarda os dois, com a parte como
  nome do livro. 131 dispositivos.
- **Artigos retidos.** Os 35 artigos que a página não devolve mais como
  dispositivo (revogados em bloco, na maioria) estavam com a hierarquia na forma
  antiga, em outras chaves e com outra grafia dos nomes. Passam ao contrato
  atual, com a divisão dos vizinhos lidos da fonte: 34 ficaram com a divisão de
  um vizinho; o art. 154 da CLT, sem vizinho que confira, manteve os valores
  que já trazia. Diplomas: `CC` (1), `CDC` (1), `CE` (5), `CLT` (15), `CP` (10),
  `CPP` (3).

Sobre os dois grupos da seção anterior (`CBA` e `CMIN`): conferidos de novo na
página. Em ambos o primeiro capítulo é o revogado ou suprimido, que a
compilação mantém sem riscar, e o segundo é o vigente, com o mesmo número. São
dois capítulos de nomes diferentes na fonte; o registro os reproduz e não há o
que corrigir.

## Validação

- `auditar_base_juridica.py --strict`: nenhuma inconsistência estrutural;
- testes de manutenção (162) e do motor (126) passando;
- conferência registrada em `verificacoes.json`.
