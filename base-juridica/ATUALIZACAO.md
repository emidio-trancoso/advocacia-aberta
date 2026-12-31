# Protocolo de atualização da base jurídica

A base se atualiza sozinha: de hora em hora uma rotina confere as fontes oficiais, recoleta o
que mudou e grava na `main`, sem aprovação por mudança. Este documento explica a rotina e as
etapas que ela executa, que também rodam à mão.

O texto vem da fonte oficial como ela o publica. Erro da própria fonte entra e sai junto com
ela, e a conferência na data de uso continua sendo de quem usa.

## A rotina automática

[`atualizar_sozinho.py`](../ferramentas/manutencao/atualizar_sozinho.py) faz o ciclo inteiro:
confere, recoleta os conjuntos com sinal novo, valida, promove (inclusive remoção e mudança em
massa), regenera índices e manifesto, escreve as novidades e grava na `main`. Conjunto que falha
não segura os outros e volta na rodada seguinte.

| Onde roda | O quê | Quando |
|---|---|---|
| [`atualizar-base.yml`](../.github/workflows/atualizar-base.yml) | legislação, temas repetitivos e espelhos de acórdãos | de hora em hora; domingo, recoleta completa |
| máquina em rede aceita | súmulas e Jurisprudência em Teses do STJ | de hora em hora |

### Leis publicadas que ainda não valem

O texto compilado do Planalto só mostra a mudança depois de consolidada. Entre a publicação e a
entrada em vigor, quem responde é [`leis_publicadas.json`](../ferramentas/pesquisa/vade-mecum/data/leis_publicadas.json),
escrito a cada rodada por [`leis_publicadas.py`](../ferramentas/manutencao/leis_publicadas.py): a lista
de normas vem do Senado, o texto vem do Planalto, sem IA. Cada linha é um artigo da base atingido por
uma lei, com o texto novo e a cláusula de vigência ao pé da letra. A consulta compara a data com o
dia em que foi feita e diz até quando o artigo vale como está e o que entra depois.

A data sai da contagem do art. 8º, § 1º, da LC 95/1998. Em mês e ano, a lei vale no dia seguinte ao
de mesmo número, como o STJ fixou para o CPC (publicado em 17/03/2015, em vigor em 18/03/2016). Lei
sem cláusula de vigência segue o art. 1º da LINDB, 45 dias. Quando a cláusula dá mais de uma data para o
mesmo artigo, `vale_desde` fica vazio e a resposta mostra a cláusula. A linha sai do arquivo quando a
lei já vale e o texto compilado a traz, ou 60 dias depois de ela começar a valer.

### Quem marca o passo

O agendador do GitHub atrasa horas neste repositório. Quem marca o passo é o
[`relogio.yml`](../.github/workflows/relogio.yml): cada rodada chama a atualização e deixa marcada a
próxima, 59 minutos depois. Para parar a rotina, desative esse workflow; para religar, ative e rode uma vez.

```bash
python3 ferramentas/manutencao/atualizar_sozinho.py                        # tudo, sem gravar na main
python3 ferramentas/manutencao/atualizar_sozinho.py --conjunto sumulas_stj --publicar
python3 ferramentas/manutencao/atualizar_sozinho.py --recoletar            # mesmo sem sinal
```

A validação completa (auditoria, integridade, testes e avaliação da busca) roda logo depois de
cada gravação e abre uma issue se algo quebrar. Fonte que não responde aparece numa issue única,
fechada quando ela volta. **Para desfazer uma atualização:** `git revert <commit>`.

### A hora da última conferência (`conferencia.json`)

Cada rodada grava a hora em que conferiu cada conjunto, com ou sem mudança, no ramo `estado`, que
tem um commit só e não entra no histórico da `main`:
<https://raw.githubusercontent.com/emidio-trancoso/advocacia-aberta/estado/conferencia.json>.
Conjunto que não respondeu mantém a hora anterior e aparece em `sem_resposta`.

### O que mudou (`novidades.json`)

[`novidades.json`](novidades.json) guarda, por atualização, o antes e o depois de cada artigo,
súmula ou tema, comparados sem IA. O campo `natureza` diz de onde veio a mudança: `norma`, quando
a página passou a citar uma lei nova; `tribunal`, quando é ato do STJ ou do STF; `pagina`, quando
o texto mudou sem que a página cite lei nova (correção da fonte ou da nossa leitura).
`promovido_em` é a data em que a mudança entrou nesta base, não a data da lei.

