# Catálogo da base jurídica

<!-- gerado:cabecalho -->
| Campo | Valor |
|---|---|
| Contagens | geradas dos arquivos publicados por `gerar_catalogo.py`; não são escritas à mão |
| Arquivo mais recente da base | 2026-12-31 |
| Local atual dos dados | `ferramentas/pesquisa/vade-mecum/data/` |
| Escopo | inventário, metadados, cobertura do motor e rastreabilidade interna |
<!-- /gerado:cabecalho -->

Este catálogo descreve o que o repositório contém. Ele **não confirma externamente**
a vigência, a completude ou a correspondência de cada registro com a fonte oficial na
data de uso.

## Como repetir a auditoria

```bash
python3 ferramentas/manutencao/auditar_base_juridica.py
```

Para obter os dados estruturados:

```bash
python3 ferramentas/manutencao/auditar_base_juridica.py --json
```

## Visão geral

<!-- gerado:visao-geral -->
| Acervo | Arquivos principais | Quantidade observada | Tamanho ou cobertura |
|---|---:|---:|---|
| Legislação | 277 | 23.123 registros | 277 diplomas |
| Súmulas | 3 | 1.475 registros | STJ, STF e vinculantes do STF |
| Jurisprudência em Teses | 1 | 3.526 teses | 284 edições do STJ |
| Temas repetitivos | 1 | 1.513 temas | STJ |
| Temas de repercussão geral | 1 | 1.511 temas | STF |
| Informativo STF | 1 | 11.674 julgados | 1.230 edições do STF |
| Espelhos de acórdãos | 1 | 15.797 acórdãos | 4 órgãos uniformizadores do STJ |
| Índices auxiliares | 554 em `indices/` + 2 de súmulas + índices embutidos | derivados | palavras-chave, termos de busca e anotações de vigência |
| Declarações de método | 2 | 18 limitações + 3 equivalências | `limitacoes.json` e `lexico_juridico.json`, curados |
| Leis publicadas | 1 | 195 mudanças de artigo | o que já foi publicado e ainda não vale ou não foi consolidado |
| Total em JSON | 290 | — | 107.717.663 bytes, cerca de 108 MB |
<!-- /gerado:visao-geral -->

Os números acima são contados diretamente nos JSONs a cada atualização da base. `gerado_em` e `generatedAt`
indicam geração do arquivo, não garantem a data de vigência do conteúdo.

## Legislação

<!-- gerado:legislacao-nucleo -->
Todos os 23.123 registros legislativos possuem URL individual. Os metadados apontam
para páginas compiladas do Planalto.

| Código | Diploma | Gerado em | Registros | Índice |
|---|---|---:|---:|---|
| `ADCT` | Ato das Disposições Constitucionais Transitórias | 2026-12-30 | 151 | curado preservado + complemento derivado |
| `CC` | Código Civil | 2026-12-30 | 2.084 | curado preservado + complemento derivado |
| `CDC` | Código de Defesa do Consumidor | 2026-12-30 | 131 | derivado (texto integral) |
| `CE` | Código Eleitoral | 2026-12-30 | 387 | derivado (texto integral) |
| `CF` | Constituição Federal | 2026-12-30 | 283 | curado preservado + complemento derivado |
| `CLT` | Consolidação das Leis do Trabalho | 2026-12-30 | 1.040 | curado preservado + complemento derivado |
| `CP` | Código Penal | 2026-12-30 | 432 | curado preservado + complemento derivado |
| `CPC` | Código de Processo Civil | 2026-12-30 | 1.074 | curado preservado + complemento derivado |
| `CPP` | Código de Processo Penal | 2026-12-30 | 849 | curado preservado + complemento derivado |
| `CTB` | Código de Trânsito Brasileiro | 2026-12-30 | 392 | derivado (texto integral) |
| `CTN` | Código Tributário Nacional | 2026-12-30 | 229 | curado preservado + complemento derivado |
| `ECA` | Estatuto da Criança e do Adolescente | 2026-12-30 | 329 | derivado (texto integral) |
| `LBPS` | Lei de Benefícios da Previdência Social | 2026-12-30 | 177 | derivado (texto integral) |
| `LD` | Lei de Drogas | 2026-12-30 | 99 | derivado (texto integral) |
| `LEP` | Lei de Execução Penal | 2026-12-30 | 219 | derivado (texto integral) |
| `LGPD` | Lei Geral de Proteção de Dados Pessoais | 2026-12-30 | 79 | derivado (texto integral) |
| `LINDB` | Lei de Introdução às Normas do Direito Brasileiro | 2026-12-30 | 30 | derivado (texto integral) |
| `LLC` | Lei de Licitações e Contratos Administrativos | 2026-12-30 | 196 | derivado (texto integral) |
| `LMP` | Lei Maria da Penha | 2026-12-30 | 57 | derivado (texto integral) |
<!-- /gerado:legislacao-nucleo -->

