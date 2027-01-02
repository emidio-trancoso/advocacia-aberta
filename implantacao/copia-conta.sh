#!/usr/bin/env bash
#
# Cópia de segurança diária do banco das contas (o login do conector).
#
# O serviço de conta segue no ar: quem copia é o ferramentas/conta/src/copia.ts, com o
# `VACUUM INTO` do SQLite, que tira uma cópia inteira e coerente do banco em uso. A cópia
# sai em <destino>/conta-AAAA-MM-DD.sqlite, é aberta e conferida (exame do SQLite e a
# tabela das contas) antes de ganhar esse nome, e só depois as que passaram da guarda são
# apagadas. A máquina não tem o programa `sqlite3`: tudo é feito pelo Bun.
#
# A cópia local fica NA MESMA MÁQUINA: serve para voltar de um banco estragado ou de uma
# mudança ruim, e não serve se o disco ou a máquina se perderem. Para isso existe o envio
# para fora: com AA_COPIA_DESTINO=gs://<balde>/<prefixo>, a cópia do dia, depois de
# conferida, vai para um balde do Cloud Storage. O envio usa o token da conta de serviço da
# própria máquina (servidor de metadados) e um pedido simples com `curl`; nada é instalado.
# Se o envio falha, a rodada termina com erro e a cópia local continua onde está. A guarda
# no balde é regra de ciclo de vida do próprio balde (ver implantacao/README.md): esta
# máquina só cria objeto, não lê nem apaga o que já mandou.
#
# Roda como o usuário do serviço de conta, pelo copia-conta.timer. À mão, na máquina:
#   sudo systemctl start copia-conta.service && journalctl -u copia-conta -n 20
#
# Ambiente (os padrões são os da instalação do montar.sh):
#   CONTA_BANCO       o banco em uso            (padrão: /var/lib/advocacia-conta/conta.sqlite)
#   COPIA_DESTINO     pasta das cópias          (padrão: /var/backups/advocacia-conta)
#   COPIA_GUARDA      dias de cópia guardados   (padrão: 14)
#   COPIA_MARCA       arquivo que diz ao vigia quando saiu a última cópia boa
#                                               (padrão: /var/lib/advocacia-copia/ultima)
#   CONTA_PASTA       pasta do serviço de conta (padrão: /srv/advocacia/advocacia-aberta/ferramentas/conta)
#   BUN               caminho do bun            (padrão: /srv/advocacia/.bun/bin/bun)
#   AA_COPIA_DESTINO  gs://<balde>/<prefixo> para onde a cópia do dia também vai (padrão: vazio, só local)
#   AA_COPIA_METADADOS, AA_COPIA_API  endereços do servidor de metadados e da API do
#                     Cloud Storage; só mudam no ensaio, que usa um servidor falso.
#
# Saídas: 0 cópia feita, conferida e, se pedido, enviada; 1 não há cópia boa de hoje, ou a
# cópia local está boa e o envio para fora falhou (o motivo vai no registro).

set -euo pipefail

export CONTA_BANCO="${CONTA_BANCO:-/var/lib/advocacia-conta/conta.sqlite}"
export COPIA_DESTINO="${COPIA_DESTINO:-/var/backups/advocacia-conta}"
export COPIA_GUARDA="${COPIA_GUARDA:-14}"
COPIA_MARCA="${COPIA_MARCA:-/var/lib/advocacia-copia/ultima}"
CONTA_PASTA="${CONTA_PASTA:-/srv/advocacia/advocacia-aberta/ferramentas/conta}"
BUN="${BUN:-/srv/advocacia/.bun/bin/bun}"
DESTINO_FORA="${AA_COPIA_DESTINO:-}"
METADADOS="${AA_COPIA_METADADOS:-http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token}"
API="${AA_COPIA_API:-https://storage.googleapis.com}"

log() { echo "[copia-conta] $*"; }

# Diz ao vigia (vigia.sh) o dia da última cópia local boa e o que houve com o envio para
# fora. O arquivo não tem dado de conta e é legível por todos. Não conseguir escrevê-lo
# não desfaz a cópia: fica o aviso.
marcar() {  # marcar <dia> <fora: so-local | enviada | falhou>
  local parcial="$COPIA_MARCA.parcial"
  if ! { ( umask 022 && printf 'local=%s\nfora=%s\n' "$1" "$2" > "$parcial" ) && mv -f "$parcial" "$COPIA_MARCA"; } 2>/dev/null; then
    log "aviso: não consegui anotar a cópia em $COPIA_MARCA (quem cria a pasta é o montar.sh); o vigia não vai vê-la."
  fi
}

