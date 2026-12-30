# BASE-058 — O número da divisão perdia o sufixo de letra

**Data da verificação:** 2026-12-30
**Família:** `legislacao` (277 diplomas, adaptador `planalto_html_v1`)
**Origem:** conferência interna das páginas de lei do site
**Severidade:** baixa para a consulta — o conector não exibe a hierarquia —, mas
o registro afirmava um número de capítulo que a fonte não traz

## Sintoma

No CDC, os arts. 46 a 54 ("Da Proteção Contratual") e os arts. 54-A a 54-G
("Da Prevenção e do Tratamento do Superendividamento") estavam registrados no
mesmo `chapter: "VI"`. A compilação oficial traz dois capítulos:
`CAPÍTULO VI` e `CAPÍTULO VI-A`, este incluído pela Lei nº 14.181, de 2021.

Fonte conferida em 30/12/2026:
<https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm>

## Causa

A expressão que reconhece o marcador parava no algarismo romano
(`^CAP[ÍI]TULO\s+([IVXLCDM]+|ÚNICO)\b`). O sufixo `-A` era descartado do número —
embora já fosse tratado na leitura do **nome** da divisão. O teste do próprio
adaptador fixava o resultado truncado (`chapter == "VI"` para "CAPÍTULO VI-A").

## Correção

O sufixo de uma letra, quando seguido de espaço, fim de linha ou parêntese,
passa a integrar o número de título, capítulo e seção. O traço que só separa
número e nome ("CAPÍTULO II-DA COBRANÇA") continua fora. Dois testes cobrem os
casos em `ferramentas/manutencao/tests/test_atualizar_base_juridica.py`.

## O que a recoleta mudou

Execução `2026-12-30-legislacao`: os 277 diplomas baixados do Planalto em
30/12/2026, validação sem erro, nenhum dispositivo removido.

### Só o número da divisão — 288 dispositivos em 32 diplomas

| Diploma | Dispositivos | Exemplo |
|---|---:|---|
| `CC` | 21 | art. 980-A: `title` de `I` para `I-A` |
| `CDC` | 7 | art. 54-A: `chapter` de `VI` para `VI-A` |
| `CF` | 2 | art. 156-A: `section` de `V` para `V-A` |
| `CFLO` | 1 | art. 11-A: `chapter` de `III` para `III-A` |
| `CLT` | 51 | art. 75-A: `chapter` de `II` para `II-A` |
| `CP` | 16 | art. 216-B: `chapter` de `I` para `I-A` |
| `CPP` | 2 | art. 350-A: `title` de `IX` para `IX-A` |
| `CTB` | 7 | art. 67-A: `chapter` de `III` para `III-A` |
| `CTN` | 1 | art. 82-A: `title` de `V` para `V-A` |
| `D2181` | 2 | art. 33-A: `section` de `I` para `I-A` |
| `DL73` | 16 | art. 88-A: `chapter` de `VII` para `VII-A` |
| `ECA` | 6 | art. 190-A: `section` de `V` para `V-A` |
| `EDT` | 6 | art. 41-B: `chapter` de `XI` para `XI-A` |
| `L13103` | 16 | art. 7: `section` de `IV` para `IV-A` |
| `L13988` | 13 | art. 15-A: `chapter` de `II` para `II-A` |
| `L6385` | 6 | art. 27-A: `chapter` de `VII` para `VII-A` |
| `L8080` | 8 | art. 26-A: `title` de `III` para `III-A` |
| `L9307` | 3 | art. 22-A: `chapter` de `IV` para `IV-A` |
| `L9478` | 7 | art. 68-A: `chapter` de `IX` para `IX-A` |
| `L9514` | 6 | art. 33-A: `chapter` de `II` para `II-A` |
| `L9784` | 7 | art. 49-A: `chapter` de `XI` para `XI-A` |
| `L9868` | 8 | art. 12-A: `chapter` de `II` para `II-A` |
| `LC123` | 5 | art. 61-E: `section` de `I` para `I-A` |
| `LC150` | 1 | art. 30-A: `chapter` de `I` para `I-A` |
| `LC214` | 7 | art. 323-G: `chapter` de `II` para `II-A` |
| `LC80` | 3 | art. 105-A: `section` de `III` para `III-A` |
| `LD` | 20 | art. 8-D: `chapter` de `II` para `II-A` |
| `LDB` | 6 | art. 36-A: `section` de `IV` para `IV-A` |
| `LGT` | 3 | art. 144-A: `title` de `III` para `III-A` |
| `LIA` | 1 | art. 10-A: `section` de `II` para `II-A` |
| `LREF` | 29 | art. 20-A: `section` de `II` para `II-A` |
| `MCI` | 1 | art. 28-A: `chapter` de `IV` para `IV-A` |

### Alterações da própria fonte desde 14/12/2026

A mesma recoleta trouxe o que o Planalto publicou depois da conferência
anterior. A coluna da direita reproduz as anotações de 2026 que a compilação
oficial traz no trecho novo; a vigência de cada alteração deve ser lida na
fonte.

| Diploma | Dispositivos novos | Dispositivos com texto alterado | Anotação na fonte |
|---|---|---|---|
| `CF` | — | 5, 7 | art. 7º, XV: Emenda Constitucional nº 141, de 2026 (a anotação passou de "Vide" para "Redação dada pela"); art. 5º: só um espaço |
| `CLT` | 441-A, 441-B, 441-C, 441-D, 441-E, 441-F, 441-G, 441-H, 441-I, 441-J, 441-K, 441-L, 441-M | — | Lei nº 15.601, de 2026 |
| `CPP` | — | 664 | Lei nº 15.605, de 2026 |
| `CTB` | 67-F | — | Lei nº 15.618, de 2026 |
| `ECA` | — | 14, 208 | Lei nº 15.450, de 2026; Lei nº 15.619, de 2026 |
| `EI` | 46-A | — | Lei nº 15.619, de 2026 |
| `EPD` | 10-A | 18 | Lei nº 15.602, de 2026; Lei nº 15.619, de 2026 |
| `L11977` | — | 20 | Medida Provisória nº 1.382, de 2026 |
| `L7689` | — | 3 | Lei nº 15.588, de 2026 |
| `L8212` | 23-A | 23 | Lei nº 15.601, de 2026 |
| `L9605` | 29-A | 29, 30, 31, 32 | Lei nº 15.587, de 2026 |
| `LDB` | — | 26 | Lei nº 15.607, de 2026 |
| `LRF` | — | 25 | Lei Complementar nº 237, de 2026 |

Há alterações só de grafia entre elas (espaço, hífen por travessão), que a
comparação conta como texto alterado.

## O que ficou de fora

Capítulos repetidos por falta de **livro** e **parte** no registro
(24 grupos em 7 diplomas: `CBA` (1), `CC` (6), `CMIN` (1), `CPPM` (2), `L4591` (1), `LD` (1), `LRP` (12)).
É outro defeito, registrado como `BASE-059`.

## Validação

- `auditar_base_juridica.py --strict`: nenhuma inconsistência estrutural;
- testes de manutenção e do motor passando, com as medidas fixadas atualizadas
  (23.123 dispositivos; índice de vigência com 7.423 artigos e 32.218 eventos);
- conferência registrada em `verificacoes.json` por recoleta.
