#!/usr/bin/env bash
#
# Leva à máquina o que entrou na main, e volta atrás sozinho quando a versão nova não atende.
#
# A máquina é que busca: nada entra de fora e nenhum segredo fica no GitHub. A cada
# rodada (atualizar.timer, 10 min) o script olha a main. Quando o motor ou os dados do
# Vade Mecum mudaram, ele avança o clone, reinstala as dependências se o lockfile mudou,
# reinicia o serviço e roda o implantacao/conferir.sh, que espera o /health e faz uma
# busca real. Se qualquer passo depois do avanço falha (o Caddy recusa o Caddyfile, a
# instalação quebra, o serviço não reinicia, a conferência não passa), o clone volta ao
# commit anterior, o serviço é reiniciado de novo e o commit que falhou fica recusado até
# a main avançar.
#
# O script só avança um clone limpo e que esteja atrás da main: arquivo versionado
# alterado na máquina, ou commit feito nela, param a rodada sem tocar em nada.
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
# Saídas: 0 sem novidade ou atualizado; 1 voltou atrás, ou o clone está sujo ou divergiu;
#         2 a volta não se completou: o serviço precisa de alguém.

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
  # Cada passo devolve o próprio erro: dentro de um `if` o bash não para sozinho, e um
  # reinício que falhou seria seguido pela conferência do processo antigo.
  sudo systemctl restart "$SERVICE" || return 1
  "$REPO/$PASTA/conferir.sh" "$BASE" "$ESPERA" || return 1
}

reiniciar_conta() {
  # O conector e o serviço de conta andam juntos: o conector novo entrega a contagem de uso
  # a uma rota que o serviço de conta antigo não tem. Por isso o serviço de conta reinicia
  # aqui, logo depois do conector. Se a máquina ainda não dá essa permissão (montar.sh
  # antigo) ou o serviço não voltar, fica o aviso: nada do que já funcionava depende disto.
  if ( cd "$REPO/ferramentas/conta" && "$BUN" install --frozen-lockfile ) >/dev/null 2>&1 \
    && sudo -n systemctl restart conta 2>/dev/null; then
    local i
    for i in $(seq 1 30); do
      if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3010/saude; then
        log "serviço de conta reiniciado com o código novo."
        return 0
      fi
      sleep 1
    done
    log "ERRO: o serviço de conta foi reiniciado e não respondeu em 30 s. Veja: journalctl -u conta -n 50" >&2
    return 0
  fi
  log "ATENÇÃO: o serviço de conta (ferramentas/conta) mudou e não pôde ser reiniciado daqui. Só vale depois de: sudo bash $REPO/$PASTA/montar.sh"
}

# O que mudou entre o commit no ar e o da main. Preenchidas em principal().
local_sha="" remoto_sha=""
mudou_motor="" mudou_deps="" mudou_caddy="" mudou_unidades="" mudou_conta=""

# Põe a versão nova para atender. Devolve 1 na primeira coisa que falhar.
aplicar() {
  if [ -n "$mudou_caddy" ]; then
    # O reload valida antes de aplicar: com Caddyfile inválido o Caddy segue na
    # configuração anterior, e o commit é recusado para o arquivo ruim não ficar no disco.
    if ! sudo systemctl reload caddy; then
      log "ATENÇÃO: o Caddy recusou o Caddyfile de ${remoto_sha:0:8}." >&2
      return 1
    fi
    log "Caddyfile novo aplicado"
  fi
  [ -n "$mudou_motor" ] || return 0
  if [ -n "$mudou_deps" ]; then
    log "dependências mudaram: bun install --frozen-lockfile"
    if ! instalar_dependencias; then
      log "ATENÇÃO: a instalação das dependências de ${remoto_sha:0:8} falhou." >&2
      return 1
    fi
  fi
  log "reiniciando $SERVICE"
  if ! reiniciar_e_conferir; then
    log "ATENÇÃO: ${remoto_sha:0:8} não passou na conferência." >&2
    return 1
  fi
}

# Volta ao commit que estava no ar. Devolve 1 só quando a volta inteira deu certo; qualquer
# passo que falhe é anotado e a saída é 2, porque a máquina ficou num estado que alguém
# precisa olhar. Se o clone não volta, nada mais é mexido: recarregar ou reiniciar a
# partir dele seria pôr no ar justamente a versão recusada.
voltar() {
  local completa="sim"
  if ! { mkdir -p "$ESTADO" && echo "$remoto_sha" > "$ESTADO/recusado"; }; then
    log "ATENÇÃO: não consegui anotar a recusa em $ESTADO/recusado; a próxima rodada tenta ${remoto_sha:0:8} de novo." >&2
    completa=""
  fi
  if ! git reset --quiet --hard "$local_sha"; then
    log "ERRO: o clone não voltou para ${local_sha:0:8}. Nada mais foi mexido; o serviço precisa de alguém agora." >&2
    return 2
  fi
  if [ -n "$mudou_caddy" ]; then
    # O Caddyfile voltou junto com o clone: o Caddy relê o anterior.
    if ! sudo systemctl reload caddy; then
      log "ATENÇÃO: o Caddy não recarregou o Caddyfile anterior." >&2
      completa=""
    fi
  fi
  if [ -n "$mudou_motor" ]; then
    if [ -n "$mudou_deps" ] && ! instalar_dependencias; then
      log "ATENÇÃO: a instalação das dependências de ${local_sha:0:8} falhou." >&2
      completa=""
    fi
    reiniciar_e_conferir || completa=""
  fi
  if [ -z "$completa" ]; then
    log "ERRO: a volta para ${local_sha:0:8} não se completou. O serviço precisa de alguém agora." >&2
    return 2
  fi
  if [ -n "$mudou_motor" ]; then
    log "voltou: $SERVICE atende em ${local_sha:0:8}. ${remoto_sha:0:8} fica recusado até a $BRANCH avançar." >&2
  else
    log "voltou: clone em ${local_sha:0:8}, sem reinício do $SERVICE. ${remoto_sha:0:8} fica recusado até a $BRANCH avançar." >&2
  fi
  return 1
}