# Manda um arquivo para gs://<balde>/<prefixo>/<nome>. Devolve 1, com o motivo no registro,
# em qualquer falha. O token não aparece na linha de comando de nenhum processo.
enviar_para_fora() {  # enviar_para_fora <arquivo>
  local arquivo="$1" resto balde prefixo objeto tamanho tmp token codigo
  case "$DESTINO_FORA" in
    gs://?*) resto="${DESTINO_FORA#gs://}" ;;
    *) log "ERRO: AA_COPIA_DESTINO precisa ser gs://<balde>/<prefixo>; veio '$DESTINO_FORA'." >&2; return 1 ;;
  esac
  balde="${resto%%/*}"
  prefixo=""
  case "$resto" in */*) prefixo="${resto#*/}" ;; esac
  prefixo="${prefixo%/}"
  if ! [[ "$balde" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || ! [[ "$prefixo" =~ ^[A-Za-z0-9._/-]*$ ]]; then
    log "ERRO: balde ou prefixo com caractere inesperado em AA_COPIA_DESTINO ('$DESTINO_FORA')." >&2
    return 1
  fi
  # Cada envio tem nome próprio, com a hora: a máquina só tem permissão de criar objeto, e
  # um segundo envio com o mesmo nome pediria permissão de apagar o primeiro.
  objeto="$(basename "$arquivo" .sqlite)-$(date -u +%H%M%SZ).sqlite"
  if [ -n "$prefixo" ]; then objeto="$prefixo/$objeto"; fi
  tamanho="$(wc -c < "$arquivo" | tr -d ' ')"
  tmp="$(mktemp -d)"

  if ! curl -fsS -m 15 --retry 2 -H 'Metadata-Flavor: Google' -o "$tmp/token" "$METADADOS"; then
    log "ERRO: o servidor de metadados não entregou o token da conta de serviço da máquina." >&2
    rm -rf "$tmp"; return 1
  fi
  token="$(sed -n 's/.*"access_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$tmp/token" | head -n 1)"
  rm -f "$tmp/token"
  if [ -z "$token" ]; then
    log "ERRO: a resposta do servidor de metadados não trouxe access_token." >&2
    rm -rf "$tmp"; return 1
  fi

  # O cabeçalho com o token entra pela entrada padrão (`-H @-`), e quem o escreve é o
  # próprio bash. `ifGenerationMatch=0` recusa o envio se o objeto já existir.
  codigo="$(printf 'Authorization: Bearer %s\n' "$token" | curl -sS -m 600 -X POST -H @- \
    -H 'Content-Type: application/x-sqlite3' --data-binary "@$arquivo" -o "$tmp/resposta" -w '%{http_code}' \
    "${API%/}/upload/storage/v1/b/$balde/o?uploadType=media&ifGenerationMatch=0&name=${objeto//\//%2F}")" || codigo="000"
  if [ "$codigo" != "200" ]; then
    log "ERRO: o envio para gs://$balde/$objeto falhou (resposta $codigo). O balde disse: $(head -c 300 "$tmp/resposta" 2>/dev/null | tr '\n' ' ' || true)" >&2
    rm -rf "$tmp"; return 1
  fi
  # O balde diz o tamanho do que recebeu: tem de ser o do arquivo.
  if ! grep -Eq "\"size\"[[:space:]]*:[[:space:]]*\"$tamanho\"" "$tmp/resposta"; then
    log "ERRO: o balde respondeu, mas sem confirmar os $tamanho bytes da cópia em gs://$balde/$objeto." >&2
    rm -rf "$tmp"; return 1
  fi
  rm -rf "$tmp"
  log "ok: cópia enviada para gs://$balde/$objeto ($tamanho bytes)."
}

if [ ! -f "$CONTA_BANCO" ]; then
  log "ERRO: o banco das contas não está em $CONTA_BANCO; nada foi copiado." >&2
  exit 1
fi

# Tudo o que nascer daqui é só do dono: a cópia tem os e-mails e as sessões das contas.
umask 077
if ! mkdir -p "$COPIA_DESTINO" || ! chmod 700 "$COPIA_DESTINO"; then
  log "ERRO: não consegui preparar a pasta $COPIA_DESTINO (quem a cria é o montar.sh)." >&2
  exit 1
fi

cd "$CONTA_PASTA"
saida_da_copia=""
if ! saida_da_copia="$("$BUN" run src/copia.ts)"; then
  [ -n "$saida_da_copia" ] && echo "$saida_da_copia"
  log "ERRO: a cópia de hoje não foi feita. As cópias anteriores continuam em $COPIA_DESTINO." >&2
  exit 1
fi
echo "$saida_da_copia"
arquivo="$(sed -n 's/^\[copia\] ok: //p' <<<"$saida_da_copia" | head -n 1)"
if [ -z "$arquivo" ] || [ ! -s "$arquivo" ]; then
  log "ERRO: a cópia terminou sem dizer que arquivo gravou; nada foi enviado para fora." >&2
  exit 1
fi
dia="$(basename "$arquivo" .sqlite)"
dia="${dia#conta-}"

if [ -z "$DESTINO_FORA" ]; then
  marcar "$dia" so-local
  log "a cópia é só local: AA_COPIA_DESTINO não está definida em /etc/advocacia/copia.env. Se a máquina ou o disco se perderem, as contas se perdem junto."
  exit 0
fi

if ! enviar_para_fora "$arquivo"; then
  marcar "$dia" falhou
  log "ERRO: a cópia local de hoje está boa em $arquivo, mas NÃO foi para fora da máquina." >&2
  exit 1
fi
marcar "$dia" enviada
