#!/usr/bin/env bash
# Chama a atualização do site se a main ganhou algo que ele mostra desde a última que deu certo.
# Precisa de GH_TOKEN (chave do repositório do site) e SITE. Sai com erro se não conseguir avisar.
set -euo pipefail
[ -n "${GH_TOKEN:-}" ] || { echo "falta a chave SITE_TOKEN" >&2; exit 1; }

desde=$(gh run list -R "$SITE" --workflow atualizar-acervo.yml --status success -L 1 \
  --json createdAt --jq '.[0].createdAt // empty')
if [ -n "$desde" ]; then
  # O checkout da rotina traz um commit só; busca o bastante para alcançar aquela hora.
  git fetch -q --shallow-since="$(date -u -d "$desde - 1 day" +%FT%TZ)" origin main 2>/dev/null \
    || git fetch -q --deepen=100 origin main
  # O commit da borda vem sem o pai e pareceria ter criado todos os arquivos; busca mais um.
  [ "$(git rev-parse --is-shallow-repository)" != true ] || git fetch -q --deepen=1 origin main
  # --first-parent: a junção de um pedido conta pela hora em que entrou na main.
  novos=$(git log origin/main --first-parent --since="$desde" --format='%h %s' -- \
    base-juridica ferramentas/pesquisa/vade-mecum/data ':!base-juridica/verificacoes.json' \
    ':!ferramentas/pesquisa/vade-mecum/data/leis_publicadas.json')  # o site não mostra nenhum dos dois
  [ -n "$novos" ] || { echo "nada novo desde $desde"; exit 0; }
  echo "novo desde $desde:"; echo "$novos"
fi
gh workflow run atualizar-acervo.yml -R "$SITE" --ref main
