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

Se a conferência falha, o clone volta ao commit anterior, o serviço é reiniciado de novo e
o commit que falhou fica anotado em `~/.atualizacao/recusado`: a máquina não tenta de novo
até a `main` avançar. A rodada termina com erro, visível em
`systemctl status atualizar.service` e em `journalctl -u atualizar.service`.

**O `Caddyfile`.** O `/etc/caddy/Caddyfile` da máquina só importa o desta pasta. Quando ele
muda na `main`, o `atualizar.sh` recarrega o Caddy; se o arquivo novo for inválido, o Caddy
recusa e segue com a configuração anterior.

**Unidades, versões e o `montar.sh`.** Não se aplicam sozinhos, porque pedem root. O
`atualizar.sh` avisa no journal quando mudam, e alguém roda o `montar.sh`.

**O site.** O `atualizar-site.sh` busca a branch `publicado` do repositório do site, copia a
versão nova para `/var/www/site/versoes/<commit>` e troca o atalho `/var/www/site/atual`
com um rename. Quem pede uma página recebe a versão antiga inteira ou a nova inteira. A
versão anterior fica guardada ao lado; arquivo que não mudou ocupa o disco uma vez só.
Publicação sem `index.html` ou sem `/acervo` é recusada, e o site no ar não muda.

## Conferir

```bash
bash implantacao/conferir.sh                                   # na máquina
bash implantacao/conferir.sh https://mcp.advocaciaaberta.org   # de fora
```

Sai com 0 quando a busca devolve súmula. A busca de conferência entra na contagem diária
de uso como qualquer outra, com a origem `127.0.0.0/24` quando roda na máquina.

## O que a máquina registra

O `Caddyfile` grava o registro de acesso com o endereço sem a última parte, sem o corpo
da requisição e com o identificador da OpenAI resumido; os arquivos saem em até 90 dias.
O servidor do MCP grava no journal a soma diária de uso, também limitada a 90 dias. A
descrição completa, para quem usa, está em <https://advocaciaaberta.org/privacidade>.

O relatório de uso (`ferramentas/manutencao/relatorio_acesso.py`) lê os dois. A origem
geográfica vem de um índice local em `/var/lib/dbip`, que o `montar.sh` monta quando
recebe `AA_GEO=sim`. A base é o [DB-IP Lite](https://db-ip.com/db/download/ip-to-city-lite),
licença CC BY 4.0: quem publicar número com geografia cita a fonte.
