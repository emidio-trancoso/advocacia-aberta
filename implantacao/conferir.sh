#!/usr/bin/env bash
#
# Confere se o MCP atende de verdade: espera o /health e faz uma busca real pelo
# protocolo (initialize, tools/call, DELETE). Não muda nada na máquina.
#
# Uso:  conferir.sh [endereço] [espera em segundos]
#   conferir.sh                                   a própria máquina, até 120 s
#   conferir.sh https://mcp.advocaciaaberta.org   de fora
#
# Com AA_RESOLVER="nome:443:IP" no ambiente, as requisições vão para esse IP sem passar
# pelo DNS (é o --resolve do curl). O conferir-de-fora.sh usa isso na virada.
#
# Sai com 0 quando a busca devolve resultado, e com 1 no primeiro passo que falhar.
# A busca de conferência entra na contagem diária de uso como qualquer outra.

set -uo pipefail

BASE="${1:-http://127.0.0.1:8080}"
ESPERA="${2:-120}"
URL="${BASE%/}/mcp"

log() { echo "[conferir] $*"; }

RESOLVER=()
# Com o IP fixado, nenhum proxy do ambiente entra no caminho: com proxy, o curl ignoraria o IP.
[ -n "${AA_RESOLVER:-}" ] && RESOLVER=(--resolve "$AA_RESOLVER" --noproxy '*')
# Todo pedido passa por aqui. A expansão com "+" aguenta a lista vazia no bash 3.2 do macOS.
pedir() { curl ${RESOLVER[@]+"${RESOLVER[@]}"} "$@"; }

# 1. /health. O processo leva dezenas de segundos para carregar o acervo; por isso a espera.
inicio="$(date +%s)"
until pedir -fsS -m 5 "${BASE%/}/health" >/dev/null 2>&1; do
  if [ $(( $(date +%s) - inicio )) -ge "$ESPERA" ]; then
    log "FALHA: /health não respondeu em ${ESPERA}s"
    exit 1
  fi
  sleep 1
done
log "/health respondeu em $(( $(date +%s) - inicio ))s"

# 2. Uma busca real. Súmula sobre depositário infiel existe no STJ e no STF desde 2009.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
H=(-H 'content-type: application/json' -H 'accept: application/json, text/event-stream')

if ! pedir -sS -m 30 -D "$tmp/cabecalhos" -o "$tmp/corpo" "${H[@]}" -X POST "$URL" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"conferencia-da-maquina","version":"1"}}}'; then
  log "FALHA: o initialize não completou"
  exit 1
fi
# Com login na conexão, o initialize sem token é recusado com 401 e o endereço do documento
# que diz onde entrar. Esta conferência não tem conta: o sinal de saúde passa a ser o
# pedido de login bem formado, o documento do recurso no ar e o emissor respondendo.
if head -1 "$tmp/cabecalhos" | grep -q ' 401'; then
  documento="$(grep -i '^www-authenticate:' "$tmp/cabecalhos" | sed -n 's/.*resource_metadata="\([^"]*\)".*/\1/p' | tr -d '\r')"
  if [ -z "$documento" ]; then
    log "FALHA: o MCP respondeu 401 sem dizer onde entrar (WWW-Authenticate sem resource_metadata)"
    exit 1
  fi
  # O documento é servido pelo próprio MCP: pede-se a ele, no endereço que está sendo conferido.
  caminho="/${documento#*://*/}"
  if ! pedir -fsS -m 10 -o "$tmp/recurso" "${BASE%/}$caminho"; then
    log "FALHA: o documento do recurso não respondeu em $caminho"
    exit 1
  fi
  if ! grep -q '"authorization_servers"' "$tmp/recurso"; then
    log "FALHA: o documento do recurso não aponta o serviço de login"
    exit 1
  fi
  # O serviço de conta roda nesta máquina. Conferindo de fora, este passo é pulado.
  case "$BASE" in
    http://127.0.0.1:*|http://localhost:*)
      if ! curl -fsS -m 10 -o /dev/null "http://127.0.0.1:${AA_PORTA_CONTA:-3010}/saude"; then
        log "FALHA: o MCP pede login, mas o serviço de conta não responde na porta ${AA_PORTA_CONTA:-3010}"
        exit 1
      fi
      ;;
  esac
  log "OK: o MCP pede login na conexão e o serviço de conta responde (busca não conferida: exige conta)"
  exit 0
fi

sessao="$(grep -i '^mcp-session-id:' "$tmp/cabecalhos" | awk '{print $2}' | tr -d '\r')"
if [ -z "$sessao" ]; then
  log "FALHA: o initialize não devolveu sessão"
  exit 1
fi

pedir -sS -m 10 -o /dev/null "${H[@]}" -H "mcp-session-id: $sessao" -X POST "$URL" \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' || true

codigo="$(pedir -sS -m 60 -o "$tmp/corpo" -w '%{http_code}' "${H[@]}" -H "mcp-session-id: $sessao" -X POST "$URL" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"buscar_sumula","arguments":{"query":"depositário infiel"}}}')" || codigo="000"

# Encerra a sessão aberta por esta conferência, tenha a busca dado certo ou não.
pedir -sS -m 10 -o /dev/null -X DELETE "${H[@]}" -H "mcp-session-id: $sessao" "$URL" || true

if [ "$codigo" != "200" ]; then
  log "FALHA: a busca respondeu $codigo"
  exit 1
fi
if grep -q '"isError":true' "$tmp/corpo" || ! grep -q '"content"' "$tmp/corpo" || ! grep -qE 'STJ|STF' "$tmp/corpo"; then
  log "FALHA: a busca respondeu 200, mas sem súmula no resultado"
  exit 1
fi

log "OK: a busca devolveu súmula ($(wc -c < "$tmp/corpo" | tr -d ' ') bytes)"
