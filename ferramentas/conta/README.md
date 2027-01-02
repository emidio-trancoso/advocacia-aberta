# Conta

Servidor de login do conector da Advocacia Aberta. Guarda as contas e emite os tokens
(OAuth 2.1, com a biblioteca Better Auth); o conector só confere os tokens.

A pessoa entra com a conta Google ou com um código de seis dígitos enviado por e-mail.
Não há senha. Depois de entrar, ao conectar um programa, ela vê dois aceites opcionais e
desmarcados: receber o boletim e ser procurada pela Apolus.

## Rodar na sua máquina

```bash
bun install
CONTA_URL=http://localhost:3010 \
CONTA_SEGREDO=$(openssl rand -hex 24) \
CONTA_RECURSOS=http://localhost:8090/mcp \
CONTA_CODIGO_NO_REGISTRO=1 \
bun run src/servidor.ts
```

Com `CONTA_CODIGO_NO_REGISTRO=1` o código de entrada sai no registro, em vez de ir por
e-mail. Não use isso fora da sua máquina.

Para o conector aceitar este login, suba-o com `AUTH_EMISSOR=http://localhost:3010/api/auth`
e `AUTH_RECURSO=http://localhost:8090/mcp` (ver `ferramentas/pesquisa/vade-mecum/src/autorizacao.ts`).

`ensaio/ponta-a-ponta.ts` percorre o caminho inteiro contra os dois serviços locais:
registro do programa, autorização com PKCE, entrada com código, aceites, token, renovação
e chamada ao conector. Uso: `bun run ensaio/ponta-a-ponta.ts <arquivo de registro do serviço de conta>`.

## Variáveis

Estão descritas em `src/config.ts`. Na máquina de produção, os segredos ficam em
`/etc/advocacia/conta.env`, fora do repositório (ver `implantacao/conta.service`).

## O que fica guardado

- a conta: e-mail, nome (quando o Google informa) e a confirmação do e-mail;
- os dois aceites, com data e a versão do texto lido, e cada mudança deles;
- o que o login precisa para funcionar: sessões, programas registrados e tokens (estes,
  só a impressão).

Na subida e depois uma vez por dia o serviço limpa o que ninguém mais usa: sessões e
tokens vencidos, códigos vencidos e o registro de assistente com mais de 30 dias que nunca
teve autorização de ninguém (ver `src/limpeza.ts`). O registro que já foi usado fica,
mesmo depois de a pessoa desconectar, porque o assistente o guarda e o reusa ao
reconectar; só sai depois de 180 dias sem uso nenhum. Para isso fica anotado, sem pessoa
nenhuma, qual registro já foi usado e quando foi visto em uso pela última vez.

Para o relatório das contas (`bun run relatorio`), ficam também: a forma de entrada da
conta (Google ou código) e o instante do primeiro e do último lote de uso dela, que saem
junto com a conta; e dois contadores por dia, sem nada da pessoa — contas apagadas, e
assistentes desconectados por categoria do programa (vocabulário fechado; o nome declarado pelo programa não é guardado).

### Retirada de quem apagou a conta

Quando uma lista de quem aceitou é exportada (`bun run exportar`), fica guardado, para cada e-mail que saiu nela, um resumo com chave do e-mail (HMAC-SHA-256, que não se desfaz em e-mail), o nome da lista e a data; se a pessoa apaga a conta, fica só esse resumo, a lista e a data em que ela apagou, para que quem recebeu a lista possa retirá-la de lá. Os dois registros saem na limpeza diária 180 dias depois da data de cada um (a exportação mais recente, ou o dia em que a conta foi apagada), e a chave do resumo nunca sai do banco.

Nada do que a pessoa pesquisa passa por este serviço.

## Conferir se está de pé

`/saude` responde `{"status":"ok","service":"conta"}` quando o banco responde a uma leitura
e as chaves que assinam os tokens existem. Fora disso responde 503 com
`{"status":"falha","motivo":"banco"}` ou `"chaves"`.