### O resumo de cada lei (`resumos.json`)

[`resumos.json`](resumos.json) traz, por lei nova, um título, um resumo curto, a comparação de como
era e como ficou, e o endereço de notícias sobre ela. **É escrito por IA** a partir do antes e do
depois; cada registro diz o modelo e a data. O texto da lei continua vindo da fonte oficial, sem IA.
Quem escreve é [`resumir_novidades.py`](../ferramentas/manutencao/resumir_novidades.py), numa máquina
com o Claude Code conectado. Para reescrever um: `--refazer "Lei nº 15.587, de 2026"`.

### A área de cada novidade (`areas.json`)

[`areas.json`](areas.json) diz a que áreas do Direito pertence cada lei com resumo, tema do STJ e
julgado do STF desde janeiro de 2026. A lista é fechada, com 14 áreas, e serve ao conector
(`buscar_novidades`) e à página de novidades do site. Cada área traz a origem: `oficial` é o ramo que o
Informativo do STF publica; `resumo`, `regra` e `leitura` são classificação deste projeto. Registro sem
sinal claro fica sem área e aparece em `sem_area`.

Quem grava é [`classificar_areas.py`](../ferramentas/manutencao/classificar_areas.py), sem IA e sem rede,
sempre que a rotina promove mudança ou publica resumo. Área escrita fora da lista é convertida; a que não
tem conversão é mostrada no registro da rodada e não segura o resumo. Para corrigir um registro, ponha o id
e as áreas em `lidas` e rode com `--escrever`: a correção vale mais que a regra e não apaga o ramo oficial.

O assunto que o STJ publica é o do processo, e não o da questão: o Tema 1357 trata de remição da pena e
está em "Pensão por Morte". Por isso a regra lê primeiro a questão e a tese.

## As etapas, uma a uma

`coletar`, `transformar`, `validar`, `comparar` e `executar` escrevem somente em
`.atualizacao-base-juridica/<execucao>/`, ignorado pelo Git. Quem altera os JSONs publicados é
`promover`, que valida de novo e guarda os arquivos anteriores em `backup/`. Rodado à mão, ele
pede `--confirmar PROMOVER`, e também `--aceitar-remocoes` quando há remoção e
`--aceitar-mudanca-volumosa` quando a mudança passa de 25% da coleção e de 20 registros. A rotina
automática já passa as três opções.

## Dependências

- Python 3.11 ou posterior;
- `curl` com suporte a HTTPS;
- acesso à internet para a etapa de coleta.

O pipeline usa somente a biblioteca padrão do Python. Não envia dados de casos nem
consulta serviços de IA.

## Fontes e transformações

O manifesto versionado está em [fontes.json](fontes.json), validado pelo contrato
[fontes.schema.json](fontes.schema.json).

| Conjunto | Origem oficial | Coleta | Transformação |
|---|---|---|---|
| Legislação | páginas compiladas do Planalto | um HTML por diploma | separa dispositivos, normaliza números como `1.072`, preserva hierarquia, retém registros antigos não reencontrados para revisão e deixa de fora a redação anterior que a fonte exibe **riscada** quando o caput está em vigor — inclusive quando o `<strike>` abre dentro do próprio `<p>`, padrão das páginas não compiladas (`BASE-050`); artigo inteiro riscado (revogado, sem substituto) segue retido com os seus parágrafos |
| Súmulas STJ | catálogo de Súmulas Anotadas do STJ | catálogo completo em HTML | extrai número, enunciado, estado, ramo, tema, órgão, data e URL oficial |
| Súmulas STF | aplicação das Súmulas no STF | catálogo e uma página de detalhe por verbete | junta estado do catálogo, enunciado/data do detalhe e classificação já curada quando existente |
| Súmulas vinculantes | aplicação das Súmulas Vinculantes no STF | catálogo e uma página de detalhe por verbete | mesma transformação do STF, com metadados de vinculância separados |
| Jurisprudência em Teses | páginas de cada edição no STJ | índice e edições de `1` até a mais recente observada | extrai edição, título, data, enunciados, julgados e links para o PDF oficial |
| Temas repetitivos | Portal de Dados Abertos do STJ | metadados CKAN, `Temas.csv` e `Processos.csv` | relaciona os CSVs por `sequencialPrecedente` e produz questões, teses, processo representativo e links |
| Temas de repercussão geral | exportação do Portal da Repercussão Geral do STF | uma tabela HTML única (rótulo `application/vnd.ms-excel`) | corrige mojibake por célula, extrai os 15 campos, monta a página oficial por tema e os links de detalhamento, manifestação e acórdão; tema que a fonte traz **sem título** (recém-reconhecido, "Em julgamento") fica fora da coleção e é declarado em `_meta.excluidosPorLacunaDaFonte`, com o link oficial — a lacuna é da fonte, não do candidato (`BASE-048`) |
| Informativo STF | planilha estruturada `Dados_InformativosSTF.xlsx` | um XLSX único (zip+XML, strings inline) lido por streaming | converte datas do serial do Excel, extrai os campos curados por julgado e monta o link oficial da edição; omite as colunas de notícia integral |
| Espelhos de acórdãos | Portal de Dados Abertos do STJ (CKAN), órgãos uniformizadores | JSONs mensais por órgão (metadados CKAN + `AAAAMMDD.json`) | merge incremental por `id`, campos curados por acórdão (ementa, tese, tema, referências) + links; ignora e registra meses malformados |

