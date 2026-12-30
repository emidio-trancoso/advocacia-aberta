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
#   --versao TEXTO   o /versao.txt precisa dizer exatamente isto.
#   --exige-desafio  a prova de posse da OpenAI no endereço do MCP passa de aviso a falha.
#   --sem-busca      pula a busca real no MCP.
#
# Cada arquivo da raiz sai com o começo do sha256 do conteúdo: duas rodadas, uma por
# máquina, se comparam com um diff. A primeira seção diz qual IP atendeu cada nome: depois
# da virada, é onde se vê se o DNS ainda entrega a máquina antiga.
#
# Sai com 0 quando nada falha, e com 1 quando ao menos uma conferência falha. "aviso" não
# muda a saída: marca o que depende de arquivo posto à mão na máquina.

set -uo pipefail

MCP="mcp.advocaciaaberta.org"
SITE="advocaciaaberta.org"
WWW="www.advocaciaaberta.org"
IP=""
BUSCA=1
VERSAO=""
EXIGE_DESAFIO=0
# O Caddyfile escreve o endereço canônico com o nome de produção, em qualquer máquina.
CANONICO="https://advocaciaaberta.org"
RAIZ=(/ /acervo/ /versao.txt /paginas.json /llms.txt /robots.txt /sitemap-index.xml /.well-known/mcp-registry-auth)

while [ $# -gt 0 ]; do
  case "$1" in
    --mcp) MCP="$2"; shift 2 ;;
    --site) SITE="$2"; shift 2 ;;
    --www) WWW="$2"; shift 2 ;;
    --ip) IP="$2"; shift 2 ;;
    --raiz) RAIZ+=("/${2#/}"); shift 2 ;;
    --versao) VERSAO="$2"; shift 2 ;;
    --exige-desafio) EXIGE_DESAFIO=1; shift ;;
    --sem-busca) BUSCA=0; shift ;;
    -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

AQUI="$(cd "$(dirname "$0")" && pwd)"
falhas=0
ok() { echo "  ok     $*"; }
falha() { echo "  FALHA  $*"; falhas=$((falhas + 1)); }
aviso() { echo "  aviso  $*"; }

# Com --ip, cada nome é resolvido para o IP dado, nas portas 80 e 443, e nenhum proxy do
# ambiente entra no caminho: com proxy, o curl ignoraria o IP pedido.
RESOLVER=()
IP_NA_URL="$IP"
case "$IP" in *:*) IP_NA_URL="[$IP]" ;; esac   # IPv6 vai entre colchetes
if [ -n "$IP" ]; then
  RESOLVER+=(--noproxy '*')
  for nome in "$MCP" "$SITE" "$WWW"; do
    RESOLVER+=(--resolve "$nome:443:$IP_NA_URL" --resolve "$nome:80:$IP_NA_URL")
  done
fi
pedir() { curl -sS -m 20 ${RESOLVER[@]+"${RESOLVER[@]}"} "$@"; }

# Código HTTP de um endereço. Quando o curl falha, vale "000" inteiro, mesmo que um código
# já tenha chegado antes de a transferência quebrar.
codigo_de() {
  local saida
  if saida="$(pedir -o "${2:-/dev/null}" -w '%{http_code}' "$1" 2>/dev/null)"; then echo "$saida"; else echo 000; fi
}
# Código e destino do redirecionamento, numa linha: "301 https://exemplo/".
codigo_e_destino() {
  local saida
  if saida="$(pedir -o "${2:-/dev/null}" -w '%{http_code} %{redirect_url}' "$1" 2>/dev/null)"; then echo "$saida"; else echo "000 "; fi
}
# Confere um redirecionamento: endereço pedido, e os destinos aceitos.
redireciona() {
  local de="$1" codigo destino aceito
  shift
  read -r codigo destino <<<"$(codigo_e_destino "$de")"
  case "$codigo" in
    301|308)
      for aceito in "$@"; do
        if [ "$destino" = "$aceito" ]; then ok "$de manda para $destino ($codigo)"; return; fi
      done ;;
  esac
  falha "$de respondeu $codigo ${destino:-sem destino}; esperado $1"
}
resumo() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-12; else shasum -a 256 "$1" | cut -c1-12; fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Conferência de fora em $(date -u +%Y-%m-%dT%H:%M:%SZ)${IP:+, com os nomes presos ao IP $IP}"
echo "  MCP $MCP · site $SITE · www $WWW"

echo
echo "1. Certificados"
for nome in "$MCP" "$SITE" "$WWW"; do
  if ! atendeu="$(pedir -o /dev/null -w '%{remote_ip}' "https://$nome/" 2>"$tmp/erro")"; then
    falha "$nome: o HTTPS não fechou ($(head -1 "$tmp/erro" | cut -c1-120))"
    continue
  fi
  # A validade é lida numa segunda conexão, direta. Com --ip ela vai ao mesmo IP; sem
  # --ip e com o DNS apontando duas máquinas, pode cair na outra: na virada, use --ip.
  : >"$tmp/cert.pem"
  openssl s_client -connect "${IP_NA_URL:-$nome}:443" -servername "$nome" </dev/null 2>/dev/null |
    openssl x509 -outform PEM >"$tmp/cert.pem" 2>/dev/null || true
  if [ ! -s "$tmp/cert.pem" ]; then
    falha "$nome: o HTTPS fechou, mas o openssl não leu o certificado para conferir a validade"
    continue
  fi
  fim="$(openssl x509 -in "$tmp/cert.pem" -noout -enddate | cut -d= -f2)"
  emissor="$(openssl x509 -in "$tmp/cert.pem" -noout -issuer | sed 's/^issuer= *//' | cut -c1-60)"
  if openssl x509 -in "$tmp/cert.pem" -noout -checkend $((15 * 86400)) >/dev/null; then
    ok "$nome: atendeu $atendeu; certificado válido até $fim ($emissor)"
  else
    falha "$nome: o certificado vence em menos de 15 dias ($fim)"
  fi
