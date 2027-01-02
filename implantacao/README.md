# Implantação

O que monta e mantém a máquina que serve `mcp.advocaciaaberta.org` e `advocaciaaberta.org`.
Uma Ubuntu limpa vira a máquina de produção com um comando, e tudo o que ela roda está
nesta pasta. Nenhum segredo mora aqui.

| Arquivo | O que faz |
|---|---|
| `montar.sh` | Monta a máquina do zero: pacotes, os quatro usuários, Bun na versão fixada, serviço de conta, serviço do MCP, Caddy, guarda do journal, chave de leitura do site e os quatro timers. Pode rodar de novo; só reinicia o que mudou, e acerta uma máquina montada por versão anterior (ver "Máquina já montada"). Para se o `conta.env` não tem como entrar (ver "Login: a montagem não publica o conector aberto sem pedido") |
| `Caddyfile` | HTTPS automático, o MCP atrás de proxy, o site estático e o registro de acesso com o endereço incompleto |
| `vade-mecum-mcp.service` | O servidor do MCP, atendendo só a própria máquina |
| `atualizar.sh`, `.service`, `.timer` | A cada 10 minutos, leva à máquina o que entrou na `main`; se a versão nova não atende, volta à anterior |
| `atualizar-site.sh`, `.service`, `.timer` | A cada 15 minutos, publica o site novo, trocando a versão inteira de uma vez |
| `conta.service` | O serviço de conta (o login do conector), com usuário próprio (`advocacia-conta`). Só ele escreve no banco das contas |
| `copia-conta.sh`, `.service`, `.timer` | Uma vez por dia, copia o banco das contas para `/var/backups/advocacia-conta`, na mesma máquina, guarda 14 dias e, se houver destino configurado, manda a cópia do dia para um balde fora da máquina |
| `vigia.sh`, `.service`, `.timer` | A cada 5 minutos, confere pelos nomes públicos que o login funciona de ponta a ponta, mais certificados, disco e cópia; avisa uma vez quando algo falha e uma quando volta |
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
à mão, como root, em `/etc/advocacia/conta.env` (dono root, grupo `advocacia-conta`, modo
640: o `montar.sh` acerta o dono e o modo a cada rodada). Sem nenhum dos dois, a unidade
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

### Máquina já montada

Rodar o `montar.sh` numa máquina montada por uma versão anterior aplica o que mudou. Duas
mudanças mexem em serviço no ar, e convém escolher a hora:

- **Usuário próprio do conector.** O conector deixa de rodar como `advocacia`, o dono do
  clone, e passa a `advocacia-mcp`. Ele não guarda nada em disco: não há arquivo a trocar
  de dono, só a unidade nova e o reinício (dezenas de segundos fora do ar, enquanto o
  acervo carrega). Antes de reiniciar, a montagem confere que esse usuário lê o código e o
  Bun e que não consegue escrever em nada de `/srv/advocacia`; se consegue, ela para, diz
  em quê, e o conector fica como estava.

- **Usuário próprio do serviço de conta.** Numa máquina em que o banco das contas ainda é
  do usuário `advocacia`, a montagem segura a trava da atualização automática, para o
  serviço de conta e a cópia, troca dono e modo do banco (com os arquivos `-wal` e `-shm`),
  das cópias e do `conta.env`, e sobe o serviço como `advocacia-conta`. Nada é copiado nem
  apagado, e a pasta do banco fica em 700 o tempo todo: em nenhum momento o banco fica
  legível por outro usuário. **O login fica fora do ar por alguns segundos** (parar, trocar
  dono, subir).

Se a montagem cair no meio, rode de novo: ela retoma daí. Um serviço que ficou de pé com o
usuário antigo, com a unidade nova já instalada, é reiniciado na rodada seguinte.

Depois, confira:

```bash
systemctl show conta -p User --value                       # advocacia-conta
ps -o user:20=,cmd= -p "$(systemctl show -p MainPID --value vade-mecum-mcp)"   # advocacia-mcp
sudo -u advocacia-mcp find /srv/advocacia ! -type l -writable 2>/dev/null   # nada
sudo stat -c '%U %G %a %n' /var/lib/advocacia-conta /var/lib/advocacia-conta/* /var/backups/advocacia-conta /etc/advocacia/conta.env
sudo -u advocacia cat /var/lib/advocacia-conta/conta.sqlite # tem de dar "Permission denied"
curl -fsS http://127.0.0.1:3010/saude
systemctl --failed                                          # nada da Advocacia Aberta na lista
```

