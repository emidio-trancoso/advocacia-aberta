# Deploy do MCP jurídico — Oracle Cloud Always Free (ARM) + Caddy

Coloca o servidor MCP do Vade Mecum no ar, com HTTPS, para ser consumido por **Claude**
(connector remoto) e **Codex/OpenAI** (plugin). O motor é leve (Bun + JSON em memória),
então a VM gratuita da Oracle sobra.

**Você precisa de:** uma conta Oracle Cloud e um **domínio/subdomínio** que você controle
(ex.: `mcp.advocaciaaberta.org`). Custo: US$ 0.

Arquivos deste diretório:

- `Caddyfile` — reverse proxy com HTTPS automático + verificação de domínio da OpenAI.
- `vade-mecum-mcp.service` — unit do systemd que roda o servidor HTTP.

---

## 1. Criar a VM Always Free (ARM Ampere)

No console da Oracle Cloud → **Compute → Instances → Create instance**:

- **Shape:** `VM.Standard.A1.Flex` (Ampere/ARM) — na faixa Always Free (ex.: 1–2 OCPU, 6–12 GB).
- **Image:** Ubuntu 22.04 ou 24.04 (**aarch64/ARM**).
- **SSH:** suba sua chave pública para acessar depois.
- Anote o **IP público** ao final.

> Se aparecer "out of capacity" no ARM gratuito, tente outro Availability Domain ou outra
> região — é comum e temporário.

## 2. Abrir as portas 80 e 443 — nos DOIS lugares (gotcha nº 1)

**a) Security List da VCN** (console Oracle → Networking → VCN → Security Lists → default →
Add Ingress Rules), para cada porta:

- Source `0.0.0.0/0`, IP Protocol `TCP`, Destination Port `80`
- Source `0.0.0.0/0`, IP Protocol `TCP`, Destination Port `443`

**b) iptables da instância** (as imagens Ubuntu da Oracle vêm com netfilter que **derruba**
antes da regra de aceite). Na VM, via SSH:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save     # persiste após reboot (pacote iptables-persistent)
```

> Pular o passo (b) é o erro nº 1: o Let's Encrypt e o cliente não conseguem conectar,
> mesmo com a Security List correta.

## 3. Apontar o DNS

No seu provedor de DNS, crie um registro **A**: `mcp.advocaciaaberta.org` → **IP público da VM**.
Confirme a propagação: `dig +short mcp.advocaciaaberta.org`.

## 4. Instalar o Bun

```bash
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc     # ou reabra o SSH; confirme: bun --version
```

## 5. Colocar o código na VM

O código ainda não está no remoto público. Duas opções:

- **git (recomendado):** publique o branch em um repositório privado e clone:
  ```bash
  git clone <URL-do-repo-privado> ~/advocacia-aberta
  ```
- **scp (sem remoto):** da sua máquina, copie só o motor (é autossuficiente):
  ```bash
  scp -r ferramentas/pesquisa/vade-mecum ubuntu@<IP>:~/advocacia-aberta/ferramentas/pesquisa/
  ```

Depois, instale as dependências:

```bash
cd ~/advocacia-aberta/ferramentas/pesquisa/vade-mecum
bun install
bun run serve:http    # teste rápido: deve logar "ouvindo em :8080/mcp". Ctrl+C para parar.
```

## 6. Rodar como serviço (systemd)

Ajuste `User`/paths no `vade-mecum-mcp.service` se você não usar o usuário `ubuntu` ou
outro diretório. Então:

```bash
sudo cp ~/advocacia-aberta/deploy/vade-mecum-mcp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vade-mecum-mcp
systemctl status vade-mecum-mcp          # deve estar "active (running)"
curl -s http://127.0.0.1:8080/health     # {"status":"ok",...}
```

## 7. Instalar e configurar o Caddy (HTTPS automático)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

# preparar diretórios e instalar o Caddyfile (EDITE o domínio antes)
sudo mkdir -p /var/www/.well-known /var/log/caddy
sudo cp ~/advocacia-aberta/deploy/Caddyfile /etc/caddy/Caddyfile
# (o Caddyfile já vem com mcp.advocaciaaberta.org preenchido)
sudo systemctl restart caddy
```

O Caddy provisiona o certificado TLS sozinho (precisa de 80/443 abertos e DNS apontado).

## 8. Testar de fora

```bash
curl -s https://mcp.advocaciaaberta.org/health         # {"status":"ok",...}
```

Handshake MCP (inicializa e lista as ferramentas):

```bash
curl -s -D- -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -X POST https://mcp.advocaciaaberta.org/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
# guarde o header 'mcp-session-id' e use-o em 'mcp-session-id: <id>' para chamar tools/list e tools/call.
```

## 9. Conectar os agentes

- **Claude:** claude.ai → Settings → Connectors → adicionar connector personalizado por URL
  (`https://mcp.advocaciaaberta.org/mcp`). No Claude Code, `claude mcp add` com essa URL.
- **Codex/OpenAI:** referenciado pelo `.codex-plugin/.mcp.json` do plugin (Fase D do roadmap).

## 10. Verificação de domínio da OpenAI (só na submissão)

Quando o portal pedir, salve o token em `/var/www/.well-known/openai-apps-challenge`:

```bash
echo 'TOKEN_DADO_PELO_PORTAL' | sudo tee /var/www/.well-known/openai-apps-challenge
curl -s https://mcp.advocaciaaberta.org/.well-known/openai-apps-challenge   # deve devolver o token
```

## 11. Medir o uso (site e MCP)

O `Caddyfile` grava um registro de acesso por domínio: `/var/log/caddy/site.log` e
`/var/log/caddy/mcp.log`. Não há serviço externo de analytics — os dados não saem da VM.

