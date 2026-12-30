#!/usr/bin/env bash
#
# Atualização automática do MCP jurídico na VM (pull-based).
#
# Checa a main e, quando o motor/dados do Vade Mecum mudam, faz git pull
# (fast-forward), reinstala dependências só se o lockfile mudou, reinicia o
# serviço e confere o healthcheck. Pensado para rodar por systemd timer
# (deploy/atualizar.timer): nada entra na VM de fora, nenhum segredo no GitHub.
#
# Não promove nem altera dados: só publica na VM o que já foi revisado e
# mergeado na main pelo pipeline de atualização da base.
#
# Config por ambiente (defaults pensados para a instalação do bootstrap.sh):
#   MCP_REPO     raiz do repositório na VM        (default: $HOME/advocacia-aberta)
#   MCP_BRANCH   branch publicado                 (default: main)
#   MCP_SERVICE  unit do systemd a reiniciar      (default: vade-mecum-mcp)
#   BUN          caminho do bun                   (default: $HOME/.bun/bin/bun)
#   HEALTH_URL   healthcheck local após restart   (default: http://127.0.0.1:8080/health)

set -euo pipefail

REPO="${MCP_REPO:-$HOME/advocacia-aberta}"
BRANCH="${MCP_BRANCH:-main}"
SERVICE="${MCP_SERVICE:-vade-mecum-mcp}"
BUN="${BUN:-$HOME/.bun/bin/bun}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8080/health}"
VADE_PATH="ferramentas/pesquisa/vade-mecum"

log() { echo "[atualizar] $*"; }

cd "$REPO"

# Só age no branch publicado — nunca puxa por cima de um checkout inesperado.
atual="$(git rev-parse --abbrev-ref HEAD)"
if [ "$atual" != "$BRANCH" ]; then
  log "HEAD em '$atual', esperado '$BRANCH' — nada a fazer."
  exit 0
fi

# Usa FETCH_HEAD (sempre definido pelo fetch) em vez de origin/<branch>, que
# depende de o ref de rastreamento existir na VM.
git fetch --quiet origin "$BRANCH"
local_sha="$(git rev-parse HEAD)"
remoto_sha="$(git rev-parse FETCH_HEAD)"

# Nada novo: sai em silêncio (o timer roda com frequência).
[ "$local_sha" = "$remoto_sha" ] && exit 0

log "$BRANCH avançou: ${local_sha:0:8} -> ${remoto_sha:0:8}"

# O motor/dados do Vade Mecum mudaram entre o que roda e o que vem?
mudou_motor=""
git diff --quiet "$local_sha" "$remoto_sha" -- "$VADE_PATH" || mudou_motor="sim"
mudou_deps=""
git diff --quiet "$local_sha" "$remoto_sha" \
  -- "$VADE_PATH/bun.lock" "$VADE_PATH/package.json" || mudou_deps="sim"

# Fast-forward apenas: se o checkout local divergiu, aborta sem sobrescrever.
if ! git merge --ff-only FETCH_HEAD >/dev/null 2>&1; then
  log "ERRO: não foi fast-forward (checkout local divergiu de origin/$BRANCH)."
  log "      resolva na mão com 'git -C $REPO status' antes do próximo ciclo."
  exit 1
fi

if [ -z "$mudou_motor" ]; then
  log "pull aplicado; motor/dados do Vade Mecum inalterados — sem restart."
  exit 0
fi

if [ -n "$mudou_deps" ]; then
  log "dependências mudaram — bun install"
  ( cd "$VADE_PATH" && "$BUN" install )
fi

log "reiniciando $SERVICE"
sudo systemctl restart "$SERVICE"

# Healthcheck: confirma que o serviço voltou no ar com o dado novo.
for _ in $(seq 1 20); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    log "OK — $SERVICE no ar em ${remoto_sha:0:8}"
    exit 0
  fi
  sleep 1
done

log "ATENÇÃO: $SERVICE não respondeu ao healthcheck após o restart." >&2
exit 1