Rodar o `montar.sh` outra vez em seguida não reinicia nada.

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
`advocacia-conta`), é aberta e conferida antes de ganhar esse nome (exame do SQLite e
presença da tabela das contas), e as cópias com mais de 14 dias são apagadas só depois
disso. Se a cópia do dia falha, o `copia-conta.service` fica em falha e as anteriores
continuam lá.

**A cópia local fica na mesma máquina.** Ela serve para voltar de um banco estragado, de
uma mudança ruim ou de um apagamento por engano. Não serve se o disco ou a máquina se
perderem: para isso existe a cópia fora da máquina, a seguir. Enquanto ela não estiver
configurada, o registro de cada rodada diz que a cópia é só local, e o `montar.sh` avisa.

```bash
systemctl list-timers copia-conta.timer          # quando rodou e quando roda de novo
sudo systemctl start copia-conta.service         # tirar uma cópia agora
journalctl -u copia-conta -n 20                  # o que a última rodada disse
sudo ls -l /var/backups/advocacia-conta          # as cópias guardadas
cat /var/lib/advocacia-copia/ultima              # dia da última cópia boa e o que houve com o envio
```

### Cópia fora da máquina

Com `AA_COPIA_DESTINO=gs://<balde>/<prefixo>` em `/etc/advocacia/copia.env`, a cópia do
dia, depois de conferida, vai para um balde do Cloud Storage com o nome
`<prefixo>/conta-AAAA-MM-DD-HHMMSSZ.sqlite` (hora em UTC). Nada é instalado: o
`copia-conta.sh` pede ao servidor de metadados o token da conta de serviço da própria
máquina e faz um envio simples com `curl`. Depois do envio ele confere que o balde recebeu
o mesmo número de bytes. Se o envio falha, o `copia-conta.service` termina com erro
(`systemctl --failed`), a cópia local continua onde está e o vigia avisa.

A máquina **só cria objeto** no balde: não lê, não lista e não apaga. Quem comprometer a
máquina não alcança as cópias antigas. Por isso cada envio tem nome próprio (um segundo
envio com o mesmo nome pediria permissão de apagar) e quem apaga as cópias velhas é a
regra de ciclo de vida do balde, em 30 dias.

O que criar na nuvem, uma vez, de um computador com `gcloud` e permissão de administrar o
projeto (troque os valores das quatro primeiras linhas; os comandos não foram rodados a
partir deste repositório):

```bash
PROJETO=meu-projeto
BALDE=nome-unico-do-balde
MAQUINA=nome-da-vm
ZONA=southamerica-east1-b

# 1) Balde privado, com acesso uniforme e sem acesso público.
gcloud storage buckets create "gs://$BALDE" --project="$PROJETO" --location=southamerica-east1 \
  --uniform-bucket-level-access --public-access-prevention

# 2) Ciclo de vida: o balde apaga sozinho o que tem mais de 30 dias.
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}\n' > ciclo.json
gcloud storage buckets update "gs://$BALDE" --lifecycle-file=ciclo.json

# 3) A conta de serviço da máquina ganha só a permissão de criar objeto neste balde.
CONTA_DE_SERVICO="$(gcloud compute instances describe "$MAQUINA" --zone="$ZONA" --project="$PROJETO" \
  --format='value(serviceAccounts[0].email)')"
gcloud storage buckets add-iam-policy-binding "gs://$BALDE" \
  --member="serviceAccount:$CONTA_DE_SERVICO" --role=roles/storage.objectCreator

# 4) O token da máquina precisa do escopo de escrita no Cloud Storage. Veja os escopos:
gcloud compute instances describe "$MAQUINA" --zone="$ZONA" --project="$PROJETO" \
  --format='value(serviceAccounts[0].scopes)'
```

O passo 4 importa: uma máquina criada com os escopos padrão só tem leitura no Cloud
Storage (`devstorage.read_only`), e o envio é recusado com 403 mesmo com a permissão do
passo 3. É preciso `devstorage.read_write` ou `cloud-platform`. **Trocar o escopo exige a
máquina parada** (o site, o conector e o login ficam fora do ar por alguns minutos):

```bash
gcloud compute instances stop "$MAQUINA" --zone="$ZONA" --project="$PROJETO"
gcloud compute instances set-service-account "$MAQUINA" --zone="$ZONA" --project="$PROJETO" \
  --service-account="$CONTA_DE_SERVICO" --scopes=cloud-platform
gcloud compute instances start "$MAQUINA" --zone="$ZONA" --project="$PROJETO"
```

