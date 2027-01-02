# Implantação

O que monta e mantém a máquina que serve `mcp.advocaciaaberta.org` e `advocaciaaberta.org`.
Uma Ubuntu limpa vira a máquina de produção com um comando, e tudo o que ela roda está
nesta pasta. Nenhum segredo mora aqui.

| Arquivo | O que faz |
|---|---|
| `montar.sh` | Monta a máquina do zero: pacotes, usuário do serviço, Bun na versão fixada, serviço do MCP, Caddy, guarda do journal, chave de leitura do site e os três timers. Pode rodar de novo; só reinicia o que mudou. Para se o `conta.env` não tem como entrar (ver "Login: a montagem não publica o conector aberto sem pedido") |
| `Caddyfile` | HTTPS automático, o MCP atrás de proxy, o site estático e o registro de acesso com o endereço incompleto |
| `vade-mecum-mcp.service` | O servidor do MCP, atendendo só a própria máquina |
| `atualizar.sh`, `.service`, `.timer` | A cada 10 minutos, leva à máquina o que entrou na `main`; se a versão nova não atende, volta à anterior |
| `atualizar-site.sh`, `.service`, `.timer` | A cada 15 minutos, publica o site novo, trocando a versão inteira de uma vez |
| `conta.service` | O serviço de conta (o login do conector). Só ele escreve no banco das contas |
| `copia-conta.sh`, `.service`, `.timer` | Uma vez por dia, copia o banco das contas para `/var/backups/advocacia-conta`, na mesma máquina, e guarda 14 dias |
| `conferir.sh` | Espera o `/health` e faz uma busca real pelo protocolo. Serve na máquina e de fora |
| `conferir-de-fora.sh` | Confere de fora os três endereços: certificados, MCP, arquivos da raiz do site, cópia Markdown do acervo e redirecionamentos. Com `--ip`, confere uma máquina escolhida sem passar pelo DNS |
| `journald-retencao.conf` | Limite de 90 dias para o journal, onde fica a soma diária de uso |
| `versoes.env` | A versão do Bun que a máquina usa |

## Montar a máquina

Numa Ubuntu LTS limpa, com as portas 80 e 443 abertas no firewall da nuvem:

```bash
curl -fsSL https://raw.githubusercontent.com/emidio-trancoso/advocacia-aberta/main/implantacao/montar.sh | sudo bash
```

O script termina dizendo o que só uma pessoa faz, fora da máquina:

1. **Chave de leitura do site.** O repositório do site é privado. O `montar.sh` cria um par
   de chaves na máquina e mostra a pública; ela entra em *Settings > Deploy keys* do
   repositório do site, sem permissão de escrita. A chave privada nunca sai da máquina.
2. **DNS.** Os três nomes apontam para o IP público da máquina.
3. **OpenAI.** O arquivo de prova de posse do domínio fica em
   `/var/www/mcp/.well-known/openai-apps-challenge`.

Para aplicar depois uma mudança de unidade, de versão do Bun ou do próprio script:

```bash
sudo bash /srv/advocacia/advocacia-aberta/implantacao/montar.sh
```

### Login: a montagem não publica o conector aberto sem pedido

O conector pede login quando há como entrar: o cliente do Google (`GOOGLE_CLIENT_ID` e
`GOOGLE_CLIENT_SECRET`) ou a chave de envio do código por e-mail (`CUSTOMERIO_TOKEN` e
`CUSTOMERIO_ESPACO`), postos
à mão em `/etc/advocacia/conta.env` (dono root, modo 600). Sem nenhum dos dois, a unidade
do MCP teria de ser instalada sem as linhas do login, e o conector ficaria aberto.

O serviço de conta lê o `conta.env` só quando sobe. Depois de mudar o arquivo, rode
`sudo systemctl restart conta`.

Por isso, com o `conta.env` sem como entrar, o `montar.sh` **para com erro**, diz o que
falta e não toca no serviço de conta, no MCP nem no Caddy. É o que acontece na primeira
montagem de uma máquina limpa (o arquivo nasce só com o segredo do serviço) e numa
restauração em que o arquivo voltou incompleto: preencha o arquivo e rode de novo.