**Minimização.** O Caddy mascara o IP antes de escrever (guarda a faixa `/24`, não a
máquina), descarta `Cookie` e `Authorization` e converte em hash os identificadores de
sessão da OpenAI. Dá para medir volume e clientes distintos sem guardar quem é cada um.
Isso é deliberado — ver [SIGILO-E-DADOS.md](../SIGILO-E-DADOS.md).

**Rotação.** Cada arquivo gira aos 10 MiB, mantendo 5 arquivos por até 90 dias. Em uma
e2-micro, isso limita o consumo a algo em torno de 50 MiB por domínio.

Para ler os números:

```bash
scp ferramentas/manutencao/relatorio_acesso.py <vm>:/tmp/
ssh <vm> 'sudo python3 /tmp/relatorio_acesso.py /var/log/caddy/site.log --desde hoje'
ssh <vm> 'sudo python3 /tmp/relatorio_acesso.py /var/log/caddy/mcp.log --desde 24h'
```

O relatório separa robôs e arquivos estáticos do tráfego de interesse, agrupa os clientes
por família (ChatGPT, Codex, Claude Code, navegadores) e mostra páginas, faixas de rede e
distribuição por hora. `--desde` aceita `hoje`, `ontem` ou um número de horas.

Atenção ao ler o log do MCP: uma taxa alta de `400` em `/mcp` costuma ser handshake de
cliente sem sessão estabelecida, não falha do servidor — é o que respondem
`src/http.ts` quando falta `initialize` ou a sessão expirou.

### De onde vêm os visitantes

A origem geográfica é resolvida por um índice local, em `/var/lib/dbip`. Nenhum IP é
enviado a serviço de geolocalização: a consulta acontece na própria VM. Sem o índice, o
relatório simplesmente omite a seção.

Para construir ou atualizar (a base é mensal — vale refazer a cada poucos meses):

```bash
curl -sO https://download.db-ip.com/free/dbip-city-lite-$(date +%Y-%m).csv.gz
scp ferramentas/manutencao/construir_indice_geo.py <vm>:/tmp/
ssh <vm> 'sudo python3 /tmp/construir_indice_geo.py /tmp/dbip-city-lite-*.csv.gz /var/lib/dbip'
```

Resultado: ~2,1 milhões de faixas IPv4 em cerca de 20 MiB. O relatório conta **faixas de
rede, não requisições** — quem pediu 40 páginas continua sendo um ponto de origem.

Como os IPs são mascarados em `/24`, país e estado são confiáveis; cidade não, e por isso
é descartada no índice.

> **Atribuição obrigatória.** A base é o [DB-IP Lite](https://db-ip.com/db/download/ip-to-city-lite),
> sob licença CC BY 4.0. Se algum desses números for publicado (site, post, relatório),
> a atribuição ao DB-IP precisa acompanhar.

### Uso das ferramentas do acervo

O log do proxy enxerga `/mcp`, não o que foi consultado lá dentro. Quem responde isso é a
telemetria do próprio servidor (`src/server.ts`): a cada chamada, uma linha JSON com a
ferramenta usada, se houve resultado e quanto demorou. Sai na saída de erro e o journald
recolhe — **o termo pesquisado nunca é registrado**, porque a consulta de um advogado
revela a matéria e às vezes o caso.

```bash
ssh <vm> 'sudo journalctl -u vade-mecum-mcp --since today -o cat' \
  | python3 ferramentas/manutencao/relatorio_acesso.py -
```

O mesmo script atende os dois formatos: caminho de arquivo para os logs do Caddy, `-` para
a telemetria vinda do journald. A coluna "sem resultado" é a mais útil — ferramenta muito
chamada e que raramente acha algo indica falha de recuperação do acervo, não desinteresse.

## Atualização automática (pull-based)

Depois que uma mudança da base é revisada e **mergeada na main**, a VM se atualiza
sozinha: um timer systemd (`atualizar.timer`) roda `deploy/atualizar.sh` a cada ~10 min,
que faz `git fetch` e, **só quando o motor/dados do Vade Mecum mudam**, aplica o
`git pull` (fast-forward), reinstala dependências se o `bun.lock` mudou, reinicia o
serviço e confere o `/health`. Nada entra na VM de fora e nenhum segredo fica no GitHub;
a promoção continua humana, o timer só publica o que já está na main.

Instalado pelo `bootstrap.sh` (passo 6/6), que também grava uma regra sudoers mínima
(`/etc/sudoers.d/vade-mecum-mcp`) permitindo apenas `systemctl restart vade-mecum-mcp`
sem senha.

- **Ver estado / próxima verificação:** `systemctl list-timers atualizar.timer`
- **Forçar agora:** `sudo systemctl start atualizar.service`
- **Log das atualizações:** `journalctl -u atualizar.service -f`
- **Desligar o automático:** `sudo systemctl disable --now atualizar.timer`

## Manutenção

- **Atualizar à mão (se o automático estiver desligado):** na VM, `git pull` e
  `sudo systemctl restart vade-mecum-mcp`.
- **Logs:** `journalctl -u vade-mecum-mcp -f` (app) e `/var/log/caddy/mcp.log` (proxy).
- **Uso/analytics:** ver seção 11 (`relatorio_acesso.py`).
- **Rate limit:** ajuste `RATE_LIMIT_RPM` no unit do systemd e recarregue.
- **Se o Caddyfile mudar:** valide antes de recarregar —
  `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, depois
  `sudo systemctl reload caddy`. O backup da versão anterior fica em
  `/etc/caddy/Caddyfile.bak`.