Com `cloud-platform`, o que a máquina pode fazer passa a ser decidido só pelas permissões
da conta de serviço: confira que ela não tem papel amplo no projeto (`gcloud projects
get-iam-policy "$PROJETO"`). Se a máquina é descrita em código de infraestrutura, a troca
de escopo se faz lá, e não à mão.

Na máquina, depois:

```bash
echo 'AA_COPIA_DESTINO=gs://nome-unico-do-balde/contas' | sudo tee /etc/advocacia/copia.env >/dev/null
sudo chmod 600 /etc/advocacia/copia.env
sudo systemctl start copia-conta.service && journalctl -u copia-conta -n 5   # "cópia enviada para gs://…"
cat /var/lib/advocacia-copia/ultima                                           # fora=enviada
```

E de um computador com permissão de leitura no balde (a máquina não consegue listar):

```bash
gcloud storage ls -l "gs://$BALDE/contas/"
```

O que esta cópia não cobre: o `conta.env` e o `interno.env`. Os segredos não vão para o
balde; numa máquina nova eles são postos de novo (ver "Troca das chaves e segredos": o
banco restaurado com um `CONTA_SEGREDO` diferente pede o passo das chaves de assinatura).

### Restaurar

A cópia traz as contas, os aceites e as sessões como estavam na hora em que foi tirada: o
que aconteceu depois (conta criada, aceite mudado, conta apagada) não volta com ela.

Se a cópia vem do balde (a máquina ou o disco se perderam, ou as cópias locais não
servem), traga-a primeiro para a máquina, de um computador com permissão de leitura no
balde:

```bash
gcloud storage ls -l "gs://$BALDE/contas/"                                   # escolha a cópia
gcloud storage cp "gs://$BALDE/contas/conta-AAAA-MM-DD-HHMMSSZ.sqlite" .
gcloud compute scp conta-AAAA-MM-DD-HHMMSSZ.sqlite "$MAQUINA":/tmp/ --zone="$ZONA" --project="$PROJETO" --tunnel-through-iap
# na máquina: a cópia passa a ser só do usuário do serviço de conta, na pasta das cópias
sudo install -o advocacia-conta -g advocacia-conta -m 600 /tmp/conta-AAAA-MM-DD-HHMMSSZ.sqlite /var/backups/advocacia-conta/
sudo rm /tmp/conta-AAAA-MM-DD-HHMMSSZ.sqlite
```

Depois, com a cópia escolhida em `/var/backups/advocacia-conta`:

```bash
COPIA=/var/backups/advocacia-conta/conta-AAAA-MM-DD.sqlite   # a cópia escolhida
BANCO=/var/lib/advocacia-conta/conta.sqlite

# 1) Confira a cópia antes de mexer em qualquer coisa.
( cd /srv/advocacia/advocacia-aberta/ferramentas/conta &&
  sudo -u advocacia-conta env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 /srv/advocacia/.bun/bin/bun run src/copia.ts conferir "$COPIA" )

# 2) Pare os timers que mexem no serviço de conta e espere a rodada em curso acabar: a
#    atualização automática pode reiniciá-lo no meio da troca, e ele criaria um banco
#    vazio no lugar. Depois pare o serviço. O login fica fora do ar até o passo 5.
sudo systemctl stop atualizar.timer copia-conta.timer
while systemctl is-active --quiet atualizar.service || systemctl is-active --quiet copia-conta.service; do sleep 1; done
sudo systemctl stop conta

# 3) Guarde o banco atual ao lado, com os arquivos do WAL, em vez de apagar.
sudo install -d -m 700 -o advocacia-conta -g advocacia-conta /var/lib/advocacia-conta/antes-da-restauracao
sudo mv "$BANCO" /var/lib/advocacia-conta/antes-da-restauracao/
sudo mv "$BANCO-wal" "$BANCO-shm" /var/lib/advocacia-conta/antes-da-restauracao/ 2>/dev/null || true

# 4) Ponha a cópia no lugar, com o dono e o modo certos.
sudo install -o advocacia-conta -g advocacia-conta -m 600 "$COPIA" "$BANCO"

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

## Quem pode o quê na máquina

São quatro usuários, e nenhum lê nem altera o que é do outro sem precisar:

| Usuário | O que roda | O que alcança |
|---|---|---|
| `advocacia` | Só a implantação: os timers de atualização do MCP e do site | Dono do clone e do Bun, e quem instala as dependências. De root, três permissões sem senha: reiniciar o MCP, reiniciar o serviço de conta e recarregar o Caddy. **Não atende a internet.** Não lê o banco das contas, as cópias, o `conta.env` nem o ambiente do processo de conta |
| `advocacia-mcp` | O conector (`vade-mecum-mcp.service`), que é quem atende a internet | Lê o clone e o Bun e **não escreve em nada**: nem no clone, nem no Bun, nem em pasta de estado (o conector não guarda nada em disco; a soma de uso vai para o journal). Recebe do systemd o segredo interno. Não lê o `conta.env`, o `interno.env`, o banco das contas nem as cópias. Sem shell, sem senha, sem `sudo`, sem rede além da própria máquina |
| `advocacia-conta` | O serviço de conta (`conta.service`) e a cópia diária (`copia-conta.service`) | Dono de `/var/lib/advocacia-conta` e de `/var/backups/advocacia-conta` (pastas 700, arquivos 600). Lê o `conta.env` pelo grupo (root:`advocacia-conta`, 640) e não o altera. Lê o código no clone e não escreve nele. Sem shell, sem senha, sem `sudo` |
| `advocacia-vigia` | O vigia (`vigia.service`) | Só o próprio estado, em `/var/lib/advocacia-vigia`, e a marca da última cópia (uma data). Sem shell, sem senha, sem `sudo` |

A caixa de entrada dos depósitos (`caixa-de-entrada.service`) é outro processo, com um
usuário passageiro que o systemd cria só para ela.

O motivo da separação: o conector é quem fala com a internet e processa o que terceiros
mandam. Se ele for comprometido, o invasor fica com o que o usuário `advocacia-mcp`
alcança, e isso não inclui as contas, os segredos do login **nem o código que o login
executa**: o clone, as dependências e o Bun são de outro usuário, e o conector não os
altera nem por fora da própria unidade (não é o dono dos arquivos nem dos processos do
atualizador). O `interno.env` (o segredo da rota interna, que os dois serviços usam) é só
do root: quem o lê é o systemd, na subida de cada unidade. O `montar.sh` e o `atualizar.sh`
tiram a escrita de grupo e de outros das dependências instaladas, e o `montar.sh` se
recusa a subir o conector se o usuário dele conseguir escrever em algo de `/srv/advocacia`.

O que continua valendo, e é o limite desta separação:

- **Quem escreve na `main` troca o código.** A máquina executa o que está na `main`: o
  conector, o serviço de conta, os scripts desta pasta e o `Caddyfile`. A fronteira da
  máquina é a proteção da `main` no GitHub.
- **O usuário de implantação comprometido, idem.** Quem agir como `advocacia` na máquina
  altera o clone, as dependências e o Bun, e pode reiniciar os serviços: o código trocado
  roda depois como `advocacia-conta`, com o banco e os segredos. Esse usuário não atende a
  internet; o que ele traz de fora é o que o `git` e o `bun install` baixam.
- O segredo interno está no ambiente do conector. Com ele, um conector comprometido grava
  contagem de uso em nome de qualquer conta pela rota interna; não lê conta nenhuma.

Os relatórios de uso leem o journal e o registro do Caddy, e quem os roda é uma pessoa com
`sudo`: a troca de usuário do conector não muda nada neles.

As unidades do conector, do serviço de conta, da cópia e do vigia rodam com o sistema de
arquivos somente leitura (`ProtectSystem=strict`), `/tmp` particular, sem ganhar
privilégio, sem capacidades e sem enxergar os processos dos outros usuários. Só aceitam
escrita: a pasta do banco (serviço de conta e cópia), a das cópias e a da marca (cópia) e a
do estado do vigia. O conector não escreve em lugar nenhum e não tem rede além da própria
máquina.

## Vigia de saúde

`/saude` e `/health` respondendo não provam que o login funciona. A cada 5 minutos o
`vigia.sh` confere, pelos nomes públicos (passando pelo DNS, pelo certificado e pelo
Caddy), o caminho que um programa percorre ao conectar:

1. o `initialize` sem token no MCP é recusado com 401 e o `WWW-Authenticate` aponta o
   documento que diz onde entrar;
2. esse documento abre e aponta o emissor; o documento do emissor abre e traz os endereços
   de autorização, de token e das chaves;
3. as chaves públicas do emissor abrem, e há pelo menos uma;
4. a tela de entrar e o `/saude` do serviço de conta respondem 200;
5. o certificado de cada um dos quatro nomes vale por mais de 14 dias;
6. o disco da raiz está abaixo de 85%, existe cópia boa do banco das contas de ontem ou de
   hoje e o último envio para fora não falhou.

Quando algo falha, a rodada espera 30 segundos e confere de novo só o que falhou (um
reinício do conector não é motivo de aviso). O tempo tem conta fechada: cada pedido tem
teto de 6 segundos e as conferências todas, de 160, de modo que mesmo com todos os nomes
sem responder o vigia termina e avisa em menos de 200 segundos, dentro dos 240 que a
unidade lhe dá. Se a falha continua, o `vigia.service` termina com erro e aparece
em `systemctl --failed`. Para receber aviso, ponha em `/etc/advocacia/vigia.env` um
endereço que aceite `POST` com JSON `{"text": "..."}` (o formato dos ganchos de entrada
dos programas de mensagem):

```bash
echo 'AA_ALERTA_URL=https://exemplo.invalid/gancho-de-entrada' | sudo tee /etc/advocacia/vigia.env >/dev/null
sudo chmod 600 /etc/advocacia/vigia.env
sudo systemctl start vigia.service; journalctl -u vigia -n 10
```

Sai **um** aviso quando a falha aparece, dizendo o que falhou; outro só se o conjunto de
falhas mudar; e um último quando tudo volta ao normal. Nunca um a cada 5 minutos. O que já
foi avisado fica em `/var/lib/advocacia-vigia/avisado`, e só é anotado depois de o aviso
sair de fato: se ele não consegue sair, a rodada seguinte tenta de novo, e uma falha que
já existia quando o endereço foi configurado é avisada na rodada seguinte. O endereço do aviso costuma carregar um segredo: o arquivo é
só do root e o endereço não aparece na linha de comando de nenhum processo.

O vigia não tem conta e não faz busca: o `initialize` sem token é recusado antes de abrir
sessão. Numa máquina montada com o conector aberto de propósito (`AA_MCP_ABERTO=1`), ponha
`VIGIA_MCP_ABERTO=1` no `vigia.env`; sem isso ele acusa o conector aberto, que é o que se
quer saber em produção.

O que o vigia **não** vê: ele roda na própria máquina. Se a máquina cair, perder a rede ou
ficar sem o timer, não há quem avise. Uma conferência de fora (o `conferir-de-fora.sh`
rodado de outro lugar, ou um serviço de monitoramento externo apontado para
`https://conta.advocaciaaberta.org/saude`) cobre esse caso. Ele também não entra com uma
conta de verdade: prova que o caminho do login está montado e respondendo, e não que o
Google ou o envio do código por e-mail estão aceitando.