Para publicar o conector aberto de propósito, o pedido é explícito:

```bash
sudo AA_MCP_ABERTO=1 bash /srv/advocacia/advocacia-aberta/implantacao/montar.sh
```

Com o arquivo preenchido, a variável não muda nada: o conector pede login.

### Endereço de teste

Antes de virar o DNS, a máquina pode atender em outros nomes. Um nome `sslip.io` resolve
sozinho para o IP que ele carrega, e o Caddy tira certificado para ele:

```bash
IP=203-0-113-10   # o IP público da máquina, com traços
curl -fsSL https://raw.githubusercontent.com/emidio-trancoso/advocacia-aberta/main/implantacao/montar.sh |
  sudo AA_NOME_MCP=mcp.$IP.sslip.io AA_NOME_SITE=site.$IP.sslip.io AA_NOME_WWW=www.$IP.sslip.io bash
bash implantacao/conferir.sh https://mcp.$IP.sslip.io
```

Os nomes ficam em `/etc/caddy/ambiente`. Para voltar aos de produção, apague o arquivo e
rode `sudo systemctl restart caddy`.

## Como a máquina se atualiza

A máquina é que busca: nada entra nela de fora, e o GitHub não guarda credencial dela.

**O MCP.** O `atualizar.sh` compara o clone com a `main`. Mudança fora de
`ferramentas/pesquisa/vade-mecum/` só avança o clone. Mudança no motor ou nos dados
reinstala as dependências quando o `bun.lock` mudou, reinicia o serviço e roda o
`conferir.sh`. O reinício deixa o endereço fora do ar enquanto o acervo carrega (dezenas
de segundos), e por isso vale juntar mudanças do motor num merge só.

Se qualquer passo depois do avanço falha (a instalação das dependências, o reinício, a
conferência, ou o Caddy recusando o `Caddyfile` novo), o clone volta ao commit anterior, o
serviço é reiniciado de novo e o commit que falhou fica anotado em
`~/.atualizacao/recusado`: a máquina não tenta de novo até a `main` avançar. A rodada
termina com erro, visível em `systemctl status atualizar.service` e em
`journalctl -u atualizar.service`. Saída 1 quer dizer que a máquina voltou e atende;
saída 2, que a volta não se completou e alguém precisa olhar.

O `atualizar.sh` só avança um clone limpo e que esteja atrás da `main`. Arquivo versionado
alterado na máquina, ou commit feito nela, param a rodada com erro e sem tocar em nada.
Ajuste de configuração se faz na `main`, nunca no clone.

**O `Caddyfile`.** O `/etc/caddy/Caddyfile` da máquina só importa o desta pasta. Quando ele
muda na `main`, o `atualizar.sh` recarrega o Caddy; se o arquivo novo for inválido, o Caddy
segue com a configuração anterior e o commit é recusado, para o arquivo ruim não ficar no
disco à espera do próximo reinício da máquina.

**O serviço de conta.** Mudança em `ferramentas/conta/` reinstala as dependências dele e
reinicia o serviço, depois do conector. Ele não tem volta atrás automática, porque o banco
das contas não volta junto com o código. Se ele é reiniciado e não responde em 30 segundos,
o login está fora do ar: a rodada termina com saída 2, o `atualizar.service` fica em falha
(`systemctl --failed`) e o journal diz o que fazer à mão. As rodadas seguintes continuam
terminando com 2 até o serviço responder em `http://127.0.0.1:3010/saude`; a anotação
fica em `~/.atualizacao/conta-sem-resposta` e sai sozinha quando ele volta. Numa máquina
montada antes de o `sudo` permitir esse reinício, a rodada só avisa que falta rodar o
`montar.sh`.

**Unidades, versões e o `montar.sh`.** Não se aplicam sozinhos, porque pedem root. O
`atualizar.sh` avisa no journal quando mudam, e alguém roda o `montar.sh`.

**O site.** O `atualizar-site.sh` busca a branch `publicado` do repositório do site, copia a
versão nova para `/var/www/site/versoes/<commit>` e troca o atalho `/var/www/site/atual`
com um rename. Quem pede uma página recebe a versão antiga inteira ou a nova inteira. A
versão anterior fica guardada ao lado; arquivo que não mudou ocupa o disco uma vez só.
Publicação com a capa cortada ou sem a página do acervo é recusada, e o site no ar não
muda. A conferência é rasa: quem garante o conteúdo é a construção, no repositório do site.

