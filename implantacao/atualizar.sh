#!/usr/bin/env bash
#
# Leva à máquina o que entrou na main, e volta atrás sozinho quando a versão nova não atende.
#
# A máquina é que busca: nada entra de fora e nenhum segredo fica no GitHub. A cada
# rodada (atualizar.timer, 10 min) o script olha a main. Quando o motor ou os dados do
# Vade Mecum mudaram, ele avança o clone, reinstala as dependências se o lockfile mudou,
# reinicia o serviço e roda o implantacao/conferir.sh, que espera o /health e faz uma
# busca real. Se a conferência falha, o clone volta ao commit anterior, o serviço é
# reiniciado de novo e o commit que falhou fica recusado até a main avançar.
#
# Ambiente (os padrões são os da instalação do montar.sh):
#   MCP_REPO     raiz do repositório na máquina   (padrão: $HOME/advocacia-aberta)
#   MCP_BRANCH   branch publicada                 (padrão: main)
#   MCP_SERVICE  unidade do systemd               (padrão: vade-mecum-mcp)
#   BUN          caminho do bun                   (padrão: $HOME/.bun/bin/bun)
#   MCP_BASE     endereço local do serviço        (padrão: http://127.0.0.1:8080)
#   MCP_ESPERA   segundos de espera pelo /health  (padrão: 120)
#   MCP_ESTADO   onde fica o commit recusado      (padrão: $HOME/.atualizacao)
#
# Saídas: 0 sem novidade ou atualizado; 1 voltou atrás, ou o clone divergiu;
#         2 nem a versão anterior respondeu.

set -euo pipefail

REPO="${MCP_REPO:-$HOME/advocacia-aberta}"
BRANCH="${MCP_BRANCH:-main}"
SERVICE="${MCP_SERVICE:-vade-mecum-mcp}"
BUN="${BUN:-$HOME/.bun/bin/bun}"
BASE="${MCP_BASE:-http://127.0.0.1:8080}"
ESPERA="${MCP_ESPERA:-120}"
ESTADO="${MCP_ESTADO:-$HOME/.atualizacao}"
VADE_PATH="ferramentas/pesquisa/vade-mecum"
PASTA="implantacao"

log() { echo "[atualizar] $*"; }

instalar_dependencias() {
  # --frozen-lockfile instala o que o bun.lock diz e falha se ele estiver desatualizado,
  # sem reescrevê-lo. O clone continua limpo, e o próximo avanço não esbarra nele.
  ( cd "$REPO/$VADE_PATH" && "$BUN" install --frozen-lockfile )
}

reiniciar_e_conferir() {
  sudo systemctl restart "$SERVICE"
  "$REPO/$PASTA/conferir.sh" "$BASE" "$ESPERA"
}

# O corpo fica numa função para o bash ler o arquivo inteiro antes de executar: o
# próprio script pode ser trocado pelo avanço do clone no meio da rodada.
principal() {
  cd "$REPO"

  # Só age na branch publicada; nunca avança por cima de um checkout inesperado.
  local atual
  atual="$(git rev-parse --abbrev-ref HEAD)"
  if [ "$atual" != "$BRANCH" ]; then
    log "HEAD em '$atual', esperado '$BRANCH': nada a fazer."
    exit 0
  fi

  git fetch --quiet origin "$BRANCH"
  local local_sha remoto_sha
  local_sha="$(git rev-parse HEAD)"
  remoto_sha="$(git rev-parse FETCH_HEAD)"

  # Nada novo: sai em silêncio (o timer roda a cada 10 minutos).
  [ "$local_sha" = "$remoto_sha" ] && exit 0

  # Commit que já falhou na conferência não é tentado de novo.
  if [ "$(cat "$ESTADO/recusado" 2>/dev/null || true)" = "$remoto_sha" ]; then
    exit 0
  fi

  log "$BRANCH avançou: ${local_sha:0:8} -> ${remoto_sha:0:8}"

  local mudou_motor="" mudou_deps="" mudou_caddy="" mudou_unidades=""
  git diff --quiet "$local_sha" "$remoto_sha" -- "$VADE_PATH" || mudou_motor="sim"
  git diff --quiet "$local_sha" "$remoto_sha" -- "$VADE_PATH/bun.lock" "$VADE_PATH/package.json" || mudou_deps="sim"
  git diff --quiet "$local_sha" "$remoto_sha" -- "$PASTA/Caddyfile" || mudou_caddy="sim"
  # Os curingas vão entre aspas: quem os resolve é o git, nos dois commits, e não o shell.
  git diff --quiet "$local_sha" "$remoto_sha" -- "$PASTA/*.service" "$PASTA/*.timer" \
    "$PASTA/journald-retencao.conf" "$PASTA/versoes.env" "$PASTA/montar.sh" || mudou_unidades="sim"

  # Só avanço direto: se o clone local divergiu, para sem sobrescrever nada.
  if ! git merge --ff-only FETCH_HEAD >/dev/null 2>&1; then
    log "ERRO: o clone não avança direto para origin/$BRANCH (arquivo alterado ou commit local)."
    log "      veja 'git -C $REPO status' antes da próxima rodada."
    exit 1
  fi
  # A ponta da branch já não é o commit recusado: a anotação perde o sentido.
  rm -f "$ESTADO/recusado"

  if [ -n "$mudou_unidades" ]; then
    log "ATENÇÃO: unidades, versões ou o montar.sh mudaram. Só valem depois de: sudo bash $REPO/$PASTA/montar.sh"
  fi

  if [ -n "$mudou_caddy" ]; then
    # O reload valida antes de aplicar: Caddyfile inválido deixa o Caddy na configuração anterior.
    if sudo systemctl reload caddy; then
      log "Caddyfile novo aplicado"
    else
      log "ATENÇÃO: o Caddy recusou o Caddyfile novo e segue com o anterior." >&2
    fi
  fi

  if [ -z "$mudou_motor" ]; then
    log "clone avançou; motor e dados do Vade Mecum inalterados, sem reinício."
    exit 0
  fi

  if [ -n "$mudou_deps" ]; then
    log "dependências mudaram: bun install --frozen-lockfile"
    instalar_dependencias
  fi

  log "reiniciando $SERVICE"
  if reiniciar_e_conferir; then
    log "OK: $SERVICE atende em ${remoto_sha:0:8}"
    exit 0
  fi

  # A versão nova não atende: volta ao commit que estava no ar.
  log "ATENÇÃO: ${remoto_sha:0:8} não passou na conferência; voltando para ${local_sha:0:8}." >&2
  mkdir -p "$ESTADO"
  echo "$remoto_sha" > "$ESTADO/recusado"
  git reset --quiet --hard "$local_sha"
  if [ -n "$mudou_caddy" ]; then
    # O Caddyfile voltou junto com o clone: o Caddy relê o anterior.
    sudo systemctl reload caddy || log "ATENÇÃO: o Caddy não recarregou o Caddyfile anterior." >&2
  fi
  if [ -n "$mudou_deps" ]; then
    instalar_dependencias
  fi
  if reiniciar_e_conferir; then
    log "voltou: $SERVICE atende em ${local_sha:0:8}. ${remoto_sha:0:8} fica recusado até a $BRANCH avançar." >&2
    exit 1
  fi
  log "ERRO: nem ${local_sha:0:8} respondeu depois da volta. O serviço precisa de alguém agora." >&2
  exit 2
}

principal "$@"