## Troca das chaves e segredos

O que está escrito aqui sobre o efeito de cada troca foi conferido no código das
bibliotecas que o serviço usa (`better-auth` 1.7.32, `@better-auth/oauth-provider` 1.7.32
e, no conector, `jose` 6.3.1), por leitura e por ensaio com a configuração de
`ferramentas/conta/src/auth.ts` num banco descartável, em 02/01/2027. **Não foi ensaiado
nesta máquina.** Onde não deu para provar, está escrito "não conferido". Ao trocar a versão
de uma dessas bibliotecas, confira de novo.

Validades, com a configuração de hoje: sessão do navegador, 7 dias; token de acesso (JWT),
1 hora; token de renovação, 30 dias, trocado a cada uso; código de autorização e código por
e-mail, 10 minutos.

Antes de qualquer troca, pare a atualização automática, para ela não reiniciar um serviço
no meio; no fim, religue:

```bash
sudo systemctl stop atualizar.timer
while systemctl is-active --quiet atualizar.service; do sleep 1; done
# ... a troca ...
sudo systemctl start atualizar.timer
```

Duas das trocas mexem no banco. A máquina não tem o programa `sqlite3`; esta função roda
comandos SQL pelo Bun, como o usuário do serviço de conta, numa transação só. Use-a com o
serviço de conta **parado**:

```bash
sql_conta() {
  ( cd / && sudo -u advocacia-conta env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 AA_SQL="$1" /srv/advocacia/.bun/bin/bun -e '
    import { Database } from "bun:sqlite";
    const banco = new Database("/var/lib/advocacia-conta/conta.sqlite");
    banco.run("PRAGMA foreign_keys = ON");
    banco.transaction(() => {
      for (const comando of process.env.AA_SQL.split(";").map((c) => c.trim()).filter(Boolean)) {
        console.log(`${comando} -> ${banco.run(comando).changes} linha(s)`);
      }
    })();
    banco.close();' )
}
```

### Segredo do cliente do Google (`GOOGLE_CLIENT_SECRET`)

Não invalida nada: o serviço não guarda token do Google, só usa o segredo na hora em que
alguém entra.

1. No console do Google Cloud, no cliente OAuth do login, crie um segredo novo. (Não
   conferido aqui: o console permite dois segredos ativos no mesmo cliente, o que dá a
   troca sem intervalo. Se não permitir, entre os passos 1 e 3 o botão do Google falha.)
