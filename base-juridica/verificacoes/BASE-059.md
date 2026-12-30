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

Limite conhecido: no Estatuto da Pessoa com Deficiência a página escreve
"LIVRO II" e, na linha seguinte, "PARTE ESPECIAL"; o registro guarda a parte e
não o livro.

## Validação

- `auditar_base_juridica.py --strict`: nenhuma inconsistência estrutural;
- testes de manutenção (160) e do motor (126) passando;
- conferência registrada em `verificacoes.json`.