## Cópia de segurança do banco das contas

O banco das contas (`/var/lib/advocacia-conta/conta.sqlite`) é o único dado da máquina que
não se refaz a partir do repositório. O `copia-conta.timer` tira uma cópia por dia, de
madrugada, com o serviço no ar: o `copia-conta.sh` usa o `VACUUM INTO` do SQLite, que
grava um arquivo inteiro e coerente, já com o que estava só no WAL. A cópia sai em
`/var/backups/advocacia-conta/conta-AAAA-MM-DD.sqlite` (pasta 700, arquivo 600, do usuário
`advocacia`), é aberta e conferida antes de ganhar esse nome (exame do SQLite e presença
da tabela das contas), e as cópias com mais de 14 dias são apagadas só depois disso. Se a
cópia do dia falha, o `copia-conta.service` fica em falha e as anteriores continuam lá.

**Limitação, com todas as letras: a cópia fica na mesma máquina.** Ela serve para voltar de
um banco estragado, de uma mudança ruim ou de um apagamento por engano. Não serve se o
disco ou a máquina se perderem: nesse caso as contas se perdem junto. Cópia fora da
máquina (um bucket, por exemplo) ainda não existe.

```bash
systemctl list-timers copia-conta.timer          # quando rodou e quando roda de novo
sudo systemctl start copia-conta.service         # tirar uma cópia agora
journalctl -u copia-conta -n 20                  # o que a última rodada disse
sudo ls -l /var/backups/advocacia-conta          # as cópias guardadas
```

### Restaurar

A cópia traz as contas, os aceites e as sessões como estavam na hora em que foi tirada: o
que aconteceu depois (conta criada, aceite mudado, conta apagada) não volta com ela.

```bash
COPIA=/var/backups/advocacia-conta/conta-AAAA-MM-DD.sqlite   # a cópia escolhida
BANCO=/var/lib/advocacia-conta/conta.sqlite

# 1) Confira a cópia antes de mexer em qualquer coisa.
( cd /srv/advocacia/advocacia-aberta/ferramentas/conta &&
  sudo -u advocacia env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 /srv/advocacia/.bun/bin/bun run src/copia.ts conferir "$COPIA" )

# 2) Pare os timers que mexem no serviço de conta e espere a rodada em curso acabar: a
#    atualização automática pode reiniciá-lo no meio da troca, e ele criaria um banco
#    vazio no lugar. Depois pare o serviço. O login fica fora do ar até o passo 5.
sudo systemctl stop atualizar.timer copia-conta.timer
while systemctl is-active --quiet atualizar.service || systemctl is-active --quiet copia-conta.service; do sleep 1; done
sudo systemctl stop conta

# 3) Guarde o banco atual ao lado, com os arquivos do WAL, em vez de apagar.
sudo mkdir -m 700 /var/lib/advocacia-conta/antes-da-restauracao
sudo mv "$BANCO" /var/lib/advocacia-conta/antes-da-restauracao/
sudo mv "$BANCO-wal" "$BANCO-shm" /var/lib/advocacia-conta/antes-da-restauracao/ 2>/dev/null || true

# 4) Ponha a cópia no lugar, com o dono e o modo certos.
sudo install -o advocacia -g advocacia -m 600 "$COPIA" "$BANCO"

# 5) Suba o serviço e confira.
sudo systemctl start conta
curl -fsS http://127.0.0.1:3010/saude            # {"status":"ok","service":"conta"}
journalctl -u conta -n 20

# 6) Só depois de entrar pelo endereço público e ver que o login funciona, religue os timers.
sudo systemctl start atualizar.timer copia-conta.timer
```

O passo 3 importa: um `-wal` antigo deixado ao lado de um banco restaurado seria aplicado
por cima dele. Depois de conferir que o login funciona (entrar pelo endereço público, e
não só o `/saude`), apague a pasta `antes-da-restauracao`.