done

echo
echo "2. MCP"
codigo="$(codigo_de "https://$MCP/health")"
if [ "$codigo" = "200" ]; then ok "/health 200"; else falha "/health respondeu $codigo"; fi

redireciona "http://$MCP/health" "https://$MCP/health"

codigo="$(codigo_de "https://$MCP/.well-known/openai-apps-challenge")"
if [ "$codigo" = "200" ]; then
  ok "/.well-known/openai-apps-challenge 200"
elif [ "$EXIGE_DESAFIO" = 1 ]; then
  falha "/.well-known/openai-apps-challenge respondeu $codigo"
else
  aviso "/.well-known/openai-apps-challenge respondeu $codigo: o arquivo fica fora do repositório, em /var/www/mcp/.well-known/"
fi

if [ "$BUSCA" = 1 ]; then
  resolver_do_mcp=""
  [ -n "$IP" ] && resolver_do_mcp="$MCP:443:$IP_NA_URL"
  if AA_RESOLVER="$resolver_do_mcp" bash "$AQUI/conferir.sh" "https://$MCP" 30 >"$tmp/busca" 2>&1; then
    ok "busca real: $(tail -1 "$tmp/busca" | sed 's/^\[conferir\] //')"
  else
    falha "busca real: $(tail -1 "$tmp/busca" | sed 's/^\[conferir\] //')"
  fi
else
  aviso "busca real pulada (--sem-busca)"
fi

echo
echo "3. Arquivos da raiz do site (com o começo do sha256 do conteúdo)"
for caminho in "${RAIZ[@]}"; do
  : >"$tmp/corpo"
  read -r codigo destino <<<"$(codigo_e_destino "https://$SITE$caminho" "$tmp/corpo")"
  if [ "$codigo" != "200" ]; then
    falha "$caminho respondeu $codigo${destino:+ e mandou para $destino}"
  elif [ ! -s "$tmp/corpo" ]; then
    falha "$caminho respondeu 200 com conteúdo vazio"
  else
    ok "$caminho 200 $(resumo "$tmp/corpo") ($(wc -c <"$tmp/corpo" | tr -d ' ') bytes)"
  fi
done
: >"$tmp/corpo"
codigo="$(codigo_de "https://$SITE/versao.txt" "$tmp/corpo")"
versao="$(head -c 200 "$tmp/corpo" | tr -d '\r\n')"
if [ "$codigo" != "200" ]; then
  versao=""
fi
if [ -z "$VERSAO" ]; then
  echo "         /versao.txt diz: ${versao:-(vazio)}"
elif [ "$versao" = "$VERSAO" ]; then
  ok "/versao.txt diz o esperado: $versao"
else
  falha "/versao.txt diz ${versao:-(vazio)}; esperado $VERSAO"
fi

codigo="$(codigo_de "https://$SITE/pagina-que-nao-existe-$$")"
if [ "$codigo" = "404" ]; then ok "página que não existe responde 404"; else falha "página que não existe respondeu $codigo"; fi

echo
echo "4. Cópia Markdown do acervo"
: >"$tmp/corpo"
codigo="$(codigo_de "https://$SITE/paginas.json" "$tmp/corpo")"
pagina=""
[ "$codigo" = "200" ] && pagina="$(grep -o '"/acervo/[^"/]*/[^"/]*/"' "$tmp/corpo" | head -1 | tr -d '"')"
if [ -z "$pagina" ]; then
  falha "o /paginas.json não trouxe nenhuma página de item do acervo"
else
  md="${pagina%/}.md"
  : >"$tmp/cab"
  : >"$tmp/corpo"
  if ! pedir -o "$tmp/corpo" -D "$tmp/cab" "https://$SITE$md" 2>/dev/null; then : >"$tmp/cab"; fi
  codigo="$(head -1 "$tmp/cab" | awk '{print $2}')"
  tipo="$(grep -i '^content-type:' "$tmp/cab" | head -1 | cut -d' ' -f2- | tr -d '\r')"
  link="$(grep -i '^link:' "$tmp/cab" | head -1 | cut -d' ' -f2- | tr -d '\r')"
  if [ "$codigo" = "200" ] && [ -s "$tmp/corpo" ]; then
    ok "$md 200 ($(wc -c <"$tmp/corpo" | tr -d ' ') bytes)"
  else
    falha "$md respondeu ${codigo:-000}"
  fi
  if [ "$tipo" = "text/markdown; charset=utf-8" ]; then
    ok "tipo: $tipo"
  else
    falha "tipo: ${tipo:-(sem Content-Type)}; esperado text/markdown; charset=utf-8"
  fi
  esperado="<$CANONICO$pagina>; rel=\"canonical\""
  if [ "$link" = "$esperado" ]; then
    ok "Link canônico: $link"
  else
    falha "Link canônico: ${link:-(sem cabeçalho Link)}; esperado $esperado"
  fi
fi

echo
echo "5. Redirecionamentos do site, com caminho e consulta preservados"
redireciona "https://$WWW/acervo/?x=1" "https://$SITE/acervo/?x=1"
redireciona "http://$WWW/acervo/?x=1" "https://$WWW/acervo/?x=1" "https://$SITE/acervo/?x=1"
redireciona "http://$SITE/acervo/?x=1" "https://$SITE/acervo/?x=1"

echo
if [ "$falhas" -eq 0 ]; then
  echo "Nenhuma falha."
else
  echo "$falhas conferência(s) com falha."
  exit 1
fi