Na coluna "Índice", **curado preservado** é o índice invertido legado
`indexes.keywords`, estrutural para o ranking do núcleo e mantido como artefato
preservado; **complemento derivado** e **derivado (texto integral)** são os
índices reproduzíveis do `BASE-019` em `data/indices/`, que reproduzem a
semântica da busca em texto integral. CDC, CE e CTB também guardam
palavras-chave curadas por registro, preservadas nos dados mas não usadas pelo
motor de busca.

A tabela acima cobre o núcleo e o piloto (19 diplomas, 8.189 registros; as
contagens refletem a recaptura com o rótulo "Art. 1º-A" corrigido); os
demais diplomas da expansão estão resumidos por grupo mais abaixo, e o
inventário completo sai do auditor. O snapshot de 2026-07-19 foi o
primeiro produzido integralmente pelo pipeline reproduzível: o ganho de
registros nos 11 diplomas originais vem principalmente de artigos revogados
retidos que o processo legado omitia, além de dispositivos novos como o art.
121-B e o art. 147-C do CP e o art. 699-A do CPC. Os índices invertidos
curados são enriquecimentos legados preservados na transformação; desde o
`BASE-019`, os dispositivos que eles não cobrem entram no índice derivado
regenerável, e um teste garante a cobertura 1:1 — 314 dispositivos do núcleo
que estavam invisíveis à busca textual (ex.: CLT art. 7º, CPP arts. 3º-A a
3º-F, CP arts. 121-B e 147-C) voltaram a ser recuperáveis.

A revisão da expansão descobriu defeitos tipográficos nas páginas do Planalto
("Art 4º" sem ponto na Lei 6.001; "Art . 16." com espaço na Lei 6.880) e o
adaptador passou a tolerá-los. A recaptura dos diplomas do núcleo com a regra
corrigida recuperou o art. 1.636 do CC (antes absorvido no art. 1.635) e
reconciliou com a fonte oficial os arts. 554, 555, 571, 572 e 575 da CLT e o
art. 67-B do CTB, que estavam retidos do snapshot legado sem rótulo.