## Relatório das contas e listas

Dois programas do serviço de conta, para rodar na própria máquina, como o usuário do
serviço. Os dois leem o banco em uso, com o serviço no ar.

```bash
cd /srv/advocacia/advocacia-aberta/ferramentas/conta
COMO="sudo -u advocacia env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 CONTA_BANCO=/var/lib/advocacia-conta/conta.sqlite /srv/advocacia/.bun/bin/bun run"

# Relatório das contas: só números, sem e-mail nem nome. Abre o banco só para leitura.
$COMO src/relatorio.ts                 # últimos 30 dias, em texto
$COMO src/relatorio.ts --dias 7 --json # outra janela, em JSON com as mesmas chaves

# Listas de quem aceitou, em CSV. Saem numa pasta só do usuário do serviço, fora do clone.
sudo -u advocacia mkdir -p -m 700 /srv/advocacia/listas
$COMO src/exportar.ts boletim --saida /srv/advocacia/listas/boletim.csv
$COMO src/exportar.ts contato --saida /srv/advocacia/listas/contato.csv

# Quem saiu desde a última vez que a lista foi tirada: sai em contato.retirados.csv.
$COMO src/exportar.ts contato --saida /srv/advocacia/listas/contato.csv \
  --retirados-desde AAAA-MM-DD --anterior /caminho/da/lista-tirada-antes.csv
```

O relatório diz, no fim, o que o banco não permite saber: os contadores de contas
apagadas e de assistentes desconectados valem da instalação em diante, e a hora da
primeira consulta só existe para conta que começou a consultar depois dela. O programa
aparece por categoria (os assistentes conhecidos e `outros`), nunca pelo nome que ele
declarou. Para mostrar o relatório a outras pessoas, use `--para-circular`: as tabelas
por dia saem por semana e toda contagem menor que 5 sai como `<5`.

Cada lista traz só quem está com aquele aceite ligado na hora: `boletim` é quem pediu as
notícias por e-mail, `contato` é quem autorizou o contato da Apolus, e uma não alimenta a
outra. O arquivo sai com modo 600. Sem `--saida` a lista só aparece na tela: com a saída
redirecionada (`> arquivo`) o programa recusa, e recusa também `--saida` dentro de um
repositório git. Opção com o nome errado é erro, não é ignorada.

Cada lista tirada deixa uma linha na tabela `exportacao` do banco (quando, qual lista,
quantas linhas), sem e-mail: é a única coisa que estes programas gravam. A lista é lida
sem travar o serviço e o registro entra depois; se o programa disser **A LISTA SAIU E NÃO
FICOU REGISTRADA**, apague o arquivo e tire a lista de novo.

O e-mail sai como está no cadastro. Se o programa avisar que alguém ficou **fora da
lista**, é porque o e-mail começa com `=` ou `@` ou não tem formato de endereço, e uma
planilha o leria como fórmula; o aviso diz quantos, não quais.

Cuidados, porque a lista tem e-mail de pessoas:

- **Não vai para o repositório**, nem para issue, PR ou conversa. Por isso sai fora do clone.
- **Não fica na máquina.** Depois de copiada para onde vai ser usada, apague:
  `sudo -u advocacia rm /srv/advocacia/listas/*.csv`.
- **Quem recebe a lista precisa respeitar a retirada.** A lista não se atualiza sozinha:
  quem desliga o aceite ou apaga a conta continua no arquivo que já saiu. Antes de cada
  uso, tire a lista de novo com `--retirados-desde` e `--anterior` e retire de onde a
  lista foi posta todos os e-mails do arquivo `.retirados.csv`. O `--retirados-desde`
  sozinho só alcança quem desligou o aceite; quem apagou a conta só aparece com
  `--anterior`, porque o banco não guarda o e-mail de conta apagada. Com a lista anterior
  em mãos ela sai com o motivo `conta apagada` e a data, pelo resumo cifrado do e-mail
  que fica guardado por 180 dias depois de a lista sair. O mais simples é
  trocar a lista inteira pela nova a cada vez, em vez de somar.

## Quem pode o quê na máquina