Os índices `sumulas_keywords.json` e `sumulas_stf_keywords.json` (súmulas,
`BASE-010`) e os 270 arquivos `indices/lei_*_keywords.json` (legislação,
`BASE-019`) são enriquecimentos derivados, não fontes jurídicas. Eles são
produzidos localmente a partir dos textos publicados, sem modelo ou prompt
externo. No índice de legislação, cada diploma tem um arquivo com os tokens dos
dispositivos que o índice curado preservado (`indexes.keywords`) não cobre; a
união dos dois cobre todos os dispositivos em relação 1:1, e as stopwords são
preservadas para que o ranking reproduza a busca em texto integral do motor.
Algoritmos, parâmetros, fontes, relação 1:1 e data estão em
[`indices-derivados.json`](indices-derivados.json).

Para conferir que os arquivos publicados correspondem exatamente ao processo
versionado:

```bash
python3 ferramentas/manutencao/gerar_indices_derivados.py --verificar
```

Depois de revisar uma atualização das súmulas **ou promover qualquer mudança de
legislação**, regenere os índices com:

```bash
python3 ferramentas/manutencao/gerar_indices_derivados.py --escrever
```

Cada saída registra o SHA-256 da fonte, o total de registros, a versão do gerador e os
parâmetros. Alterar o algoritmo exige nova versão no manifesto e revisão das diferenças
antes da promoção. O auditor estrutural acusa como P0 um índice de legislação
ausente ou dessincronizado do diploma (comparação de SHA-256), então o CI
bloqueia promoções que esqueçam a regeneração — artigos novos nunca mais ficam
invisíveis à busca.

## Expansão da legislação

Diplomas novos entram pela expansão dirigida pelo manifesto
[`expansao/normas.json`](expansao/normas.json), em fatias por grupo:

```bash
python3 ferramentas/manutencao/gerar_expansao_legislacao.py --listar
python3 ferramentas/manutencao/gerar_expansao_legislacao.py --materializar <grupo>
python3 ferramentas/manutencao/atualizar_base_juridica.py executar \
  --execucao <data>-<grupo> --conjunto legislacao_<grupo>
python3 ferramentas/manutencao/revisar_expansao.py \
  --execucao <data>-<grupo> --conjunto legislacao_<grupo>
python3 ferramentas/manutencao/atualizar_base_juridica.py promover \
  --execucao <data>-<grupo> --conjunto legislacao_<grupo> --confirmar PROMOVER
```

Materializar cria o conjunto em `fontes.json`, stubs vazios em `data/` e as
entradas geradas do registro do motor; como o diploma novo parte de coleção
vazia, o diff da execução mostra somente adições e o gate volumétrico exige
`--aceitar-mudanca-volumosa` depois da revisão. O relatório de revisão confere
contagens, sequência de numeração, cabeçalho oficial contra o manifesto e os
dispositivos excluídos por pertencerem a outra norma.
`gerar_expansao_legislacao.py --verificar` confere a sincronia
(manifesto ↔ `fontes.json` ↔ registro do motor ↔ `data/`) e roda nos testes.
Depois da promoção de cada fatia, regenere os índices derivados
(`gerar_indices_derivados.py --escrever`), atualize os fixtures de cobertura,
acrescente consultas julgadas à avaliação e registre a fatia no catálogo.

