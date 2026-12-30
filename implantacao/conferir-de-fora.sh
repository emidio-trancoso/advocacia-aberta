#!/usr/bin/env bash
#
# Confere a Advocacia Aberta de fora, como quem usa: os certificados, o MCP, os arquivos
# da raiz do site, a cópia Markdown do acervo e os redirecionamentos. Só lê; a única
# coisa que deixa na máquina conferida é uma busca na contagem diária de uso.
#
# Uso:
#   conferir-de-fora.sh                         os três nomes de produção
#   conferir-de-fora.sh --ip 203.0.113.10       os mesmos nomes, numa máquina escolhida
#   conferir-de-fora.sh --mcp mcp.203-0-113-10.sslip.io --site site.203-0-113-10.sslip.io \
#                       --www www.203-0-113-10.sslip.io
#
#   --ip IP          manda todas as requisições para este IP, sem passar pelo DNS. Serve
#                    na virada, enquanto o DNS aponta duas máquinas: confere cada uma.
#   --raiz /caminho  mais um arquivo que precisa responder 200 na raiz do site (repetível).
#   --sem-busca      pula a busca real no MCP.
#
# Sai com 0 quando nada falha, e com 1 quando ao menos uma conferência falha. "aviso" não
# muda a saída: marca o que depende de arquivo posto à mão na máquina.

set -uo pipefail

MCP="mcp.advocaciaaberta.org"
SITE="advocaciaaberta.org"
WWW="www.advocaciaaberta.org"
IP=""
BUSCA=1
RAIZ=(/ /acervo/ /versao.txt /paginas.json /llms.txt /robots.txt /sitemap-index.xml /.well-known/mcp-registry-auth)

while [ $# -gt 0 ]; do
  case "$1" in
    --mcp) MCP="$2"; shift 2 ;;
    --site) SITE="$2"; shift 2 ;;
    --www) WWW="$2"; shift 2 ;;
    --ip) IP="$2"; shift 2 ;;
    --raiz) RAIZ+=("$2"); shift 2 ;;
    --sem-busca) BUSCA=0; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

AQUI="$(cd "$(dirname "$0")" && pwd)"
falhas=0
ok() { echo "  ok     $*"; }
falha() { echo "  FALHA  $*"; falhas=$((falhas + 1)); }
aviso() { echo "  aviso  $*"; }

# Com --ip, cada nome é resolvido para o IP dado, nas portas 80 e 443.
RESOLVER=()
if [ -n "$IP" ]; then
  for nome in "$MCP" "$SITE" "$WWW"; do
    RESOLVER+=(--resolve "$nome:443:$IP" --resolve "$nome:80:$IP")
  done
fi
pedir() { curl -sS -m 20 ${RESOLVER[@]+"${RESOLVER[@]}"} "$@"; }

# Código e destino do redirecionamento, numa linha: "301 https://exemplo/".
codigo_e_destino() { pedir -o /dev/null -w '%{http_code} %{redirect_url}' "$1" 2>/dev/null || echo "000 "; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Conferência de fora em $(date -u +%Y-%m-%dT%H:%M:%SZ)${IP:+, com os nomes presos ao IP $IP}"
echo "  MCP $MCP · site $SITE · www $WWW"

echo
echo "1. Certificados"
for nome in "$MCP" "$SITE" "$WWW"; do
  if ! pedir -o /dev/null "https://$nome/" 2>"$tmp/erro"; then
    falha "$nome: o HTTPS não fechou ($(head -1 "$tmp/erro" | cut -c1-120))"
    continue
  fi
  if openssl s_client -connect "${IP:-$nome}:443" -servername "$nome" </dev/null 2>/dev/null |
    openssl x509 -outform PEM >"$tmp/cert.pem" 2>/dev/null && [ -s "$tmp/cert.pem" ]; then
    fim="$(openssl x509 -in "$tmp/cert.pem" -noout -enddate | cut -d= -f2)"
    emissor="$(openssl x509 -in "$tmp/cert.pem" -noout -issuer | sed 's/^issuer= *//' | cut -c1-60)"
    if openssl x509 -in "$tmp/cert.pem" -noout -checkend $((15 * 86400)) >/dev/null; then
      ok "$nome: certificado válido até $fim ($emissor)"
    else
      falha "$nome: o certificado vence em menos de 15 dias ($fim)"
    fi
  else
    ok "$nome: o HTTPS fechou com certificado aceito (o openssl daqui não leu a validade)"
  fi
done

echo
echo "2. MCP"
codigo="$(pedir -o /dev/null -w '%{http_code}' "https://$MCP/health" 2>/dev/null || echo 000)"
if [ "$codigo" = "200" ]; then ok "/health 200"; else falha "/health respondeu $codigo"; fi

read -r codigo destino <<<"$(codigo_e_destino "http://$MCP/health")"
case "$codigo $destino" in
  30[18]\ https://"$MCP"/*) ok "http:// redireciona para https:// ($codigo)" ;;
  *) falha "http://$MCP/health respondeu $codigo ${destino:-sem destino}" ;;
