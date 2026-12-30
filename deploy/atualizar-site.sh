#!/usr/bin/env bash
#
# Publicação automática do site na VM (pull-based, irmão do deploy/atualizar.sh).
#
# O GitHub Actions builda o site e deixa o dist/ na branch `publicado` do repo
# advocacia-aberta-site. Este script busca essa branch e, só quando ela muda,
# troca o conteúdo de /var/www/site e recarrega o Caddy.
#
# Por que a VM não builda: é uma e2-micro (~950 MB de RAM) que já roda o MCP com
# o acervo em memória. Buildar aqui empurraria o serviço para o swap. Aqui só se
# copia arquivo pronto.
#
# O repositório do site é privado, então o acesso usa uma chave de deploy de
# SOMENTE LEITURA, criada nesta máquina (o segredo fica na máquina, não no
# GitHub — mesma fronteira do MCP: nada entra de fora, a VM é que busca).
#
# Config por ambiente:
#   SITE_REPO    espelho local da branch publicada  (default: $HOME/site-publicado)
#   SITE_ORIGEM  URL SSH do repositório do site
#   SITE_BRANCH  branch com o dist/ pronto          (default: publicado)
#   SITE_RAIZ    diretório servido pelo Caddy       (default: /var/www/site)

set -euo pipefail

REPO="${SITE_REPO:-$HOME/site-publicado}"
# Usa o alias `github-site` do ~/.ssh/config, que aponta a chave de deploy
# somente-leitura desta máquina. O host cru (github.com) não tem chave e falha.
ORIGEM="${SITE_ORIGEM:-git@github-site:emidio-trancoso/advocacia-aberta-site.git}"
BRANCH="${SITE_BRANCH:-publicado}"
RAIZ="${SITE_RAIZ:-/var/www/site}"

log() { echo "[site] $*"; }

# Primeira execução: clona o espelho.
if [ ! -d "$REPO/.git" ]; then
  log "clonando $BRANCH em $REPO"
  git clone --quiet --depth 1 --branch "$BRANCH" "$ORIGEM" "$REPO"
fi

cd "$REPO"

# A referência é o que está SERVIDO, não o que está clonado: logo após um clone
# o espelho já nasce no topo da branch, e comparar com ele faria a primeira
# execução concluir que não há nada a publicar. O marcador também detecta um
# /var/www/site mexido à mão.
implantado="$(cat "$RAIZ/.publicado" 2>/dev/null || echo vazio)"

# A branch é reescrita a cada publicação (commit único), então não há
# fast-forward: buscar e alinhar é o comportamento correto para um artefato.
git fetch --quiet --depth 1 origin "$BRANCH"
novo="$(git rev-parse FETCH_HEAD)"

[ "$implantado" = "$novo" ] && exit 0

log "nova publicação: ${implantado:0:8} -> ${novo:0:8}"
git reset --quiet --hard FETCH_HEAD

# Recusa publicar um build vazio ou truncado — melhor manter o site no ar do que
# derrubá-lo por um artefato quebrado.
if [ ! -s "$REPO/index.html" ] || [ ! -d "$REPO/acervo" ]; then
  log "ERRO: artefato sem index.html ou sem /acervo; nada foi trocado." >&2
  exit 1
fi

log "trocando $RAIZ"
# --delete remove o que saiu do site; o .git do espelho nunca vai junto.
rsync -a --delete --exclude '.git' "$REPO"/ "$RAIZ"/

# O marcador vai depois do rsync, senão o --delete o apagaria.
echo "$novo" > "$RAIZ/.publicado"

sudo systemctl reload caddy
log "OK — site publicado em ${novo:0:8}"