## Monitoramento de mudanças

O subcomando `monitorar` responde, sem preparar candidatos nem tocar nos dados
publicados, à pergunta "alguma fonte mudou desde o snapshot promovido?":

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py monitorar
python3 ferramentas/manutencao/atualizar_base_juridica.py monitorar --conjunto legislacao --json
```

Sinal utilizado por família:

| Família | Sinal | Custo |
|---|---|---|
| Legislação | GET condicional (`If-Modified-Since` com o `gerado_em` do snapshot); quando o Planalto honra o cabeçalho responde 304, e quando o ignora (responde 200) o monitor compara o `Last-Modified` devolvido com o `gerado_em` e só sinaliza se a fonte for mais nova | ~zero a 1 página por diploma |
| Súmulas STJ | contagem de súmulas no catálogo oficial vs snapshot | download de 1 página |
| Súmulas STF e vinculantes | contagem por estado (ativas, canceladas etc.) no catálogo vs snapshot | download de 1 página |
| Jurisprudência em Teses | edição mais recente do índice vs snapshot | download de 1 página |
| Temas repetitivos | `last_modified` dos recursos na API CKAN do STJ vs `generatedAt` do snapshot | 1 JSON pequeno |
| Temas de repercussão geral | contagem total e por situação na exportação oficial do STF vs snapshot (os temas omitidos por título vazio contam no snapshot); sinaliza também quando um tema omitido ganha título na fonte | download de 1 arquivo |
| Informativo STF | GET condicional (`If-Modified-Since` com o `Last-Modified` do snapshot); o STF responde 304 quando a planilha não mudou | ~zero quando não há mudança |
| Espelhos de acórdãos | `metadata_modified` do pacote CKAN de cada órgão vs snapshot | metadados de 4 pacotes |

Limitações declaradas do sinal:

- ele indica que **vale preparar um candidato**; a confirmação material vem do
  relatório de diferenças da execução completa;
- `Last-Modified` do Planalto pode mudar por republicação sem alteração
  normativa (observado em republicação em massa de 23/04/2026); como muitas
  páginas do Planalto ignoram o `If-Modified-Since` e respondem 200, o monitor
  não trata todo 200 como mudança — só sinaliza quando o `Last-Modified`
  devolvido é posterior ao snapshot;
- mudanças de estado de súmulas STJ sem alteração de contagem, revisões de
  edições antigas da Jurisprudência em Teses e alterações de enunciado no STF
  não são captadas pelos sinais baratos;
- reenvio de conteúdo idêntico no CKAN do STJ conta como mudança (os hashes dos
  recursos não são publicados pelo portal);
- alteração de tese de tema de repercussão geral sem mudança de contagem ou de
  situação não é captada pelo sinal do STF; o Informativo STF pausa no recesso
  (jan/jul), então uma semana sem nova edição não é erro do monitor;
- falha de uma fonte não interrompe o monitor: aparece como `erro` no relatório.

A rotina automática usa este sinal para escolher o que recoletar.

### Registro de conferência (`verificacoes.json`)

`snapshots.json` responde "quando isto mudou por último?". Falta a outra
pergunta: **"quando isto foi conferido por último?"**. Sem ela, uma família
conferida hoje e estável desde junho parece abandonada desde junho — o dado
está certo, a leitura engana. O registro versionado
[`verificacoes.json`](verificacoes.json) responde isso, por conjunto:

```bash
# sinal barato (o que a rotina faz de hora em hora)
python3 ferramentas/manutencao/atualizar_base_juridica.py monitorar --registrar

# conferência forte, a partir do relatório de diferenças de uma recoleta
python3 ferramentas/manutencao/atualizar_base_juridica.py comparar \
  --execucao <execucao> --conjunto todos --registrar