esac

codigo="$(pedir -o /dev/null -w '%{http_code}' "https://$MCP/.well-known/openai-apps-challenge" 2>/dev/null || echo 000)"
if [ "$codigo" = "200" ]; then
  ok "/.well-known/openai-apps-challenge 200"
else
  aviso "/.well-known/openai-apps-challenge respondeu $codigo: o arquivo fica fora do repositório, em /var/www/mcp/.well-known/"
fi

if [ "$BUSCA" = 1 ]; then
  resolver_do_mcp=""
  [ -n "$IP" ] && resolver_do_mcp="$MCP:443:$IP"
  if AA_RESOLVER="$resolver_do_mcp" bash "$AQUI/conferir.sh" "https://$MCP" 30 >"$tmp/busca" 2>&1; then
    ok "busca real: $(tail -1 "$tmp/busca" | sed 's/^\[conferir\] //')"
  else
    falha "busca real: $(tail -1 "$tmp/busca" | sed 's/^\[conferir\] //')"
  fi
else
  aviso "busca real pulada (--sem-busca)"
fi

echo
echo "3. Arquivos da raiz do site"
for caminho in "${RAIZ[@]}"; do
  read -r codigo destino <<<"$(codigo_e_destino "https://$SITE$caminho")"
  if [ "$codigo" = "200" ]; then
    ok "$caminho 200"
  else
    falha "$caminho respondeu $codigo${destino:+ e mandou para $destino}"
  fi
done
versao="$(pedir "https://$SITE/versao.txt" 2>/dev/null | head -c 120 | tr -d '\r\n')"
echo "         /versao.txt diz: ${versao:-(vazio)}"

codigo="$(pedir -o /dev/null -w '%{http_code}' "https://$SITE/pagina-que-nao-existe-$$" 2>/dev/null || echo 000)"
if [ "$codigo" = "404" ]; then ok "página que não existe responde 404"; else falha "página que não existe respondeu $codigo"; fi

echo
echo "4. Cópia Markdown do acervo"
pagina="$(pedir "https://$SITE/paginas.json" 2>/dev/null | grep -o '"/acervo/[^"/]*/[^"/]*/"' | head -1 | tr -d '"')"
if [ -z "$pagina" ]; then
  falha "o /paginas.json não trouxe nenhuma página de item do acervo"
else
  md="${pagina%/}.md"
  pedir -o /dev/null -D "$tmp/cab" "https://$SITE$md" 2>/dev/null || true
  codigo="$(head -1 "$tmp/cab" 2>/dev/null | awk '{print $2}')"
  tipo="$(grep -i '^content-type:' "$tmp/cab" 2>/dev/null | head -1 | cut -d' ' -f2- | tr -d '\r')"
  link="$(grep -i '^link:' "$tmp/cab" 2>/dev/null | head -1 | cut -d' ' -f2- | tr -d '\r')"
  if [ "$codigo" = "200" ]; then ok "$md 200"; else falha "$md respondeu ${codigo:-000}"; fi
  case "$tipo" in
    text/markdown*) ok "tipo: $tipo" ;;
    *) falha "tipo: ${tipo:-(sem Content-Type)}; esperado text/markdown" ;;
  esac
  # O Caddyfile escreve o endereço canônico com o nome de produção, em qualquer máquina.
  case "$link" in
    *"$pagina>; rel=\"canonical\""*) ok "Link canônico: $link" ;;
    *) falha "Link canônico: ${link:-(sem cabeçalho Link)}; esperado o caminho $pagina" ;;
  esac
fi

echo
echo "5. Redirecionamentos do site"
read -r codigo destino <<<"$(codigo_e_destino "https://$WWW/")"
case "$codigo $destino" in
  30[18]\ https://"$SITE"/) ok "https://$WWW/ manda para https://$SITE/ ($codigo)" ;;
  *) falha "https://$WWW/ respondeu $codigo ${destino:-sem destino}" ;;
esac
read -r codigo destino <<<"$(codigo_e_destino "http://$SITE/")"
case "$codigo $destino" in
  30[18]\ https://"$SITE"/) ok "http://$SITE/ manda para https:// ($codigo)" ;;
  *) falha "http://$SITE/ respondeu $codigo ${destino:-sem destino}" ;;
esac

echo
if [ "$falhas" -eq 0 ]; then
  echo "Nenhuma falha."
else
  echo "$falhas conferência(s) com falha."
  exit 1
fi