2. Troque a linha `GOOGLE_CLIENT_SECRET=` em `/etc/advocacia/conta.env` (`sudoedit`).
3. `sudo systemctl restart conta` (cerca de dois segundos fora do ar).
4. Confira entrando com o Google pelo endereço público, numa janela anônima.
5. Apague o segredo antigo no console.

### Token do envio de e-mail (`CUSTOMERIO_TOKEN`)

Não invalida nada. Um código já enviado continua valendo até vencer.

1. No Customer.io, crie uma chave nova do mesmo tipo da atual.
2. Troque a linha `CUSTOMERIO_TOKEN=` em `/etc/advocacia/conta.env`.
3. `sudo systemctl restart conta`.
4. Confira pedindo um código por e-mail na tela de entrar e entrando com ele.
5. Revogue a chave antiga no Customer.io.

### Segredo do serviço de conta (`CONTA_SEGREDO`, o `secret` da biblioteca)

O que a troca derruba (conferido): os **cookies de sessão do navegador**, que são
assinados com ele (quem estava em `conta.advocaciaaberta.org` entra de novo), e os logins
e pedidos de conexão **em curso** naquele momento (o estado do fluxo com o Google vale 5
minutos e o pedido de autorização, 10).

O que a troca **não** derruba (conferido): os tokens de renovação, os códigos de
autorização e os segredos dos programas registrados (guardados como resumo SHA-256, sem o
segredo), o código por e-mail em curso e os tokens de acesso já emitidos, que o conector
segue aceitando até vencerem.

**A armadilha.** As chaves privadas que assinam os tokens ficam na tabela `jwks`, cifradas
com este segredo. Subir o serviço com o segredo novo e a tabela antiga faz toda emissão de
token responder 500, e cada programa que tentar renovar nesse intervalo **perde o token de
renovação** (a pessoa tem de conectar de novo). Por isso a troca do segredo e a das chaves
de assinatura são um passo só:

```bash
sudo systemctl stop conta                       # o login sai do ar aqui
sudoedit /etc/advocacia/conta.env               # troque CONTA_SEGREDO: 32 caracteres ou mais,
                                                # por exemplo a saída de: head -c 48 /dev/urandom | base64
sql_conta 'DELETE FROM jwks'                    # as chaves antigas não abrem mais com o segredo novo
sudo systemctl start conta
curl -fsS http://127.0.0.1:3010/api/auth/jwks   # cria e mostra a chave nova: uma chave, com outro "kid"
sudo systemctl restart vade-mecum-mcp           # o conector larga as chaves antigas (dezenas de segundos fora do ar)
bash /srv/advocacia/advocacia-aberta/implantacao/conferir.sh
sudo systemctl start vigia.service              # o caminho inteiro, pelos nomes públicos
```

Fora do ar: o login, do `stop` ao `start` (o tempo de editar o arquivo); o conector,
enquanto o acervo carrega. Depois do reinício do conector, os tokens de acesso antigos são
recusados, e o token de renovação de cada programa continua valendo e devolve um token
novo (conferido). Como cada programa reage à recusa, se renova sozinho ou pede para
conectar de novo: não conferido. Confira com um assistente que já estava conectado.

Alternativa sem trocar as chaves de assinatura: manter `CONTA_SEGREDO` como está e
acrescentar ao `conta.env` a linha `BETTER_AUTH_SECRETS=1:<segredo novo>`. A biblioteca
passa a assinar cookies com o novo e ainda abre as chaves antigas com o anterior. (O
ensaio da biblioteca usou a opção equivalente no código; a leitura da variável está no
código dela e não foi exercitada.) Serve para troca de rotina; não serve quando o
segredo antigo vazou, porque ele continua no arquivo.

### Chaves de assinatura dos tokens (tabela `jwks`)

Como a biblioteca trata as chaves (conferido): a chave é criada no primeiro uso (primeiro
token ou primeira leitura de `/api/auth/jwks`), é Ed25519, **não vence e não é trocada
sozinha** nesta configuração. Quem assina é a chave mais recente. Não há comando da
biblioteca para trocar: a troca é apagar a linha e deixar nascer outra.

Como o conector trata as chaves (conferido): ele guarda a lista por até 24 horas na
memória. Busca de novo quando chega um token assinado por chave que ele não conhece, desde
que a última busca tenha mais de 30 segundos; ao buscar, troca a lista inteira. Uma chave
apagada continua aceita por ele até essa nova busca. Só o reinício do conector garante o
corte na hora.

A ordem segura:

```bash
sudo systemctl stop conta
sql_conta 'DELETE FROM jwks'
sudo systemctl start conta
curl -fsS http://127.0.0.1:3010/api/auth/jwks   # a chave nova
sudo systemctl restart vade-mecum-mcp           # obrigatório se a chave antiga pode ter vazado
bash /srv/advocacia/advocacia-aberta/implantacao/conferir.sh
```

Com o reinício do conector não há tempo de convivência: a chave antiga deixa de valer na
hora, e os tokens de acesso em uso (de até 1 hora) são renovados pelos programas. Sem o
reinício (troca de rotina, para não tirar o conector do ar), a chave antiga segue aceita
pelo conector até ele buscar a lista de novo, o que acontece no primeiro token novo que
chegar mais de 30 segundos depois da última busca, e no máximo em 24 horas; nesse meio
tempo um token novo que chegue dentro dos 30 segundos é recusado uma vez e passa na
tentativa seguinte.

### Segredo interno (`AA_SEGREDO_INTERNO`, em `/etc/advocacia/interno.env`)

É o que autoriza o conector a entregar a contagem de uso ao serviço de conta. Não tem
relação com sessão nem com token: a troca não desconecta ninguém. Os dois serviços leem o
arquivo na subida, e os dois precisam reiniciar.

```bash
sudo sh -c 'umask 077; echo "AA_SEGREDO_INTERNO=$(head -c 48 /dev/urandom | base64 | tr -d "\n/+=")" > /etc/advocacia/interno.env'
sudo systemctl restart conta                    # cerca de dois segundos
sudo systemctl restart vade-mecum-mcp           # dezenas de segundos fora do ar
bash /srv/advocacia/advocacia-aberta/implantacao/conferir.sh
journalctl -u vade-mecum-mcp -n 20              # sem erro na entrega da contagem de uso
```

Entre um reinício e outro o conector antigo entrega com o segredo antigo e é recusado. Se
a contagem desse intervalo é reenviada depois ou se perde: não conferido.

## Incidente: suspeita de vazamento do banco ou de segredo

Roteiro para a primeira hora. Anote a hora (em UTC) de cada passo enquanto faz.

### 1. Conter

Pare a atualização automática, para nenhum serviço ser reiniciado por ela durante o
trabalho:

```bash
sudo systemctl stop atualizar.timer
while systemctl is-active --quiet atualizar.service; do sleep 1; done
```

**Tirar o login do ar sem derrubar o site.** O site é servido pelo Caddy e não depende do
serviço de conta:

```bash
sudo systemctl stop conta
curl -s -o /dev/null -w '%{http_code}\n' https://conta.advocaciaaberta.org/entrar   # 502
curl -s -o /dev/null -w '%{http_code}\n' https://advocaciaaberta.org/               # 200
```

Com o login parado ninguém entra, conecta nem renova token. Quem já tem um token de acesso
segue usando o conector até ele vencer (no máximo 1 hora). O vigia vai dar um aviso: é o
esperado.

**Fazer o conector recusar tudo.** Se a suspeita alcança os tokens, as chaves de
assinatura ou o próprio conector, pare-o. O site continua no ar:

```bash
sudo systemctl stop vade-mecum-mcp
curl -s -o /dev/null -w '%{http_code}\n' https://mcp.advocaciaaberta.org/health      # 502
```

E confira que ele não voltará aberto. A unidade instalada tem de ter as cinco linhas do
login; se não tiver, a máquina foi montada com o conector aberto, e a montagem sem o
pedido `AA_MCP_ABERTO` o devolve a pedir login:

```bash
grep -c '^Environment=AUTH_' /etc/systemd/system/vade-mecum-mcp.service   # 5
sudo bash /srv/advocacia/advocacia-aberta/implantacao/montar.sh           # só se não deu 5
```

### 2. Preservar, antes de mexer em qualquer coisa

```bash
PASTA=/root/incidente-$(date -u +%Y%m%d-%H%MZ)
sudo install -d -m 700 "$PASTA"
# O banco como está (com os arquivos do WAL; o serviço de conta já está parado, passo 1)
# e as cópias dos últimos dias.
sudo cp -a /var/lib/advocacia-conta "$PASTA/banco"
sudo cp -a /var/backups/advocacia-conta "$PASTA/copias"
# Os registros: serviços (o journal guarda 90 dias) e acesso (Caddy).
sudo journalctl -u conta -u vade-mecum-mcp -u copia-conta -u atualizar -u vigia -u caddy -u ssh \
  --since "-90 days" -o json --no-pager | sudo tee "$PASTA/journal.json" >/dev/null
sudo cp -a /var/log/caddy "$PASTA/caddy"
# O que estava instalado e rodando, e a soma de cada arquivo guardado.
git -C /srv/advocacia/advocacia-aberta rev-parse HEAD | sudo tee "$PASTA/commit-no-ar" >/dev/null
systemctl list-units --no-pager | sudo tee "$PASTA/unidades" >/dev/null
sudo sh -c "cd '$PASTA' && find . -type f ! -name SOMAS -exec sha256sum {} + > SOMAS"
```