Em 17/10/2026 (`BASE-050`, relatado pela comunidade na issue #26) a transformação
passou a reconhecer a redação anterior que o Planalto exibe **riscada** também
quando a marca `<strike>` abre dentro do próprio parágrafo — o padrão das
páginas não compiladas, 195 dos 277 diplomas. Até então esse texto entrava no
artigo como texto comum, antes da redação vigente e sem marca (o art. 26, § 2º,
da Lei 9.514 saía duas vezes, a revogada primeiro). Sob caput em vigor, o
parágrafo riscado fica de fora e o artigo volta a trazer uma única redação por
dispositivo, como o `BASE-044` declara; artigo inteiro riscado (revogado, sem
substituto) segue retido com os seus parágrafos, e parágrafo riscado seguido de
"(Revogado ...)" ou "(Vide ADIN ...)" fora da marca é preservado com a anotação.
Detalhe e medição em [verificacoes/BASE-050.md](verificacoes/BASE-050.md).

Os diplomas incorporados pela expansão (piloto de 8 leis e fatias do manifesto
[`expansao/normas.json`](expansao/normas.json)) não possuem índice curado: a
busca usa o índice derivado do `BASE-019`, que reproduz a semântica do texto
integral dos dispositivos. Particularidades observadas na
fonte e preservadas no snapshot:

- a página da Lei 8.213/1991 consolida os arts. 145 a 147 numa única linha de
  revogação ("Art. 144. a Art. 147. Revogado"), registrada no art. 144; não há
  registros separados para 145–147;
- a página da LGPD apresenta o art. 57 com defeito tipográfico ("Art. 5 7.
  (VETADO)."), e o dispositivo vetado não gera registro próprio;
- os arts. 337-E a 337-P citados na página da Lei 14.133/2021 pertencem ao
  Código Penal (inseridos pelo art. 178 daquela lei) e ficam registrados apenas
  em `CP`; a transformação exclui dispositivos cujo rótulo aponta para outra
  norma.

### Expansão por grupos

A expansão é dirigida pelo manifesto versionado
[`expansao/normas.json`](expansao/normas.json) (258 normas, com sigla, URL
oficial validada e grupo). `gerar_expansao_legislacao.py` materializa cada
grupo (conjunto em `fontes.json`, stubs e entradas geradas do registro do
motor), `revisar_expansao.py` apoia a revisão da captura e a promoção segue o
protocolo comum. O inventário por diploma sai de
`auditar_base_juridica.py --json`.

<!-- gerado:legislacao-grupos -->
| Grupo | Diplomas | Registros | Sem arquivo publicado |
|---|---:|---:|---:|
| `codificadas` | 7 | 1.956 | 0 |
| `codificadas_ccom` | 1 | 448 | 0 |
| `estatutos` | 17 | 1.404 | 0 |
| `esparsas_penal` | 17 | 516 | 0 |
| `esparsas_processual_constitucional` | 19 | 504 | 0 |
| `esparsas_civel_familia` | 18 | 637 | 0 |
| `esparsas_imobiliario_agrario` | 10 | 614 | 0 |
| `esparsas_consumidor_bancario` | 24 | 1.296 | 0 |
| `esparsas_regulatorio_outros` | 19 | 1.262 | 0 |
| `esparsas_trabalhista` | 27 | 574 | 0 |
| `esparsas_previdenciario` | 12 | 441 | 0 |
| `esparsas_tributario` | 16 | 812 | 0 |
| `esparsas_administrativo` | 23 | 1.295 | 0 |
| `esparsas_empresarial` | 28 | 1.649 | 0 |
| `empresarial_d2044` | 1 | 57 | 0 |
| `esparsas_eleitoral` | 13 | 379 | 0 |
| `decretos` | 1 | 23 | 0 |
| `consumidor_bancario_l15040` | 1 | 134 | 0 |
| `reforma_tributaria` | 2 | 762 | 0 |
| `tributario_lc225` | 1 | 58 | 0 |
| `educacao_lc220` | 1 | 64 | 0 |
<!-- /gerado:legislacao-grupos -->

Todas as normas do manifesto estão materializadas e promovidas (a coluna "Sem arquivo publicado" acima fica em zero); o grupo
`pendentes_especiais` foi esvaziado em 2026-07-19. O Código Comercial de 1850
(`CCOM`), antes retido
porque a página compilada mistura duas numerações (o corpo do Código, arts. 1º
a 913, e o Título Único da administração da justiça comercial, com arts. 1º a
30 próprios), foi capturado com o marcador `fim_antes` ("TÍTULO ÚNICO"), que
encerra a extração no corpo do Código — 448 dispositivos entre os arts. 457 e
913. A página consolida sem rótulo individual os arts. 1º a 456 (Parte
Primeira, revogada pelo CC/2002) e os arts. 731 a 739 (Título IX do comércio
marítimo, revogados pela Lei 7.542/1986); não há registros para essas faixas.
Vigência: subsiste essencialmente a Segunda Parte (comércio marítimo) — a
conferência é por dispositivo, como em todo o acervo. O Decreto 2.044/1908
(letra de câmbio e nota promissória, `D2044`), antes retido porque a URL da
planilha servia o Decreto 2.044/1996 (isenção de vistos) — divergência
flagrada pela conferência de cabeçalho do revisor —, foi capturado da página
oficial localizada em `ccivil_03/decreto/historicos/dpl/dpl2044-1908.htm`
(cabeçalho conferido: "DECRETO Nº 2.044, DE 31 DE DEZEMBRO DE 1908"), com os
57 artigos em sequência completa e a ortografia da época preservada; o
adaptador passou a tolerar as formas "TITULO", "CAPITULO" e "SECÇÃO" sem
acento, com teste. Observações das
fatias promovidas: a página oficial confirma o nome atual "Estatuto da Pessoa
Idosa" (Lei 14.423/2022), mantida a sigla `EI`; a linha da planilha rotulada
"Estatuto do Estrangeiro" corresponde à Lei de Migração (`LMIG`); os arts. 4º
e 39 da Lei 6.001, sete artigos da Lei 6.880 e os rótulos de abertura de seis
leis trabalhistas (3.207, 4.950-A, 5.584, 6.321, 6.533 e 6.615) só existem na
fonte com rótulo tipográfico defeituoso ("Art 1º"/"Art . 1º") e passaram a ser
capturados. Nas codificadas, o CBA, o CBT e o CPPM apresentam revogações em
faixa numa linha única da página oficial (ex.: "Art. 77 a 85. Revogado"),
registradas no primeiro número da faixa, e a página do CPM tem árvore HTML com
profundidade ~1.700 por tags nunca fechadas, tolerada pelo parser. Na fatia
tributária, os arts. 42 e 43 da Lei 10.637/2002 aparecem na página apenas como
citação pontilhada de lei alterada, e artigos isolados (DL 1.598 art. 66; Lei
7.713 arts. 28 e 29; Lei 10.637 arts. 39 e 40) são omitidos pela própria página
oficial. Três refinamentos posteriores do adaptador, com testes: o rótulo
com ordinal antes do sufixo ("Art. 1º-A") passou a ser reconhecido — a
recaptura das fatias promovidas separou cerca de 80 dispositivos que estavam
absorvidos no artigo anterior (ex.: arts. 2º-A a 9º-A da Lei 7.998); redações
pontilhadas de normas alteradas ("Art. 155. ....." na Lei 6.515) deixaram de
virar artigos; e artigos vetados da própria lei com rótulo ligado à mensagem
de veto (Lei 11.804) passaram a ser preservados. A página da Lei 13.165
reproduz sem nenhum marcador o texto do art. 59-A da Lei 9.504 (promulgado
após derrubada de veto); o manifesto ganhou o campo de descarte explícito por
número (`descartar_artigos`), e o dispositivo fica registrado apenas na Lei
9.504. O mesmo descarte explícito cobre os arts. 1.358-C a 1.358-U do Código
Civil reproduzidos sem marcador na página da Lei 13.777, e a página da Lei
11.977 omite os arts. 46 a 71, revogados pela Lei 14.620/2023. Na Lei 8.112,
avisos de revogação de artigos consecutivos dividem o mesmo parágrafo na
página (ex.: arts. 88 e 89; 232 a 235) e ficam registrados no primeiro
número do parágrafo. Nos decretos de promulgação de tratados (Convenções de
Haia e de Nova York), o anexo usa "Artigo 1º" e não vira registro próprio: o
texto da convenção fica anexado ao último artigo do decreto, pesquisável pelo
texto integral.

### Cobertura real do motor legislativo

<!-- gerado:legislacao-cobertura -->
| Superfície | Cobertura observada |
|---|---|
| Arquivos disponíveis | 277 diplomas; a lista completa está no registro do motor e no manifesto da expansão |
| Códigos declarados no TypeScript | 277; sem arquivo: 0 |
| Busca `todos` | 277 códigos; fora dela: 0 |
| Esquema MCP e sua documentação | gerados a partir do mesmo registro central |
<!-- /gerado:legislacao-cobertura -->

Desde a conclusão de `BASE-002` e `BASE-003`:

- todo diploma presente é automaticamente incluído na busca `todos` e no enum MCP;
- `EI` não é anunciado nem carregado enquanto não houver base correspondente;
- adicionar um diploma exige uma única entrada no registro, além do JSON auditado.

## Súmulas

<!-- gerado:sumulas -->
| Conjunto | Gerado em | Registros | Estado dos registros | URLs oficiais |
|---|---:|---:|---|---:|
| STJ | 2026-07-19 | 676 | 647 ativa; 29 cancelada | 676 |
| STF não vinculantes | 2026-07-30 | 736 | 724 ativa; 10 cancelada; 1 alterada; 1 superada | 736 |
| STF vinculantes | 2026-07-23 | 63 | 62 aprovada; 1 cancelada | 63 |
<!-- /gerado:sumulas -->

As contagens, os estados e a presença de URLs são coerentes com os metadados. A
auditoria não comparou os enunciados nem os estados atuais com os portais dos
tribunais.

### Índices derivados de súmulas e de legislação

| Arquivo | Cobertura | Gerado em | Processo declarado |
|---|---:|---:|---|
| `sumulas_keywords.json` | 676 súmulas STJ | 2026-07-19 | `tokens-significativos-v1` local, regenerado após a atualização das súmulas |
| `sumulas_stf_keywords.json` | 736 súmulas STF | 2026-07-19 | `tokens-significativos-v1` local, regenerado após a atualização das súmulas |
| `indices/lei_*_keywords.json` (um por diploma) | os dispositivos fora dos índices curados; a união cobre todos os dispositivos em relação 1:1, conferida por teste | a cada promoção | `tokens-texto-integral-v1` local, regenerado após cada promoção de legislação |
| `indices/lei_*_vigencia.json` (um por diploma) | anotações de alteração, revogação, veto e vigência encerrada por dispositivo; as contagens ficam em `test_gerar_indice_vigencia.py` | a cada promoção | `anotacoes-planalto-v1` local, regenerado após cada promoção de legislação |

São dados derivados para recuperação, não fontes jurídicas. Desde o `BASE-010`
(súmulas) e o `BASE-019` (legislação), o repositório contém gerador, manifesto,
parâmetros, checksums das fontes e testes de cobertura 1:1. O processo não usa
modelo de linguagem: `modelo` e `prompt` são explicitamente nulos, e os tokens
vêm dos textos publicados. No índice de legislação as stopwords são preservadas
de propósito, para que o ranking reproduza a busca em texto integral do motor.
A reprodução completa está documentada em
[`indices-derivados.json`](indices-derivados.json).

O índice de vigência (`BASE-043`) não é de recuperação: ele não entra no ranking
e existe para que a resposta diga **qual redação** está exibindo. Cada evento é
rastreável a uma anotação literal do Planalto, preservada no campo `literal`, e
vem preso ao trecho que atingiu — só 20% das anotações estão no caput, e tratar
alteração de inciso como alteração do artigo produziria afirmação que a fonte
não faz. Duas coisas ele deliberadamente **não** diz: nunca escreve "vigente",
porque ausência de anotação é silêncio da fonte e não certificado; e não guarda o
texto das redações anteriores (`BASE-044`).

### Léxico de equivalências

[`lexico_juridico.json`](../ferramentas/pesquisa/vade-mecum/data/lexico_juridico.json)
existe para um problema só: a busca é léxica e perde o registro que **descreve o
instituto sem nomeá-lo**. A Súmula Vinculante 13 define o nepotismo sem escrever
a palavra; o Tema 967 do STF julga a atividade da Uber sem citar a empresa uma
única vez em todo o acervo.

| Conceito | Termos | Casos que sustenta |
|---|---|---|
| `nepotismo` | cônjuge, companheiro, parente, terceiro grau, cargo em comissão, designações recíprocas | `sv-nepotismo`, `rg-nepotismo`, `sv-nepotismo-termo-unico` |
| `uber` | transporte, aplicativo, motorista | `rg-uber-transporte-por-aplicativo` |
| `whatsapp` | aplicativo, mensagens | `jt-whatsapp-aplicativo-de-mensagens` |

Três garantias, nesta ordem. A expansão é **posterior** — a busca direta roda
primeiro e nada muda de posição por causa dela. É **declarada** — a resposta diz
quais termos foram acrescentados e marca o que veio por equivalência. E é
**provada**: cada entrada aponta os casos de
[`avaliacao/consultas.json`](../ferramentas/pesquisa/vade-mecum/avaliacao/consultas.json)
que sustenta, e a prova é mecânica — remova a entrada e a avaliação de
recuperação cai. Um teste recusa entrada sem caso.

Duas relações são recusadas por não serem equivalência: **espécie para gênero**
(CDI para juros perde a especificidade que a consulta trazia) e **instituto para
instituto** (citação e intimação são atos processuais distintos, como prescrição
e decadência). O `BASE-045` registra a revisão que aplicou esses critérios e
levou o léxico de oito entradas a três.

## Jurisprudência em Teses do STJ

<!-- gerado:jt -->
| Campo | Valor observado |
|---|---:|
| Arquivo | `jt_stj.json` |
| Gerado em | 2026-08-21 |
| Edições distintas | 284 |
| Teses | 3.526 |
<!-- /gerado:jt -->

Edições retidas sem correspondência na coleta de 2026-07-19: 147, 153 e 165.

Os totais por ramo do Direito conferem com os metadados. O `BASE-006` removeu
`JT_179_T19`: a edição oficial possui apenas as teses 1 a 10, e o registro vazio era
um artefato de extração. Na atualização de 2026-07-19, a página oficial das edições
147, 153 e 165 devolveu resultado vazio; suas teses publicadas foram retidas e a
retenção está registrada em `edicoes_retidas_sem_correspondencia`. `JT_020_T13` foi
removida porque a edição 20 oficial passou a listar 12 teses, e enunciados foram
atualizados conforme as revisões do STJ (ex.: a tese 4 da edição 45 substituiu a
referência à Súmula 512, cancelada, pelo Tema 600). Desde `BASE-008`, a descrição do
servidor MCP deriva automaticamente dos dados carregados.

## Temas repetitivos do STJ

<!-- gerado:temas-stj -->
| Campo | Valor observado |
|---|---:|
| Arquivo | `flash_temas_stj.json` |
| Gerado em | 2026-12-30 |
| Temas | 1.513 |
| Temas com tese firmada | 1.180 |

Situações observadas: Trânsito em Julgado (1.035), Cancelado (201), Afetado (75), Acórdão Publicado (56), Acórdão Publicado - RE Pendente (45), Relevância reconhecida (30), Em Julgamento (26), Revisado (15), Sobrestado (12), Relevância reconhecida com reafirmação de jurisprudência (8), Mérito Julgado (6), Sem Processo Vinculado (3), Não cabimento do recurso especial, com fixação de tese negativa (1).
<!-- /gerado:temas-stj -->

A ausência de tese firmada em parte dos registros aparece associada principalmente a
temas afetados, cancelados ou ainda em julgamento; ela não foi classificada
automaticamente como erro.

Desde a conclusão do `BASE-007`, `_meta.source` registra o pacote e os recursos
oficiais do Portal de Dados Abertos do STJ e a chave de relacionamento. O snapshot de
2026-07-19 foi produzido pelo pipeline reproduzível a partir dos CSVs oficiais
(`provenanceStatus: reproducible_pipeline`), superando a limitação histórica do
snapshot legado de janeiro, cujos brutos não haviam sido versionados. Os índices
`keywords` e `terms` consumidos pelo motor são enriquecimentos legados preservados
na transformação, e a busca de temas não tem fallback textual: os temas acrescentados
depois dos índices — do 1406 em diante — só são encontrados pela
busca por número. O `BASE-020` rastreia a correção, no padrão que o `BASE-019` estabeleceu
para a legislação.

## Temas de repercussão geral do STF

<!-- gerado:temas-rg -->
| Campo | Valor observado |
|---|---:|
| Arquivo | `temas_rg_stf.json` |
| Gerado em | 2026-12-31 |
| Temas | 1.511 |
| Temas com tese firmada | 1.319 |

Situações observadas: Trânsito em Julgado (1.291), Acórdão de Repercussão Geral publicado (143), Acórdão de mérito publicado (35), Cancelado (22), Mérito julgado (12), Analisada Preliminar de Repercussão Geral (6), Em julgamento (2).
<!-- /gerado:temas-rg -->

O `BASE-021` incorporou os temas de repercussão geral do STF — o par vinculante
dos temas repetitivos do STJ que a base já tinha. O snapshot vem do pipeline
reproduzível a partir da exportação oficial única
(`portal.stf.jus.br/jurisprudenciaRepercussao/exportarDados.asp`), servida como
tabela HTML com o rótulo `application/vnd.ms-excel`; o adaptador corrige, por
célula, o mojibake UTF-8 da fonte ("NÃ£o hÃ¡" → "Não há") sem tocar no texto já
correto. Cada tema guarda a página oficial (`verTeseTema.asp?numTema=N`) e, quando
a fonte oferece, os links de detalhamento do processo, manifestação e acórdão. As
situações observadas estão na tabela acima. Ao
contrário da busca de temas do STJ (lacuna `BASE-020`), a busca de RG usa um índice
textual construído em memória a partir do texto publicado, cobrindo todos os
temas — nenhum tema fica invisível à busca por palavra-chave. A coluna "Assuntos"
da exportação duplica "Descrição" e não traz taxonomia de assuntos; o flag de
suspensão nacional (art. 1.035, §5º, CPC) não existe nas rotas estáticas do STF, só
na base Qlik, e está registrado como limitação no [BACKLOG.md](BACKLOG.md).

## Informativo STF

<!-- gerado:informativo -->
| Campo | Valor observado |
|---|---:|
| Arquivo | `informativo_stf.json` |
| Gerado em | 2026-12-31 |
| Julgados | 11.674 |
| Edições distintas | 1.230 (numeradas de 1 a 1.241) |
| Julgados com tese registrada | 870 |
<!-- /gerado:informativo -->

O `BASE-025` incorporou o Informativo STF — uma **compilação institucional**, como a
Jurisprudência em Teses, sem vinculação própria. O snapshot vem do pipeline
reproduzível a partir da planilha estruturada oficial (`Dados_InformativosSTF.xlsx`,
9,3 MB), lida por streaming com a biblioteca padrão (XLSX é zip+XML; a planilha usa
strings inline, sem tabela de strings compartilhadas); as datas de julgamento são
convertidas do serial do Excel. Cada julgado guarda o link oficial da edição
(`informativo{N}.htm`, verificado para edições antigas e recentes). A busca usa um
índice textual em memória sobre título, tese, resumo, matéria, ramo e legislação,
cobrindo todos os julgados; a coluna "Matéria" (100% preenchida) sustenta a
recuperação mesmo nos julgados sem resumo ou tese.

**Escopo curado:** foram mantidos os campos curados por julgado (processo, data,
relator, órgão, situação, título, tese, resumo, matéria, ramo, repercussão geral,
Tema RG e legislação). As duas colunas de notícia integral foram omitidas para manter
a base local enxuta — o texto completo de cada julgado fica a um clique no link
oficial da edição. A licença de reprodução declarada pelo STF ("Permite-se a
reprodução desta publicação, no todo ou em parte, sem alteração do conteúdo, desde
que citada a fonte.") está registrada na proveniência do snapshot.

## Espelhos de acórdãos do STJ

<!-- gerado:espelhos -->
| Campo | Valor observado |
|---|---:|
| Arquivo | `espelhos_stj.json` |
| Gerado em | 2026-12-14 |
| Acórdãos | 15.797 |
| Acórdãos com tese registrada | 715 |

Por órgão: CORTE ESPECIAL (5.298), PRIMEIRA SEÇÃO (4.830), SEGUNDA SEÇÃO (3.348), TERCEIRA SEÇÃO (2.321).
<!-- /gerado:espelhos -->

Órgãos cobertos: Corte Especial e 1ª, 2ª e 3ª Seções.

O `BASE-026` incorporou os espelhos de acórdãos do STJ — fichas de acórdãos
selecionados pela Secretaria de Jurisprudência por trazerem "novidades quanto a
teses jurídicas". O snapshot vem do pipeline reproduzível a partir do Portal de
Dados Abertos do STJ (CKAN): merge incremental dos JSONs mensais (AAAAMMDD.json)
de cada órgão, por `id` do documento. A detecção de mudança usa o
`metadata_modified` do CKAN, como nos temas repetitivos.

**Escopo — órgãos uniformizadores.** Foram capturados apenas os órgãos que
uniformizam a jurisprudência do STJ (Corte Especial e as três Seções); as seis
Turmas ficaram de fora por volume (os dez órgãos somam ~132 mil acórdãos e ~120
MB sem ementa, contra ~11 mil e ~33 MB dos uniformizadores, medidos na incorporação). Cada acórdão guarda
a **ementa** (o conteúdo que sustenta a busca — 100% preenchida), a tese e o tema
quando existirem, as referências legislativas e a jurisprudência citada, além de
classe, relator, órgão, data e os links oficiais de consulta processual e de
jurisprudência. O inteiro teor e o histórico pré-2022 (recursos ZIP) ficam no
link oficial. A busca usa um índice textual em memória sobre esses campos,
cobrindo todos os acórdãos. Um mês sem lançamentos que a fonte publicou como
JSON malformado (`segunda-secao/20240229.json`) foi ignorado e registrado na
proveniência, sem truncar cobertura em silêncio.

## Rastreabilidade entregue pelo motor

Os dados guardam links oficiais e, desde a conclusão do `BASE-001`, o motor os
preserva na saída formatada:

| Resultado | URL existe no JSON | URL aparece na resposta formatada |
|---|---|---|
| Legislação | sim | sim |
| Súmula STJ/STF/vinculante | sim | sim |
| Jurisprudência em Teses | sim | sim |
| Tema repetitivo | sim | sim; inclui todos os links disponíveis no registro |
| Tema de repercussão geral | sim | sim; inclui todos os links disponíveis no registro |
| Informativo STF | sim | sim; inclui o link oficial da edição |
| Espelho de acórdão | sim | sim; inclui os links de consulta processual e jurisprudência |

Oito testes de regressão cobrem os três ramos de súmulas, Jurisprudência em Teses,
temas repetitivos, temas de repercussão geral, o Informativo STF e os espelhos de
acórdãos. O auditor também verifica estaticamente que os formatadores continuam
usando os campos de URL.

## Atualização e reprodutibilidade

Desde `BASE-004`, o repositório contém um pipeline para coletar fontes oficiais,
transformar as quatro famílias primárias, validar candidatos, comparar snapshots e
promover somente o conjunto revisado. O manifesto está em
[`fontes.json`](fontes.json) e o procedimento completo em
[`ATUALIZACAO.md`](ATUALIZACAO.md).

O fluxo registra na execução ou exige registrar na revisão de promoção, por conjunto:

- URL ou endpoint de origem;
- instante da coleta e data de referência do conteúdo;
- artefato bruto ou checksum quando for permitido preservá-lo;
- transformação aplicada;
- versão do esquema;
- diferenças em relação à versão anterior;
- validações executadas;
- responsável pela revisão.

Os índices de palavras-chave são regeneráveis por processo local determinístico e
continuam classificados como enriquecimentos de busca, não como fontes jurídicas.

## Taxonomia documental e efeito jurídico

Desde a conclusão do `BASE-009`, a saída do motor separa natureza documental,
proveniência e efeito jurídico. O vocabulário e as regras estão documentados em
[`TAXONOMIA.md`](TAXONOMIA.md).

- legislação é apresentada como texto normativo oriundo de compilação oficial;
- súmulas são enunciados sumulares, com efeito vinculante reservado às vinculantes
  aprovadas e vigentes;
- Jurisprudência em Teses e o Informativo STF são compilações institucionais sem
  vinculação por si só;
- temas repetitivos do STJ e temas de repercussão geral do STF são registros de
  precedentes qualificados, e o efeito varia conforme situação e presença de tese;
- espelhos de acórdãos são fichas de acórdãos selecionados pelo STJ; um acórdão
  isolado não é vinculante por si só;
- palavras-chave e termos são índices derivados, sem força jurídica.

## Resultado da auditoria

### Pontos fortes confirmados

- acervo local expressivo e estruturado;
- contagens coerentes na maior parte dos conjuntos;
- URLs oficiais presentes em todos os registros das quatro famílias;
- estados de súmulas preservados;
- índices de busca já disponíveis;
- links oficiais preservados nas respostas formatadas;
- motor funcional para consultas locais sem enviar a base a serviço externo.

### Limitações conhecidas

- a confirmação externa desta rodada foi pontual; não houve revisão integral de
  vigência e conteúdo de todos os conjuntos;
- o pipeline prepara candidatos reproduzíveis, mas a confirmação de vigência e a
  aprovação das diferenças continuam sendo revisão humana obrigatória;
- os brutos que deram origem ao snapshot legado de temas não foram preservados, embora
  a referência pública e o processo futuro já estejam documentados;
- os rótulos reduzem inferências indevidas, mas não substituem o exame do inteiro teor,
  da vigência, da situação atual e da aplicabilidade ao caso;
- a avaliação de recuperação cobre 103 consultas controladas e nove famílias; ela é um
  gate de regressão, não uma estimativa exaustiva para qualquer consulta jurídica.

As métricas e limitações estão em
[`AVALIACAO-RECUPERACAO.md`](AVALIACAO-RECUPERACAO.md), e as correções restantes estão
organizadas no [BACKLOG.md](BACKLOG.md).