# O corpo fica numa função para o bash ler o arquivo inteiro antes de executar: o
# próprio script pode ser trocado pelo avanço do clone no meio da rodada.
principal() {
  cd "$REPO"

  # Uma rodada por vez: a do timer e uma chamada à mão não se atropelam.
  mkdir -p "$ESTADO"
  if command -v flock >/dev/null 2>&1; then
    exec 9> "$ESTADO/trava"
    if ! flock -n 9; then
      log "outra rodada em andamento: nada a fazer."
      exit 0
    fi
  fi

  # Só age na branch publicada; nunca avança por cima de um checkout inesperado.
  local atual
  atual="$(git rev-parse --abbrev-ref HEAD)"
  if [ "$atual" != "$BRANCH" ]; then
    log "HEAD em '$atual', esperado '$BRANCH': nada a fazer."
    exit 0
  fi

  git fetch --quiet origin "$BRANCH"
  local_sha="$(git rev-parse HEAD)"
  remoto_sha="$(git rev-parse FETCH_HEAD)"

  # Nada novo: sai em silêncio (o timer roda a cada 10 minutos).
  [ "$local_sha" = "$remoto_sha" ] && exit 0

  # Commit que já falhou na conferência não é tentado de novo.
  if [ "$(cat "$ESTADO/recusado" 2>/dev/null || true)" = "$remoto_sha" ]; then
    exit 0
  fi

  # Só avança clone limpo: a volta atrás usa `git reset --hard`, que apagaria uma
  # alteração feita à mão num arquivo versionado. Arquivo não versionado não conta.
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    log "ERRO: há arquivo versionado alterado no clone; nada foi feito." >&2
    log "      veja 'git -C $REPO status' antes da próxima rodada." >&2
    exit 1
  fi
  # E só avança clone que está atrás da main: commit local, ou história reescrita, param aqui.
  if ! git merge-base --is-ancestor "$local_sha" "$remoto_sha"; then
    log "ERRO: o clone (${local_sha:0:8}) não é ancestral de origin/$BRANCH (${remoto_sha:0:8}); nada foi feito." >&2
    exit 1
  fi

  log "$BRANCH avançou: ${local_sha:0:8} -> ${remoto_sha:0:8}"

  git diff --quiet "$local_sha" "$remoto_sha" -- "$VADE_PATH" || mudou_motor="sim"
  git diff --quiet "$local_sha" "$remoto_sha" -- "$VADE_PATH/bun.lock" "$VADE_PATH/package.json" || mudou_deps="sim"
  git diff --quiet "$local_sha" "$remoto_sha" -- "$PASTA/Caddyfile" || mudou_caddy="sim"
  # Os curingas vão entre aspas: quem os resolve é o git, nos dois commits, e não o shell.
  git diff --quiet "$local_sha" "$remoto_sha" -- "$PASTA/*.service" "$PASTA/*.timer" \
    "$PASTA/journald-retencao.conf" "$PASTA/versoes.env" "$PASTA/montar.sh" || mudou_unidades="sim"
  # O serviço de conta (login) é reiniciado no fim, se o código dele mudou (ver reiniciar_conta).
  git diff --quiet "$local_sha" "$remoto_sha" -- "ferramentas/conta" || mudou_conta="sim"

  if ! git merge --ff-only FETCH_HEAD >/dev/null 2>&1; then
    log "ERRO: o clone não avança direto para origin/$BRANCH (arquivo não versionado no caminho?)." >&2
    log "      veja 'git -C $REPO status' antes da próxima rodada." >&2
    exit 1
  fi
  # A ponta da branch já não é o commit recusado: a anotação perde o sentido.
  rm -f "$ESTADO/recusado"

  if [ -n "$mudou_unidades" ]; then
    log "ATENÇÃO: unidades, versões ou o montar.sh mudaram. Só valem depois de: sudo bash $REPO/$PASTA/montar.sh"
  fi

  if aplicar; then
    if [ -n "$mudou_conta" ]; then reiniciar_conta; fi
    if [ -n "$mudou_motor" ]; then
      log "OK: $SERVICE atende em ${remoto_sha:0:8}"
    else
      log "clone avançou; motor e dados do Vade Mecum inalterados, sem reinício."
    fi
    exit 0
  fi

  log "voltando para ${local_sha:0:8}." >&2
  local saida=0
  voltar || saida=$?
  exit "$saida"
}

principal "$@"
