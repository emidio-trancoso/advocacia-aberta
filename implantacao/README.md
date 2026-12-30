# Implantação

O que monta e mantém a máquina que serve `mcp.advocaciaaberta.org` e `advocaciaaberta.org`.
Uma Ubuntu limpa vira a máquina de produção com um comando, e tudo o que ela roda está
nesta pasta. Nenhum segredo mora aqui.

| Arquivo | O que faz |
|---|---|
| `montar.sh` | Monta a máquina do zero: pacotes, usuário do serviço, Bun na versão fixada, serviço do MCP, Caddy, guarda do journal, chave de leitura do site e os dois timers. Pode rodar de novo; só reinicia o que mudou |
| `Caddyfile` | HTTPS automático, o MCP atrás de proxy, o site estático e o registro de acesso com o endereço incompleto |
| `vade-mecum-mcp.service` | O servidor do MCP, atendendo só a própria máquina |
| `atualizar.sh`, `.service`, `.timer` | A cada 10 minutos, leva à máquina o que entrou na `main`; se a versão nova não atende, volta à anterior |
| `atualizar-site.sh`, `.service`, `.timer` | A cada 15 minutos, publica o site novo, trocando a versão inteira de uma vez |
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

**Unidades, versões e o `montar.sh`.** Não se aplicam sozinhos, porque pedem root. O
`atualizar.sh` avisa no journal quando mudam, e alguém roda o `montar.sh`.

**O site.** O `atualizar-site.sh` busca a branch `publicado` do repositório do site, copia a
versão nova para `/var/www/site/versoes/<commit>` e troca o atalho `/var/www/site/atual`
com um rename. Quem pede uma página recebe a versão antiga inteira ou a nova inteira. A
versão anterior fica guardada ao lado; arquivo que não mudou ocupa o disco uma vez só.
Publicação com a capa cortada ou sem a página do acervo é recusada, e o site no ar não
muda. A conferência é rasa: quem garante o conteúdo é a construção, no repositório do site.

## Quem pode o quê na máquina

O usuário `advocacia` é dono do clone e roda os dois timers. De root ele tem duas
permissões, sem senha: reiniciar o serviço do MCP e recarregar o Caddy. Como o `Caddyfile`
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
