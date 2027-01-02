#!/usr/bin/env bash
#
# Vigia de saúde: confere, de fora para dentro e pelos nomes públicos, que o login e o
# conector funcionam de verdade. `/saude` e `/health` respondendo não provam isso.
#
# O que é conferido a cada rodada (vigia.timer, 5 min):
#   a) o `initialize` sem token no MCP é recusado com 401, e o `WWW-Authenticate` aponta o
#      documento que diz onde entrar (`resource_metadata`);
#   b) esse documento abre e aponta o emissor; o documento do emissor abre e tem os
#      endereços de autorização, de token e das chaves;
#   c) as chaves públicas do emissor (JWKS) abrem e há pelo menos uma;
#   d) a tela de entrar responde 200 e o `/saude` do serviço de conta responde 200;
#   e) o certificado de cada nome público vale por mais de 14 dias;
#   f) o disco da raiz está abaixo de 85% e existe cópia do banco das contas de ontem ou de
#      hoje (pela marca que o copia-conta.sh deixa), sem falha no envio para fora.
#
# Se algo falha, a rodada espera um pouco e confere de novo só o que falhou: um reinício do
# conector leva dezenas de segundos e não é motivo de aviso. Se a falha continua, a unidade
# termina com erro (aparece em `systemctl --failed`) e, havendo AA_ALERTA_URL, sai UM aviso
# dizendo o que falhou. O aviso não se repete a cada rodada: sai outro só se o conjunto de
# falhas mudar, e um último quando tudo volta ao normal. O que já foi avisado fica em
# VIGIA_ESTADO, e só é anotado depois de o aviso sair de fato: falha que apareceu antes de
# haver AA_ALERTA_URL é avisada na primeira rodada depois de a variável existir.
#
# O tempo tem conta fechada, para a unidade nunca ser morta antes de avisar. Cada pedido
# tem teto de 6 s. No pior caso (tudo em tempo esgotado) são dez pedidos por conferência:
# 60 s, mais 30 s de espera, mais 60 s da segunda conferência. Por cima disso há um teto
# geral (VIGIA_ORCAMENTO, 160 s): passado ele, cada pedido que faltar ganha 1 s. O aviso
# leva no máximo 21 s. Soma: menos de 200 s, contra os 240 s do TimeoutStartSec da unidade.
#
# Não muda nada na máquina além do próprio estado, e não usa conta nem segredo nenhum.
#
# Ambiente (os padrões são os de produção):
#   AA_NOME_MCP, AA_NOME_CONTA, AA_NOME_SITE, AA_NOME_WWW  os nomes públicos (os mesmos do
#                    Caddy, em /etc/caddy/ambiente). Nome sem "http://" é conferido por https.
#   AA_ALERTA_URL    endereço que recebe POST com JSON {"text": "..."} (padrão: vazio, sem aviso)
#   VIGIA_ESTADO     pasta do estado             (padrão: /var/lib/advocacia-vigia)
#   COPIA_MARCA      marca da última cópia       (padrão: /var/lib/advocacia-copia/ultima)
#   VIGIA_MCP_ABERTO "1" numa máquina montada com o conector aberto de propósito
#                    (AA_MCP_ABERTO=1 no montar.sh): o esperado passa a ser a conexão aceita
#                    sem login, e os documentos do login não são conferidos (padrão: vazio)
#   VIGIA_ESPERA     segundos até a segunda conferência, quando a primeira falha (padrão: 30)
#   VIGIA_ORCAMENTO  segundos que as conferências podem levar ao todo (padrão: 160)
#   VIGIA_DISCO_MAX  ocupação da raiz, em %, a partir da qual é falha (padrão: 85)
#   VIGIA_CERT_DIAS  validade mínima do certificado, em dias (padrão: 14)
#
# Saídas: 0 tudo certo; 1 alguma conferência falhou (o registro diz qual).

set -uo pipefail

