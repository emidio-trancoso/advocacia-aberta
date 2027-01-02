# BASE-061 — A lei dizia uma data e o STF fixou outra

**Data da verificação:** 2027-01-01
**Família:** `legislacao` e novidades
**Origem:** conferência do conector na virada do ano

## Sintoma

Em 01/01/2027 o conector dizia que as regras de IBS e CBS "passaram a valer". O STF
adiou o início para 01/03/2027, e o texto do Planalto não registra a decisão. Os
artigos de PIS e Cofins que a LC 214/2025 revogaria em 01/01/2027 também saíam sem
dizer que continuam valendo.

## O que foi conferido

| Documento | O que diz |
|---|---|
| [Decisão nas ADIs 8.053 e 8.071](https://portal.stf.jus.br/processos/downloadPeca.asp?id=15393317058&ext=.pdf), Min. Dias Toffoli, 21/12/2026 | Suspende de 01/01 a 28/02/2027 as normas que mudam os regimes de tributação a partir de 01/01/2027, inclusive as revogações do art. 22 da EC 132/2023 e do art. 542 da LC 214/2025. Fixa 01/03/2027 para a CBS, as novas alíquotas do IBS e o Imposto Seletivo. Eficácia imediata, vinculante e para todos, com referendo do Plenário por fazer |
| [Andamento da ADI 8.053](https://portal.stf.jus.br/processos/detalhe.asp?incidente=7761308) | Em 22/12/2026 o referendo foi destacado para o Plenário presencial, sem prejuízo da vigência da decisão |
| [Ato Conjunto RFB/CGIBS nº 30](https://cgibs.gov.br/upload/arquivos/202612/31111003-ato-conjunto-rfb-cgibs-30-30-12-261231-110537.pdf), de 30/12/2026 | Confirma 01/03/2027 para IBS e CBS |
| [LC 214/2025, art. 542](https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm) e [EC 132/2023, art. 22](https://www.planalto.gov.br/ccivil_03/constituicao/emendas/emc/emc132.htm) | A lista de artigos cuja revogação ficou suspensa |

## Correção

- [`decisoes_vigencia.json`](../decisoes_vigencia.json) guarda a decisão, as fontes e o alcance por artigo;
- a data é corrigida na leitura: a mudança adiada sai com 01/03/2027 nas novidades, na
  comparação da lei e no artigo, com o link da decisão;
- o artigo com revogação suspensa diz que segue valendo até 28/02/2027;
- as mudanças da LC 214/2025 na LC 123 e na Lei 7.998 ficam com a data da lei e com a
  frase geral da decisão, que não cita esses artigos.

Na mesma conferência, a LC 227/2026 estava sem a data de publicação: a rotina a
apagou ao refazer o resumo. A data (14/01/2026, do rodapé da página do Planalto) voltou, e
refazer o resumo não a apaga mais.

## Quando mexer de novo

Se o Plenário mudar a decisão, ou se outra lei ou decisão alterar o prazo, atualize
`decisoes_vigencia.json`. O motor relê o arquivo sem reiniciar.

## Testes

`src/search/adiamentos.test.ts` e `test_resumir_novidades.py`.