O usuário `advocacia` é dono do clone e roda os três timers. De root ele tem três
permissões, sem senha: reiniciar o serviço do MCP, reiniciar o serviço de conta e
recarregar o Caddy. Como o `Caddyfile`
servido é o do clone, quem escreve na `main` deste repositório decide o que o Caddy serve;
a fronteira da máquina é a proteção da `main` no GitHub.

O processo do MCP, que é quem atende a internet, roda como o mesmo usuário e com menos do
que ele: sistema de arquivos somente leitura, sem `sudo` e sem rede além da própria
máquina (`vade-mecum-mcp.service`). Ele não altera o clone, o `Caddyfile` nem os scripts.

## Conferir

```bash
bash implantacao/conferir.sh                                   # na máquina
bash implantacao/conferir.sh https://mcp.advocaciaaberta.org   # de fora
```

Sai com 0 quando a busca devolve súmula. A busca de conferência entra na contagem diária
de uso como qualquer outra, com a origem `127.0.0.0/24` quando roda na máquina.

Para conferir tudo o que a internet vê, de qualquer computador com `curl` e `openssl`:

```bash
bash implantacao/conferir-de-fora.sh                       # os três nomes de produção
bash implantacao/conferir-de-fora.sh --ip 203.0.113.10     # os mesmos nomes, numa máquina escolhida
bash implantacao/conferir-de-fora.sh --mcp mcp.203-0-113-10.sslip.io \
  --site site.203-0-113-10.sslip.io --www www.203-0-113-10.sslip.io   # endereço de teste
```

Ele confere os três certificados (com pelo menos 15 dias de validade) e diz qual IP
atendeu cada nome, o `/health` e uma busca real no MCP, os arquivos da raiz do site
(`/versao.txt`, `/paginas.json`, `/llms.txt`, `/robots.txt`, `/sitemap-index.xml`,
`/.well-known/mcp-registry-auth`, e os que forem passados com `--raiz`), o tipo e o `Link`
canônico de uma cópia Markdown do acervo, e os redirecionamentos do `www` e do `http://`,
com caminho e consulta preservados. Sai com 1 se alguma conferência falha.

Sozinho, o roteiro confere que cada arquivo existe e não está vazio; um arquivo errado
que responde 200 passa. Para conferir o conteúdo, `--referencia` compara com uma máquina
que já está certa: cada arquivo da raiz do site e a prova de posse da OpenAI precisam ser
idênticos aos dela, e as duas precisam publicar a mesma versão do site.

```bash
# a máquina nova, no endereço de teste, contra a produção de hoje
bash implantacao/conferir-de-fora.sh --referencia dns --mcp mcp.203-0-113-10.sslip.io \
  --site site.203-0-113-10.sslip.io --www www.203-0-113-10.sslip.io
# na virada: a máquina nova pelo IP dela, contra a antiga pelo IP dela
bash implantacao/conferir-de-fora.sh --ip 203.0.113.10 --referencia 198.51.100.20
```

`--versao TEXTO` exige que o `/versao.txt` diga exatamente isso, e `--exige-desafio` faz
da prova de posse da OpenAI (`/.well-known/openai-apps-challenge`, arquivo que fica fora
do repositório) uma falha em vez de um aviso, mesmo sem referência.

## O que a máquina registra

O `Caddyfile` grava o registro de acesso com o endereço sem a última parte, sem o corpo
da requisição e com o identificador da OpenAI resumido; os arquivos saem em até 90 dias.
O teto de disco é de 600 arquivos de 10 MiB por endereço, folga de mais de duas vezes o
volume de dezembro de 2026; tráfego acima disso corta o registro antes dos 90 dias.
O servidor do MCP grava no journal a soma diária de uso, também limitada a 90 dias. A
descrição completa, para quem usa, está em <https://advocaciaaberta.org/privacidade>.

O relatório de uso (`ferramentas/manutencao/relatorio_acesso.py`) lê os dois. A origem
geográfica vem de um índice local em `/var/lib/dbip`, que o `montar.sh` monta quando
recebe `AA_GEO=sim`. A base é o [DB-IP Lite](https://db-ip.com/db/download/ip-to-city-lite),
licença CC BY 4.0: quem publicar número com geografia cita a fonte.
