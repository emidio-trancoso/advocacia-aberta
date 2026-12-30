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
#   --referencia R   compara o conteúdo com o de uma máquina que já está certa: cada
#                    arquivo da raiz do site e a prova de posse da OpenAI precisam ser
#                    idênticos aos dela. R é "dns" (os nomes de produção, pelo DNS) ou o
#                    IP da máquina de referência. Sem isso, um arquivo errado que responde
#                    200 passa: o roteiro só confere que ele existe e não está vazio.
#   --raiz /caminho  mais um arquivo que precisa responder 200 na raiz do site (repetível).
#   --versao TEXTO   o /versao.txt precisa dizer exatamente isto.
#   --exige-desafio  a prova de posse da OpenAI no endereço do MCP passa de aviso a falha.
#   --sem-busca      pula a busca real no MCP.
#
# Cada arquivo da raiz sai com o começo do sha256 do conteúdo. A primeira seção diz qual
# IP atendeu cada nome: depois da virada, é onde se vê se o DNS ainda entrega a máquina
# antiga.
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
REFERENCIA=""
# A máquina de referência atende pelos nomes de produção.
MCP_DE_PRODUCAO="mcp.advocaciaaberta.org"
SITE_DE_PRODUCAO="advocaciaaberta.org"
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
    --referencia) REFERENCIA="$2"; shift 2 ;;
    --exige-desafio) EXIGE_DESAFIO=1; shift ;;
    --sem-busca) BUSCA=0; shift ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

AQUI="$(cd "$(dirname "$0")" && pwd)"
falhas=0
ok() { echo "  ok     $*"; }
falha() { echo "  FALHA  $*"; falhas=$((falhas + 1)); }
aviso() { echo "  aviso  $*"; }

# Toda requisição vai em conexão direta: proxy do ambiente é ignorado, porque com proxy o
# curl não iria ao IP pedido e o IP que atendeu seria o do proxy. Com --ip, cada nome é
# resolvido para o IP dado, nas portas 80 e 443.
RESOLVER=(--noproxy '*')
IP_NA_URL="$IP"
case "$IP" in *:*) IP_NA_URL="[$IP]" ;; esac   # IPv6 vai entre colchetes
if [ -n "$IP" ]; then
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
# Pedido à máquina de referência: nomes de produção, pelo DNS ou presos ao IP dela.
REF=(--noproxy '*')
case "$REFERENCIA" in
  ""|dns) ;;
  *:*) REF=(--noproxy '*' --resolve "$MCP_DE_PRODUCAO:443:[$REFERENCIA]" --resolve "$SITE_DE_PRODUCAO:443:[$REFERENCIA]") ;;
  *) REF=(--noproxy '*' --resolve "$MCP_DE_PRODUCAO:443:$REFERENCIA" --resolve "$SITE_DE_PRODUCAO:443:$REFERENCIA") ;;
esac
pedir_referencia() { curl -sS -m 20 ${REF[@]+"${REF[@]}"} "$@"; }
# Compara um arquivo já baixado com o mesmo caminho na referência. Diz "igual" ou
# "diferente" quando a referência responde 200, "ausente" quando ela responde 404, e
# "erro" em qualquer outro caso (fora do ar, 5xx): sem resposta não há comparação.
contra_referencia() {
  local arquivo="$1" url="$2" codigo
  : >"$tmp/ref"
  if ! codigo="$(pedir_referencia -o "$tmp/ref" -w '%{http_code}' "$url" 2>/dev/null)"; then codigo=000; fi
  case "$codigo" in
    200) if cmp -s "$arquivo" "$tmp/ref"; then echo "igual"; else echo "diferente"; fi ;;
    404) echo "ausente" ;;
    *) echo "erro" ;;
  esac
}
entre_colchetes() { case "$1" in *:*) echo "[$1]" ;; *) echo "$1" ;; esac; }   # IPv6
resumo() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-12; else shasum -a 256 "$1" | cut -c1-12; fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

ip_do_mcp=""
echo "Conferência de fora em $(date -u +%Y-%m-%dT%H:%M:%SZ)${IP:+, com os nomes presos ao IP $IP}"
echo "  MCP $MCP · site $SITE · www $WWW"
if [ -n "$REFERENCIA" ]; then
  echo "  conteúdo comparado com a referência: $REFERENCIA"
else
  echo "  sem --referencia: o conteúdo dos arquivos não é comparado, só se existem e não estão vazios"
fi

echo
echo "1. Certificados"
for nome in "$MCP" "$SITE" "$WWW"; do
  if ! atendeu="$(pedir -o /dev/null -w '%{remote_ip}' "https://$nome/" 2>"$tmp/erro")"; then
    falha "$nome: o HTTPS não fechou ($(head -1 "$tmp/erro" | cut -c1-120))"
    continue
  fi
  [ "$nome" = "$MCP" ] && ip_do_mcp="$atendeu"
  # A validade é lida numa segunda conexão, direta ao mesmo IP que acabou de atender.
  destino_tls="$(entre_colchetes "$atendeu")"
  : >"$tmp/cert.pem"
  openssl s_client -connect "${destino_tls:-$nome}:443" -servername "$nome" </dev/null 2>/dev/null |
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

