#!/usr/bin/env bash
#
# Publica o site na máquina, trocando a versão inteira de uma vez.
#
# O GitHub Actions constrói o site e deixa o resultado na branch `publicado` do
# repositório do site. Este script busca essa branch e, só quando ela muda, copia a
# versão nova para uma pasta ao lado da que está no ar e troca o atalho `atual` com um
# rename, que é atômico: quem pede uma página recebe a versão antiga inteira ou a nova
# inteira, nunca metade de cada. O Caddy não é recarregado.
#
# A máquina não constrói o site: só copia arquivo pronto. O repositório do site é
# privado, e o acesso usa uma chave de leitura criada nesta máquina (montar.sh).
#
# Ambiente:
#   SITE_REPO    espelho local da branch publicada  (padrão: $HOME/site-publicado)
#   SITE_ORIGEM  endereço SSH do repositório do site
#   SITE_BRANCH  branch com o site pronto           (padrão: publicado)
#   SITE_RAIZ    pasta com `versoes/` e `atual`     (padrão: /var/www/site)
#   SITE_GUARDA  quantas versões antigas ficam      (padrão: 1, a anterior)

set -euo pipefail

REPO="${SITE_REPO:-$HOME/site-publicado}"
# `github-site` é o apelido do ~/.ssh/config que aponta a chave de leitura desta máquina.
ORIGEM="${SITE_ORIGEM:-git@github-site:emidio-trancoso/advocacia-aberta-site.git}"
BRANCH="${SITE_BRANCH:-publicado}"
RAIZ="${SITE_RAIZ:-/var/www/site}"
GUARDA="${SITE_GUARDA:-1}"
VERSOES="$RAIZ/versoes"
ATALHO="$RAIZ/atual"

log() { echo "[site] $*"; }

principal() {
  # Uma publicação por vez: a do timer e uma chamada à mão não se atropelam.
  mkdir -p "$VERSOES"
  if command -v flock >/dev/null 2>&1; then
    exec 9> "$RAIZ/.trava"
    if ! flock -n 9; then
      log "outra publicação em andamento: nada a fazer."
      exit 0
    fi
  fi

  if [ ! -d "$REPO/.git" ]; then
    log "clonando $BRANCH em $REPO"
    git clone --quiet --depth 1 --branch "$BRANCH" "$ORIGEM" "$REPO"
  fi
  cd "$REPO"

  # A referência é o que está servido, não o que está clonado: o nome da pasta para
  # onde o atalho aponta é o commit publicado. Nada disso fica dentro da pasta servida.
  local servido="vazio"
  if [ -L "$ATALHO" ]; then
    servido="$(basename "$(readlink "$ATALHO")")"
  fi

  # A branch é reescrita a cada publicação (commit único): buscar e alinhar é o certo.
  git fetch --quiet --depth 1 origin "$BRANCH"
  local novo
  novo="$(git rev-parse FETCH_HEAD)"

  [ "$servido" = "$novo" ] && exit 0

  log "nova publicação: ${servido:0:8} -> ${novo:0:8}"
  git reset --quiet --hard FETCH_HEAD

  # Recusa publicar um site vazio ou truncado: melhor manter o que está no ar. A
  # conferência é rasa de propósito (a capa inteira e a página do acervo); quem garante
  # o conteúdo é a construção do site, no repositório dele.
  if ! grep -qi '</html>' "$REPO/index.html" 2>/dev/null || [ ! -s "$REPO/acervo/index.html" ]; then
    log "ERRO: a publicação veio sem a capa inteira ou sem a página do acervo; nada foi trocado." >&2
    exit 1
  fi

  local destino="$VERSOES/$novo"
  rm -rf "$destino.parcial"
  # --link-dest: arquivo igual ao da versão no ar vira um segundo nome para o mesmo
  # conteúdo, sem ocupar disco de novo. --checksum: "igual" se decide pelo conteúdo. A
  # comparação padrão do rsync, por tamanho e hora, reaproveitaria a página antiga quando
  # a nova tem o mesmo tamanho e foi gravada no mesmo segundo.
  local ligar=()
  if [ -d "$VERSOES/$servido" ]; then
    ligar=(--link-dest="$VERSOES/$servido")
  fi
  rsync -a --checksum --delete --exclude '.git' ${ligar[@]+"${ligar[@]}"} "$REPO"/ "$destino.parcial"/
  rm -rf "$destino"
  mv "$destino.parcial" "$destino"

  # A troca: um atalho novo, renomeado por cima do antigo (rename(2), atômico).
  rm -f "$ATALHO.novo"
  ln -s "versoes/$novo" "$ATALHO.novo"
  python3 -c 'import os, sys; os.replace(sys.argv[1], sys.argv[2])' "$ATALHO.novo" "$ATALHO"
  log "OK: site publicado em ${novo:0:8}"

  # Limpeza: ficam a versão no ar e as $GUARDA anteriores mais recentes. O que está no
  # ar é lido de novo do atalho, para a limpeza nunca apagar a pasta servida.
  local i=0 pasta no_ar
  no_ar="$(basename "$(readlink "$ATALHO")")"
  while IFS= read -r pasta; do
    case "$pasta" in
      "$novo" | "$no_ar" | *.parcial | '') continue ;;
    esac
    i=$((i + 1))
    if [ "$i" -gt "$GUARDA" ]; then
      rm -rf "${VERSOES:?}/$pasta"
      log "versão antiga removida: ${pasta:0:8}"
    fi
  done < <(ls -1t "$VERSOES")

  # A branch publicada é um commit único, reescrito a cada vez: o espelho local guardaria
  # todas as publicações antigas. Solta o que já não é a publicação corrente.
  git reflog expire --expire=now --all 2>/dev/null || true
  git gc --quiet --prune=now 2>/dev/null || log "aviso: a limpeza do espelho local falhou; tenta de novo na próxima publicação."
}

principal "$@"
