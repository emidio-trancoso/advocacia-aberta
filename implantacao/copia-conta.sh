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
# A cópia fica NA MESMA MÁQUINA. Ela serve para voltar de um banco estragado ou de uma
# mudança ruim; não serve se o disco ou a máquina se perderem. Cópia fora da máquina ainda
# não existe (ver implantacao/README.md).
#
# Roda como o usuário do serviço, pelo copia-conta.timer. À mão, na máquina:
#   sudo systemctl start copia-conta.service && journalctl -u copia-conta -n 20
#
# Ambiente (os padrões são os da instalação do montar.sh):
#   CONTA_BANCO    o banco em uso            (padrão: /var/lib/advocacia-conta/conta.sqlite)
#   COPIA_DESTINO  pasta das cópias          (padrão: /var/backups/advocacia-conta)
#   COPIA_GUARDA   dias de cópia guardados   (padrão: 14)
#   CONTA_PASTA    pasta do serviço de conta (padrão: $HOME/advocacia-aberta/ferramentas/conta)
#   BUN            caminho do bun            (padrão: $HOME/.bun/bin/bun)
#
# Saídas: 0 cópia feita e conferida; 1 não há cópia boa de hoje (o motivo vai no registro).

set -euo pipefail

export CONTA_BANCO="${CONTA_BANCO:-/var/lib/advocacia-conta/conta.sqlite}"
export COPIA_DESTINO="${COPIA_DESTINO:-/var/backups/advocacia-conta}"
export COPIA_GUARDA="${COPIA_GUARDA:-14}"
CONTA_PASTA="${CONTA_PASTA:-$HOME/advocacia-aberta/ferramentas/conta}"
BUN="${BUN:-$HOME/.bun/bin/bun}"

log() { echo "[copia-conta] $*"; }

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
if ! "$BUN" run src/copia.ts; then
  log "ERRO: a cópia de hoje não foi feita. As cópias anteriores continuam em $COPIA_DESTINO." >&2
  exit 1
fi