A pasta fica só com o root e tem dados pessoais (e-mails das contas): não a copie para
fora sem decisão do responsável. Se a suspeita é de invasão da máquina, tire também uma
imagem do disco, de fora dela, antes de trocar qualquer segredo
(`gcloud compute disks snapshot <disco> --zone=<zona> --snapshot-names=incidente-<data>`).
Os segredos (`/etc/advocacia/*.env`) não entram na pasta: eles vão ser trocados.

### 3. Trocar os segredos

Todos, pela seção "Troca das chaves e segredos", nesta ordem: segredo do cliente do Google,
token do envio de e-mail, segredo interno e, por último, `CONTA_SEGREDO` junto com as
chaves de assinatura, no mesmo passo em que as sessões e os tokens são apagados (a seguir).
Com os serviços parados pela contenção, troque só os arquivos e os segredos nos
provedores; os reinícios de cada roteiro ficam para o passo 4, que sobe tudo de uma vez.
Se a cópia fora da máquina está em uso e a suspeita alcança a máquina, confira no balde que
nada estranho foi criado (a máquina não consegue ler nem apagar o que está lá).

### 4. Invalidar todas as sessões e todos os tokens

Com o serviço de conta parado e o `CONTA_SEGREDO` já trocado no `conta.env`:

```bash
sql_conta 'DELETE FROM session; DELETE FROM oauthAccessToken; DELETE FROM oauthRefreshToken; DELETE FROM verification; DELETE FROM jwks'
sudo systemctl start conta
curl -fsS http://127.0.0.1:3010/api/auth/jwks      # uma chave nova
sudo systemctl restart vade-mecum-mcp              # sem isto, os tokens de acesso antigos valem até 1 hora
bash /srv/advocacia/advocacia-aberta/implantacao/conferir.sh
sudo systemctl start vigia.service                 # sai o aviso de volta ao normal
sudo systemctl start atualizar.timer
```

O que cada linha apagada derruba (conferido na biblioteca): `session`, as sessões de
navegador; `oauthRefreshToken` e `oauthAccessToken`, a conexão de cada assistente (apagar
só `session` **não** desconecta os assistentes); `verification`, os códigos por e-mail e
de autorização em curso; `jwks`, com o reinício do conector, os tokens de acesso já
entregues. Depois disso toda pessoa entra de novo e conecta de novo cada assistente. As
contas, os aceites e a contagem de uso ficam. Os programas registrados (`oauthClient`) e as
autorizações dadas (`oauthConsent`) também ficam; para que cada pessoa veja de novo a tela
de autorização, acrescente `DELETE FROM oauthConsent`. Como cada programa reage se o
registro dele for apagado: não conferido, e por isso `oauthClient` não entra na lista.

Confira: num navegador que estava com a sessão aberta, `https://conta.advocaciaaberta.org/conta`
leva à tela de entrar; um assistente que estava conectado pede login de novo.

### 5. Registrar

No mesmo dia, fora da máquina, por escrito:

- quando a suspeita surgiu, por quem e por qual sinal (aviso do vigia, registro estranho,
  relato de terceiro);
- a hora (UTC) de cada passo deste roteiro e quem o executou;
- o que foi visto: quais registros, de que período, com que endereços de rede e contas, e
  o que **não** foi possível ver (registro que já tinha saído da guarda, por exemplo);
- quais dados podem ter sido alcançados. O banco guarda e-mail, nome (quando o Google
  informa), os aceites, as sessões, os programas conectados e a contagem de uso por conta;
  não guarda senha, token do Google nem o que a pessoa pesquisou;
- quantas contas havia, o que foi trocado e invalidado, e a hora em que o serviço voltou;
- onde está a pasta preservada e a soma (`SOMAS`) dela.

### 6. Comunicação

Este roteiro termina na contenção técnica. Avisar as pessoas titulares dos dados e a
autoridade de proteção de dados, se, quando e como, é decisão do responsável pelo serviço,
com o apoio jurídico que ele escolher, e fica fora deste documento. O registro do passo 5
é o que essa decisão vai precisar.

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