# A prova de posse da OpenAI. Com referência, vale o que a referência tem: idêntica quando
# ela tem, ausente quando ela não tem, e falha quando ela não responde. --exige-desafio
# faz da ausência uma falha, com ou sem referência.
DESAFIO="/.well-known/openai-apps-challenge"
: >"$tmp/corpo"
codigo="$(codigo_de "https://$MCP$DESAFIO" "$tmp/corpo")"
la="sem"
[ -n "$REFERENCIA" ] && la="$(contra_referencia "$tmp/corpo" "https://$MCP_DE_PRODUCAO$DESAFIO")"
case "$codigo/$la" in
  */erro) falha "$DESAFIO: a referência não respondeu 200 nem 404, e não houve comparação (aqui: $codigo)" ;;
  200/igual) ok "$DESAFIO 200, idêntico ao da referência" ;;
  200/diferente) falha "$DESAFIO 200, diferente do da referência" ;;
  200/ausente) falha "$DESAFIO 200 aqui e 404 na referência" ;;
  200/sem)
    if [ -s "$tmp/corpo" ]; then
      ok "$DESAFIO 200 (conteúdo não comparado: sem --referencia)"
    else
      falha "$DESAFIO 200 com conteúdo vazio"
    fi ;;
  404/ausente|404/sem)
    if [ "$EXIGE_DESAFIO" = 1 ]; then
      falha "$DESAFIO respondeu 404"
    else
      aviso "$DESAFIO respondeu 404${REFERENCIA:+, como na referência}: o arquivo fica fora do repositório, em /var/www/mcp/.well-known/"
    fi ;;
  404/*) falha "$DESAFIO respondeu 404 aqui e a referência tem o arquivo" ;;
  *) falha "$DESAFIO respondeu $codigo" ;;
esac

if [ "$BUSCA" = 1 ]; then
  # A busca vai ao mesmo IP que atendeu o MCP na primeira seção, em conexão direta.
  resolver_do_mcp=""
  [ -n "$ip_do_mcp" ] && resolver_do_mcp="$MCP:443:$(entre_colchetes "$ip_do_mcp")"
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
# Com referência, as duas máquinas precisam publicar a mesma versão do site: cada uma
# busca a publicação pelo próprio timer, e por alguns minutos podem diferir.
mesma_versao=1
if [ -n "$REFERENCIA" ]; then
  : >"$tmp/corpo"
  codigo="$(codigo_de "https://$SITE/versao.txt" "$tmp/corpo")"
  if [ "$codigo" != "200" ] || [ "$(contra_referencia "$tmp/corpo" "https://$SITE_DE_PRODUCAO/versao.txt")" != "igual" ]; then
    mesma_versao=0
    falha "o /versao.txt não é o da referência: as duas máquinas publicam versões diferentes do site, ou uma não respondeu. Espere o timer do site e rode de novo; o conteúdo abaixo não foi comparado"
  fi
fi
for caminho in "${RAIZ[@]}"; do
  : >"$tmp/corpo"
  read -r codigo destino <<<"$(codigo_e_destino "https://$SITE$caminho" "$tmp/corpo")"
  if [ "$codigo" != "200" ]; then
    falha "$caminho respondeu $codigo${destino:+ e mandou para $destino}"
  elif [ ! -s "$tmp/corpo" ]; then
    falha "$caminho respondeu 200 com conteúdo vazio"
  elif [ -n "$REFERENCIA" ] && [ "$mesma_versao" = 1 ]; then
    case "$(contra_referencia "$tmp/corpo" "https://$SITE_DE_PRODUCAO$caminho")" in
      igual) ok "$caminho 200 $(resumo "$tmp/corpo"), idêntico ao da referência" ;;
      diferente) falha "$caminho 200 $(resumo "$tmp/corpo"), diferente do da referência" ;;
      ausente) falha "$caminho 200 aqui e 404 na referência" ;;
      *) falha "$caminho 200 aqui, e a referência não respondeu: sem comparação" ;;
    esac
  else
    ok "$caminho 200 $(resumo "$tmp/corpo") ($(wc -c <"$tmp/corpo" | tr -d ' ') bytes, conteúdo não comparado)"
  fi
done
: >"$tmp/corpo"
codigo="$(codigo_de "https://$SITE/versao.txt" "$tmp/corpo")"
# O conteúdo inteiro, sem as quebras de linha do fim.
versao="$(cat "$tmp/corpo")"
if [ "$codigo" != "200" ]; then
  versao=""
fi
if [ -z "$VERSAO" ]; then
  echo "         /versao.txt diz: $(printf '%s' "${versao:-(vazio)}" | head -c 200 | tr '\r\n' '  ')"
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