```

Três decisões que o registro precisa respeitar:

- **`metodo` separa as duas forças.** `sinal` é o monitor barato e **não vê
  alteração de enunciado**; `recoleta` compara o conteúdo inteiro contra a fonte.
  `recoletado_em` guarda a última conferência forte e nunca é sobrescrito por um
  sinal — um sinal de hoje não apaga o fato de que a recoleta foi ontem.
- **Merge por conjunto, nunca substituição.** O monitor da nuvem pula as seis
  famílias que exigem rede aceita; elas são conferidas de outro ponto. Reescrever
  o arquivo inteiro faria a última execução apagar a conferência da outra.
- **Erro não é conferência.** Se a fonte não respondeu (403, timeout), a data
  anterior permanece e o erro é registrado à parte, em `ultimo_erro_em`. Afirmar
  frescor sobre o que ninguém verificou seria o mesmo vício que o projeto combate.

Por que a distinção não é teórica: em **29/07/2026** o sinal barato deu
"sem mudança" em todas as 288 fontes, e a recoleta completa encontrou **duas teses
da Jurisprudência em Teses com o enunciado substituído** — uma delas com o sentido
invertido (`JT_087_T09`, revista sob o rito do art. 1.036 do CPC, Tema 1353) — mais
51 súmulas do STF sem os precedentes. Quando a pergunta é "está atualizado de
fato?", a resposta vem da recoleta, não do sinal.

### Fontes que exigem rede aceita (STF e SCON do STJ)

Os portais do STF e o SCON do STJ recusam requisição vinda de **IP de datacenter**:
a rotina na nuvem recebe `403` em seis famílias — `sumulas_stj`,
`jurisprudencia_teses_stj`, `sumulas_stf`, `sumulas_vinculantes`, `temas_rg_stf` e
`informativo_stf`. Não é bloqueio a "robô": o mesmo `curl`, com o mesmo
User-Agent, responde `200` de uma rede aceita e devolve o conteúdo íntegro.
Navegador headless não resolve nem é necessário — o que muda é a origem da
requisição, não o cliente.

No caso do STF havia **dois** obstáculos empilhados: a cadeia TLS incompleta
(resolvida pelo intermediário versionado em `ferramentas/manutencao/certs/`) e,
por baixo dela, o mesmo `403` por origem. Corrigir o certificado era necessário e
revelou o segundo.

**Desde dezembro de 2026 o STF recusa também o coletor em rede aceita**
(`BASE-057`): a conferência de 30/11/2026 passou, a de 07/12/2026 respondeu `403`
nas quatro famílias do tribunal, e em 14/12/2026 o mesmo endereço abria no
navegador, na mesma rede. O que foi feito naquela conferência, e o que vale
enquanto não houver canal próprio:

- a exportação de repercussão geral e a planilha do Informativo são **arquivos
  únicos que o STF oferece para download**: o mantenedor os baixa pelo navegador,
  coloca em `bruto/<conjunto>/` de uma execução própria com o nome de
  `arquivo_bruto` do `fontes.json`, registra o download no `execucao.json` (URL
  oficial, bytes, SHA-256 e o campo `coleta_manual` dizendo como veio) e segue com
  `transformar`, `validar`, `comparar` e `promover`;
- as súmulas e as súmulas vinculantes exigem uma página por verbete (cerca de
  800): **não se recoletam por esse caminho**. Conferem-se os dois catálogos
  (total e estado de cada verbete) e a conferência forte fica declarada como
  pendente;
- disfarçar o coletor de navegador, ou raspar em massa pelo navegador, contorna o
  controle do tribunal e não é opção.

#### Depósito: outra máquina baixa, o pipeline decide

O caminho manual acima tem forma automática. Uma máquina fora da nuvem baixa o
arquivo da página oficial e o deixa numa pasta, com um `manifesto.json` ao lado:

```json
{"conjunto": "informativo_stf", "baixado_em": "2026-12-31T09:00:00Z",
 "url_oficial": "https://www.stf.jus.br/arquivo/cms/informativoSTF/anexo/Informativo_Dados/Dados_InformativosSTF.xlsx",
 "como": "navegador, rotina diária",
 "arquivos": [{"nome": "Dados_InformativosSTF.xlsx", "bytes": 9396586, "sha256": "..."}]}
```

```bash
python3 ferramentas/manutencao/atualizar_sozinho.py \
  --conjunto temas_rg_stf,informativo_stf --deposito <pasta> --publicar