endereco() { case "$1" in http://*|https://*) echo "${1%/}" ;; *) echo "https://${1%/}" ;; esac; }
MCP="$(endereco "${AA_NOME_MCP:-mcp.advocaciaaberta.org}")"
CONTA="$(endereco "${AA_NOME_CONTA:-conta.advocaciaaberta.org}")"
SITE="$(endereco "${AA_NOME_SITE:-advocaciaaberta.org}")"
WWW="$(endereco "${AA_NOME_WWW:-www.advocaciaaberta.org}")"
ALERTA="${AA_ALERTA_URL:-}"
ESTADO="${VIGIA_ESTADO:-/var/lib/advocacia-vigia}"
MARCA="${COPIA_MARCA:-/var/lib/advocacia-copia/ultima}"
ESPERA="${VIGIA_ESPERA:-30}"
ORCAMENTO="${VIGIA_ORCAMENTO:-160}"
TETO=6
# SECONDS é o relógio do bash: segundos desde que o script começou.
LIMITE=$(( SECONDS + ORCAMENTO ))
DISCO_MAX="${VIGIA_DISCO_MAX:-85}"
CERT_DIAS="${VIGIA_CERT_DIAS:-14}"
MCP_ABERTO="${VIGIA_MCP_ABERTO:-}"

log() { echo "[vigia] $*"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# As falhas da rodada: uma chave curta (que identifica a falha entre rodadas) e a frase
# que vai no aviso.
CHAVES=()
FRASES=()
falha() {  # falha <chave> <frase>
  CHAVES+=("$1")
  FRASES+=("$2")
  log "FALHA ($1): $2"
}

# Lê um JSON e confere os campos esperados. Imprime o que o passo seguinte precisa.
LEITOR='
import json, sys
from urllib.parse import urlsplit
modo, arquivo = sys.argv[1], sys.argv[2]
try:
    d = json.load(open(arquivo, encoding="utf-8"))
except Exception:
    sys.exit("não é JSON")
if not isinstance(d, dict):
    sys.exit("não é um objeto JSON")
def texto(campo):
    v = d.get(campo)
    if not isinstance(v, str) or not v:
        sys.exit("falta o campo " + campo)
    return v
if modo == "recurso":
    texto("resource")
    emissores = d.get("authorization_servers")
    if not isinstance(emissores, list) or not emissores or not isinstance(emissores[0], str):
        sys.exit("falta o campo authorization_servers")
    print(urlsplit(emissores[0]).path.rstrip("/"))
elif modo == "emissor":
    for campo in ("issuer", "authorization_endpoint", "token_endpoint"):
        texto(campo)
    print(urlsplit(texto("jwks_uri")).path)
elif modo == "chaves":
    chaves = d.get("keys")
    if not isinstance(chaves, list) or not [c for c in chaves if isinstance(c, dict) and c.get("kty")]:
        sys.exit("nenhuma chave em keys")
    print(len(chaves))
elif modo == "saude":
    if d.get("status") != "ok":
        sys.exit("status diferente de ok")
'
ler_json() { python3 -c "$LEITOR" "$@"; }

# Quantos segundos o próximo pedido pode levar: o teto por pedido, ou o que sobra do
# orçamento geral, e nunca menos de 1.
prazo() {
  local sobra=$(( LIMITE - SECONDS ))
  if [ "$sobra" -gt "$TETO" ]; then sobra="$TETO"; fi
  if [ "$sobra" -lt 1 ]; then sobra=1; fi
  echo "$sobra"
}

# Baixa um endereço e devolve o código HTTP ("000" se nem conectou ou não respondeu a tempo).
# Sem nova tentativa aqui: quem repete é a segunda conferência.
baixar() {  # baixar <endereço> <arquivo>
  local codigo
  codigo="$(curl -sS -m "$(prazo)" -o "$2" -w '%{http_code}' "$1" 2>/dev/null)" || codigo="000"
  echo "$codigo"
}

conferir_login() {
  local codigo documento caminho sessao erro
  # a) initialize sem token.
  codigo="$(curl -sS -m "$(prazo)" -D "$tmp/cabecalhos" -o "$tmp/corpo" -w '%{http_code}' \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -X POST "$MCP/mcp" \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"vigia-da-maquina","version":"1"}}}' 2>/dev/null)" || codigo="000"
  if [ "$codigo" = "200" ]; then
    # O conector aceitou uma conexão sem token: está ABERTO. Fecha a sessão que abriu.
    sessao="$(grep -i '^mcp-session-id:' "$tmp/cabecalhos" | awk '{print $2}' | tr -d '\r')"
    if [ -n "$sessao" ]; then curl -sS -m "$(prazo)" -o /dev/null -X DELETE -H "mcp-session-id: $sessao" "$MCP/mcp" 2>/dev/null || true; fi
    if [ "$MCP_ABERTO" = "1" ]; then
      log "o conector aceita conexão sem login, como pedido (VIGIA_MCP_ABERTO=1); os documentos do login não são conferidos."
      return
    fi
    falha mcp-aberto "o conector aceitou conexão sem login em $MCP/mcp (esperado 401)"
    return
  fi
  if [ "$codigo" = "401" ] && [ "$MCP_ABERTO" = "1" ]; then
    falha mcp-pede-login "o conector pede login, mas o vigia foi avisado de que ele estaria aberto (tire VIGIA_MCP_ABERTO de /etc/advocacia/vigia.env)"
    return
  fi
  if [ "$codigo" != "401" ]; then
    falha mcp-sem-resposta "o conector respondeu $codigo ao pedido de conexão em $MCP/mcp (esperado 401)"
    return
  fi
  documento="$(grep -i '^www-authenticate:' "$tmp/cabecalhos" | sed -n 's/.*resource_metadata="\([^"]*\)".*/\1/p' | tr -d '\r' | head -n 1)"
  if [ -z "$documento" ]; then
    falha mcp-sem-endereco-de-login "o conector recusou com 401 sem dizer onde entrar (WWW-Authenticate sem resource_metadata)"
    return
  fi

  # b) o documento do recurso, pedido ao nome público do MCP, e o do emissor.
  caminho="/${documento#*://*/}"
  codigo="$(baixar "$MCP$caminho" "$tmp/recurso")"
  if [ "$codigo" != "200" ]; then
    falha documento-do-recurso "o documento que diz onde entrar respondeu $codigo em $MCP$caminho"
    return
  fi
  if ! caminho="$(ler_json recurso "$tmp/recurso" 2>"$tmp/erro")"; then
    erro="$(head -n 1 "$tmp/erro")"
    falha documento-do-recurso "o documento que diz onde entrar ($MCP) veio errado: ${erro:-sem detalhe}"
    return
  fi
  codigo="$(baixar "$CONTA/.well-known/oauth-authorization-server$caminho" "$tmp/emissor")"
  if [ "$codigo" != "200" ]; then
    falha documento-do-emissor "o documento do emissor respondeu $codigo em $CONTA/.well-known/oauth-authorization-server$caminho"
    return
  fi
  if ! caminho="$(ler_json emissor "$tmp/emissor" 2>"$tmp/erro")"; then
    erro="$(head -n 1 "$tmp/erro")"
    falha documento-do-emissor "o documento do emissor ($CONTA) veio errado: ${erro:-sem detalhe}"
    return
  fi

  # c) as chaves públicas do emissor.
  codigo="$(baixar "$CONTA$caminho" "$tmp/chaves")"
  if [ "$codigo" != "200" ]; then
    falha chaves-do-emissor "as chaves públicas do emissor responderam $codigo em $CONTA$caminho"
    return
  fi
  if ! ler_json chaves "$tmp/chaves" >/dev/null 2>"$tmp/erro"; then
    erro="$(head -n 1 "$tmp/erro")"
    falha chaves-do-emissor "as chaves públicas do emissor ($CONTA$caminho) vieram erradas: ${erro:-sem detalhe}"
  fi
}

conferir_conta() {
  local codigo
  # d) a tela de entrar e o /saude, pelo nome público.
  codigo="$(baixar "$CONTA/entrar" "$tmp/entrar")"
  if [ "$codigo" != "200" ]; then falha tela-de-entrar "a tela de entrar respondeu $codigo em $CONTA/entrar"; fi
  codigo="$(baixar "$CONTA/saude" "$tmp/saude")"
  if [ "$codigo" != "200" ]; then
    falha saude-da-conta "o serviço de conta respondeu $codigo em $CONTA/saude"
  elif ! ler_json saude "$tmp/saude" 2>/dev/null; then
    falha saude-da-conta "o /saude do serviço de conta respondeu 200, mas sem status ok"
  fi
}

conferir_certificados() {
  local base nome porta
  # e) validade do certificado de cada nome servido por https.
  for base in "$MCP" "$CONTA" "$SITE" "$WWW"; do
    case "$base" in https://*) ;; *) continue ;; esac
    nome="${base#https://}"; nome="${nome%%/*}"
    porta=443
    case "$nome" in *:*) porta="${nome##*:}"; nome="${nome%%:*}" ;; esac
    if ! timeout "$(prazo)" openssl s_client -connect "$nome:$porta" -servername "$nome" </dev/null 2>/dev/null > "$tmp/certificado" \
      || ! grep -q 'BEGIN CERTIFICATE' "$tmp/certificado"; then
      falha "certificado-$nome" "não consegui ler o certificado de $nome"
    elif ! openssl x509 -noout -checkend $(( CERT_DIAS * 86400 )) < "$tmp/certificado" >/dev/null 2>&1; then
      falha "certificado-$nome" "o certificado de $nome vence em menos de $CERT_DIAS dias: $(openssl x509 -noout -enddate < "$tmp/certificado" 2>/dev/null | sed 's/^notAfter=//')"
    fi
  done
}

conferir_maquina() {
  local ocupado dia fora ontem
  # f) disco da raiz.
  ocupado="$(df -P / 2>/dev/null | awk 'NR==2 { gsub("%", "", $5); print $5 }')"
  if ! [[ "$ocupado" =~ ^[0-9]+$ ]]; then
    falha disco "não consegui ler a ocupação do disco da raiz"
  elif [ "$ocupado" -ge "$DISCO_MAX" ]; then
    falha disco "o disco da raiz está em ${ocupado}% (limite ${DISCO_MAX}%)"
  fi
  # f) a cópia do banco das contas. A cópia roda de madrugada: a qualquer hora do dia tem
  # de haver uma de ontem ou de hoje.
  if [ ! -r "$MARCA" ]; then
    falha copia-do-banco "não há registro de cópia do banco das contas ($MARCA não existe)"
    return
  fi
  dia="$(sed -n 's/^local=//p' "$MARCA" | head -n 1)"
  fora="$(sed -n 's/^fora=//p' "$MARCA" | head -n 1)"
  ontem="$(date -d yesterday +%F)"
  if ! [[ "$dia" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || [[ "$dia" < "$ontem" ]]; then
    falha copia-do-banco "a última cópia boa do banco das contas é de ${dia:-data desconhecida}; deveria haver uma de $ontem ou de hoje"
  fi
  if [ "$fora" = "falhou" ]; then
    falha copia-para-fora "a cópia do banco das contas de $dia não foi para fora da máquina (veja: journalctl -u copia-conta -n 30)"
  fi
}

# Uma conferência: roda os grupos pedidos e anota quais tiveram falha.
GRUPOS=(conferir_login conferir_conta conferir_certificados conferir_maquina)
COM_FALHA=()
rodada() {  # rodada <grupo>...
  local grupo antes
  CHAVES=()
  FRASES=()
  COM_FALHA=()
  for grupo in "$@"; do
    antes="${#CHAVES[@]}"
    "$grupo"
    if [ "${#CHAVES[@]}" -gt "$antes" ]; then COM_FALHA+=("$grupo"); fi
  done
}

# Manda o aviso. O endereço de destino costuma carregar um segredo: vai para o curl pela
# entrada padrão, e não pela linha de comando. Devolve 1 se o aviso não saiu.
avisar() {  # avisar <texto>
  python3 -c 'import json, sys; print(json.dumps({"text": sys.argv[1]}, ensure_ascii=False))' "$1" > "$tmp/aviso" || return 1
  printf 'url = "%s"\n' "$ALERTA" | curl -fsS -m 10 --retry 1 -o /dev/null -K - \
    -H 'content-type: application/json' --data-binary "@$tmp/aviso" 2>/dev/null
}

rodada "${GRUPOS[@]}"
if [ "${#CHAVES[@]}" -gt 0 ] && [ "$ESPERA" -gt 0 ]; then
  # A espera também cabe no orçamento: se já não cabe, a segunda conferência vem logo.
  if [ $(( SECONDS + ESPERA )) -gt "$LIMITE" ]; then ESPERA=$(( LIMITE - SECONDS )); fi
  if [ "$ESPERA" -lt 0 ]; then ESPERA=0; fi
  log "falha na primeira conferência; conferindo de novo em ${ESPERA}s, só o que falhou, antes de dar o erro."
  sleep "$ESPERA"
  rodada "${COM_FALHA[@]}"
fi

mkdir -p "$ESTADO" 2>/dev/null || true
anterior="$(cat "$ESTADO/avisado" 2>/dev/null || true)"
maquina="${MCP#*://}"

if [ "${#CHAVES[@]}" -eq 0 ]; then
  if [ -n "$anterior" ]; then
    log "voltou ao normal (antes: $anterior)."
    if [ -n "$ALERTA" ] && ! avisar "Advocacia Aberta ($maquina): voltou ao normal. Todas as conferências do vigia passaram."; then
      # O aviso de volta não saiu: o estado fica, e a próxima rodada tenta de novo.
      log "aviso: não consegui mandar o aviso de volta ao normal; tento na próxima rodada."
      exit 0
    fi
    rm -f "$ESTADO/avisado"
  fi
  log "ok: login, documentos, chaves, certificados, disco e cópia conferidos."
  exit 0
fi

atual="$(printf '%s\n' "${CHAVES[@]}" | sort -u | tr '\n' ' ' | sed 's/ $//')"
if [ "$atual" = "$anterior" ]; then
  log "a falha continua ($atual); o aviso já foi dado."
  exit 1
fi
texto="Advocacia Aberta ($maquina): o vigia encontrou ${#CHAVES[@]} falha(s): $(printf '%s; ' "${FRASES[@]}" | sed 's/; $//'). Na máquina: journalctl -u vigia -n 30"
if [ -z "$ALERTA" ]; then
  # Nada é anotado: quando houver para onde avisar, esta falha, se ainda existir, é avisada.
  log "sem AA_ALERTA_URL em /etc/advocacia/vigia.env: a falha fica só como erro desta unidade."
elif avisar "$texto"; then
  log "aviso enviado."
  echo "$atual" > "$ESTADO/avisado" 2>/dev/null || log "aviso: não consegui guardar o estado em $ESTADO; o aviso pode se repetir."
else
  # O aviso não saiu: o estado não muda, e a próxima rodada tenta de novo.
  log "aviso: não consegui mandar o aviso para o endereço de AA_ALERTA_URL; tento na próxima rodada."
fi
exit 1