```

Quem deposita não transforma nem promove. Antes de virar bruto, o depósito é
conferido: conjunto, endereço oficial igual ao do `fontes.json`, nome, tamanho,
SHA-256, começo do arquivo (página de erro salva como planilha é recusada) e
idade — com mais de 48 horas ele é recusado e não conta como conferência. A
rotina só processa o que foi baixado depois da última recoleta registrada, grava
em `verificacoes.json` e no ramo `estado` a hora do **download**, e não aceita
remoção por este caminho: um arquivo antigo depositado com data nova apagaria o
que entrou depois dele.

O SHA-256 prova que o arquivo não mudou no caminho, não que veio do tribunal. Essa
confiança é de quem baixou e fica declarada no recibo (`deposito.como`).

Quem deposita é o Muse, o agente do mantenedor. Ele não grava neste repositório: envia um `.tar.gz`
com o `manifesto.json`, a assinatura dele (`manifesto.json.sig`) e os arquivos para a caixa de
entrada, `https://mcp.advocaciaaberta.org/deposito/<conjunto>`. A caixa e a rotina
`atualizar-base.yml`, que busca os pacotes ali, fazem a mesma conferência com a chave pública de
[`chaves-de-deposito`](../implantacao/chaves-de-deposito). Sem depósito novo, o passo não faz nada.
O formato está em [`pacote_de_deposito.py`](../ferramentas/manutencao/pacote_de_deposito.py).

```bash
ssh-keygen -Y sign -f <chave> -n deposito-advocacia-aberta manifesto.json
tar -czf pacote.tar.gz manifesto.json manifesto.json.sig Dados_InformativosSTF.xlsx
curl --data-binary @pacote.tar.gz https://mcp.advocaciaaberta.org/deposito/informativo_stf
```

O resumo das leis novas chega pelo mesmo caminho, no conjunto `resumos`: um `resumos.json` com
`{"resumos": [...]}` e estes campos de [`resumos.json`](resumos.json): `norma`, `promovido_em` (o da lei
em `novidades.json`, que prova que o resumo é do estado atual), `publicada_em`, `vacatio_legis`,
`titulo`, `resumo`, `vigencia`, `atencao`, `areas`, `comparacao` (cada linha com `vale_desde`) e `noticias`. O resto sai da base.
O que falta escrever está em `faltam`, no próprio `resumos.json`, com `norma`, `promovido_em` e `url`. A lei que ainda não
vale entra nessa lista no dia em que é publicada, com a data da publicação em `promovido_em`.

Entram por depósito, como conteúdo, `temas_rg_stf`, `informativo_stf` e `sumulas_stj`, de arquivo
único, e `jurisprudencia_teses_stj`, com `indice.html` e uma página por edição que ele anuncia
(`edicao-1.html`, `edicao-2.html` e assim até a última); faltou uma edição, o pacote é recusado. As regras de quem baixa são as mesmas desta seção: navegador
comum, sem trocar identificação, sem resolver desafio e sem insistir em recusa.

As súmulas do STF (`sumulas_stf` e `sumulas_vinculantes`) aceitam depósito de uma
página só, o `catalogo.html` de cada uma (ou `catalogo.txt`, com o texto do índice copiado da página
aberta, quando o navegador não a salva), e ele vale como **sinal**, não como
recoleta. A rotina compara o catálogo com a base verbete a verbete — quem entrou,
quem saiu e quem trocou de estado —, registra `metodo: sinal` com a hora do
download e devolve no relato os números a conferir. Não promove nada e não mexe em
`recoletado_em`: o catálogo não traz enunciado, e a conferência forte dessas duas
famílias continua sendo a recoleta desta seção, declarada com a data em que foi
feita. Abrir as páginas de detalhe uma a uma pelo navegador continua fora.

Por isso a rotina da nuvem **pula** essas famílias. As duas do SCON do STJ são atualizadas
pelo mesmo script, de uma máquina em rede aceita, também de hora em hora:

```bash
python3 ferramentas/manutencao/atualizar_sozinho.py \
  --conjunto sumulas_stj,jurisprudencia_teses_stj --publicar
```

No macOS, um agente em `~/Library/LaunchAgents/` com `StartInterval` de 7200 segundos roda o
comando num clone só para isso; se a máquina estiver dormindo no horário, ele roda quando ela
acorda. Em Linux, o equivalente é um *timer* do systemd ou uma entrada de `cron`. As quatro do
STF seguem o caminho manual descrito acima até o tribunal voltar a responder.

## Execução recomendada

Use uma identificação legível, normalmente a data da coleta:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py executar \
  --execucao 2026-07-17 \
  --conjunto temas_repetitivos_stj
```

Para processar todas as famílias primárias:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py executar \
  --execucao 2026-07-17 \
  --conjunto todos
```

Também é possível interromper e conferir cada etapa:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py coletar \
  --execucao 2026-07-17 --conjunto sumulas_stj
python3 ferramentas/manutencao/atualizar_base_juridica.py transformar \
  --execucao 2026-07-17 --conjunto sumulas_stj
python3 ferramentas/manutencao/atualizar_base_juridica.py validar \
  --execucao 2026-07-17 --conjunto sumulas_stj
python3 ferramentas/manutencao/atualizar_base_juridica.py comparar \
  --execucao 2026-07-17 --conjunto sumulas_stj
```

Conjuntos separados por vírgula podem compartilhar a mesma execução. `listar` mostra
os identificadores aceitos.

## Conferência completa: "está atualizado de fato?"

O sinal de cada hora responde "alguma fonte mudou?". Ele **não**
responde "o que está publicado confere com a fonte oficial hoje?" — e as duas
perguntas não têm a mesma resposta. Em 29/07/2026 o sinal deu "sem mudança" nas
288 fontes e a recoleta encontrou duas teses com o enunciado substituído, uma
delas com o sentido invertido.

Quando fazer: antes de confiar na base para trabalho de peso, depois de um
período longo sem promoções, ou sempre que a pergunta for essa. A rotina faz isso
todo domingo para as famílias que a nuvem alcança.

Custo real medido em 29/07/2026: **1.569 downloads, 181 MB, cerca de 12 minutos**
de coleta e 281 MB na área de trabalho (que é descartável e não versionada).

### O roteiro, em ordem

```bash
# 1. Recoleta tudo e compara com o publicado. NÃO altera nada publicado.
#    Rode da sua máquina: seis famílias do STF e do SCON recusam IP de datacenter.
python3 ferramentas/manutencao/atualizar_base_juridica.py executar \
  --execucao $(date +%F)-completa --conjunto todos

# 2. Leia o resumo. Linhas "+0 -0 ~0" são fontes idênticas à oficial.
cat .atualizacao-base-juridica/$(date +%F)-completa/relatorios/diferencas.md
```

**Se todas as linhas forem `+0 -0 ~0`**, a base está atualizada de fato. Registre a
conferência e pare — não promova nada:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py comparar \
  --execucao $(date +%F)-completa --conjunto todos --registrar
```

Promover conjunto sem diferença de conteúdo só troca carimbo de data, cria versão
nova no manifesto e polui o histórico. Não faça.

**Se houver diferença**, promova **somente os conjuntos que mudaram** e complete a
sequência:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py promover \
  --execucao $(date +%F)-completa --conjunto <só os que mudaram> --confirmar PROMOVER

python3 ferramentas/manutencao/gerar_indices_derivados.py --escrever
python3 ferramentas/manutencao/gerar_snapshots.py --escrever
python3 ferramentas/manutencao/gerar_catalogo.py --escrever
python3 ferramentas/manutencao/auditar_base_juridica.py --strict
python3 -m unittest discover -s ferramentas/manutencao/tests -p 'test_*.py'
(cd ferramentas/pesquisa/vade-mecum && bun run typecheck && bun test)

# registra a conferência forte, agora sobre a base já corrigida
python3 ferramentas/manutencao/atualizar_base_juridica.py comparar \
  --execucao $(date +%F)-completa --conjunto todos --registrar
```

Depois é só commit e PR. O CI recusa promoção sem manifesto atualizado ou com
índice dessincronizado, então esqueceu um passo, ele avisa.

### O que acontece sozinho depois do merge

Nada mais precisa ser feito à mão:

| Quando | O quê |
|---|---|
| até 10 min | a VM puxa a `main` e reinicia o MCP com os dados novos |
| de hora em hora | o site reextrai o acervo e republica (só se os dados mudaram) |
| até 15 min depois | a VM serve o site novo |

### Como ler o que aparece no site

Os dois carimbos de cada acervo respondem coisas diferentes, e é proposital:
**"atualizado em"** é a última mudança promovida; **"conferido em"** é a última
verificação contra a fonte oficial. Um acervo parado há semanas e conferido hoje
está em dia — a fonte é que não mudou.

## Artefatos da execução

```text
.atualizacao-base-juridica/<execucao>/
├── bruto/                 # respostas oficiais e cabeçalhos HTTP
├── candidatos/            # JSONs normalizados ainda não publicados
├── relatorios/
│   ├── validacao.json     # erros estruturais e de rastreabilidade
│   ├── diferencas.json    # IDs adicionados, removidos e alterados
│   └── diferencas.md      # resumo legível da comparação
├── backup/                # criado somente pela promoção
├── execucao.json          # URL, horário, bytes, ETag, Last-Modified e SHA-256
└── promocao.json          # recibo dos arquivos efetivamente promovidos
```

## Roteiro para promover à mão

1. Confira a URL inicial e a URL efetiva registradas no recibo. O coletor aceita
   somente HTTPS nos domínios oficiais permitidos e rejeita redirecionamento externo.
2. Leia `validacao.json`; qualquer erro bloqueia a promoção.
3. Leia `diferencas.md` e examine no JSON os IDs adicionados, removidos e alterados.
4. Em legislação, revise `registros_retidos_sem_correspondencia`: o pipeline preserva
   esses dispositivos em vez de presumir que desapareceram da ordem jurídica.
5. Em súmulas e precedentes, confira especialmente cancelamentos, revisões e mudanças
   de situação.
6. Registre no commit a fonte consultada, a data e a justificativa jurídica.
7. Só então promova o conjunto aprovado:

```bash
python3 ferramentas/manutencao/atualizar_base_juridica.py promover \
  --execucao 2026-07-17 \
  --conjunto temas_repetitivos_stj \
  --confirmar PROMOVER
```

Se e somente se as remoções do relatório tiverem sido confirmadas na fonte, acrescente
`--aceitar-remocoes` ao comando.

Se o gate volumétrico for acionado, examine os IDs alterados e acrescente
`--aceitar-mudanca-volumosa` somente depois de confirmar que a mudança em massa é
intencional.

Depois da promoção — e **antes do commit correspondente** — regenere os
índices derivados (obrigatório para súmulas e legislação; a auditoria acusa
índice dessincronizado), atualize o manifesto de versões dos snapshots (o
resumo das mudanças é computado contra o estado ainda versionado no Git) e
execute a auditoria e os testes do motor:

```bash
python3 ferramentas/manutencao/gerar_indices_derivados.py --escrever
python3 ferramentas/manutencao/gerar_snapshots.py --escrever
python3 ferramentas/manutencao/gerar_catalogo.py --escrever
python3 ferramentas/manutencao/auditar_base_juridica.py --strict
python3 -m unittest discover -s ferramentas/manutencao/tests -p 'test_*.py'
cd ferramentas/pesquisa/vade-mecum
bun run typecheck
bun test
```

O manifesto [`snapshots.json`](snapshots.json) (contrato em
[`snapshots.schema.json`](snapshots.schema.json)) registra, por arquivo
publicado, a versão, o SHA-256, a data de geração, a contagem de registros e o
resumo das mudanças promovidas (quantos IDs foram adicionados, removidos e
alterados, com amostra). `gerar_snapshots.py --verificar` roda no CI e acusa
promoção sem o manifesto atualizado.

## Política de falha

- URL inicial ou redirecionada fora da allowlist, tipo de conteúdo incompatível,
  download vazio, erro HTTP, catálogo sem registros ou adaptador desconhecido encerra
  a execução;
- JSON inválido, contagem divergente, campo obrigatório vazio, caminho absoluto ou
  URL fora dos domínios oficiais falha na validação;
- a auditoria estrutural roda em modo estrito no CI e bloqueia regressões detectáveis;
- falha de validação bloqueia a promoção;
- à mão, remoção e mudança acima de 25% da coleção e de 20 registros pedem opção
  explícita; a rotina automática promove as duas;
- uma execução já promovida não pode sobrescrever seu backup;
- artefatos brutos não são versionados por padrão; seus checksums e cabeçalhos ficam
  no recibo local da execução.
