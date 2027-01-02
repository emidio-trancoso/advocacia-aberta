#!/usr/bin/env bash
#
# Monta do zero a máquina que serve o MCP e o site da Advocacia Aberta.
#
# Roda numa Ubuntu limpa, como root, e pode rodar de novo quantas vezes for preciso:
# cada passo confere o que já existe antes de mexer, e nada é reiniciado sem motivo.
# Numa máquina montada por uma versão anterior, acerta o que mudou (por exemplo, passa o
# banco das contas para o usuário próprio do serviço de conta) sem perder dado. Nenhum segredo entra aqui nem sai
# daqui; o que a máquina precisa guardar em segredo (a chave de leitura do site) nasce
# nela e fica nela.
#
# Primeira vez, numa máquina limpa:
#   curl -fsSL https://raw.githubusercontent.com/emidio-trancoso/advocacia-aberta/main/implantacao/montar.sh | sudo bash
# Depois, para aplicar mudança de unidade, de versão ou deste script:
#   sudo bash /srv/advocacia/advocacia-aberta/implantacao/montar.sh
#
# Ambiente (tudo opcional):
#   AA_ORIGEM     repositório do motor   (padrão: https://github.com/emidio-trancoso/advocacia-aberta.git)
#   AA_BRANCH     branch que a máquina segue          (padrão: main)
#   AA_NOME_MCP   nome do MCP             (padrão: mcp.advocaciaaberta.org)
#   AA_NOME_SITE  nome do site            (padrão: advocaciaaberta.org)
#   AA_NOME_WWW   nome com www            (padrão: www.advocaciaaberta.org)
#   AA_NOME_CONTA nome do serviço de login (padrão: conta.advocaciaaberta.org)
#   AA_GEO=sim    baixa o DB-IP Lite e monta o índice geográfico do relatório de uso
#   AA_MCP_ABERTO=1  publica o conector ABERTO, sem login, quando /etc/advocacia/conta.env
#                 não tem como entrar. Sem este pedido, a montagem para nesse caso.
#
# Os três nomes servem para a máquina atender num endereço de teste antes da virada do
# DNS. Informados aqui, ficam em /etc/caddy/ambiente; para voltar aos de produção, apague
# esse arquivo e rode `sudo systemctl restart caddy`.

set -euo pipefail

# Quatro usuários. `advocacia` só implanta: é dono do clone e do Bun e roda os
# atualizadores. O conector roda como `advocacia-mcp`, que só lê o clone: quem comprometer
# o conector não troca o código que o login executa. O serviço de conta e a cópia do banco
# rodam como `advocacia-conta`, e o vigia como `advocacia-vigia`.
USUARIO="advocacia"
USUARIO_MCP="advocacia-mcp"
USUARIO_CONTA="advocacia-conta"
USUARIO_VIGIA="advocacia-vigia"
DADOS_CONTA="/var/lib/advocacia-conta"
COPIAS_CONTA="/var/backups/advocacia-conta"
MARCA_DA_COPIA="/var/lib/advocacia-copia"
CASA="/srv/advocacia"
REPO="$CASA/advocacia-aberta"
ORIGEM="${AA_ORIGEM:-https://github.com/emidio-trancoso/advocacia-aberta.git}"
BRANCH="${AA_BRANCH:-main}"
VADE="$REPO/ferramentas/pesquisa/vade-mecum"
PASTA="$REPO/implantacao"
BUN="$CASA/.bun/bin/bun"

passo() { echo; echo "==> $*"; }
# Roda um comando como o usuário do serviço, a partir da pasta dele: quem chama o
# montar.sh pode estar numa pasta que esse usuário não consegue ler.
como_usuario() { ( cd "$CASA" && runuser -u "$USUARIO" -- env HOME="$CASA" "$@" ); }

# Instala um arquivo só quando o conteúdo muda. Devolve 0 se trocou, 1 se já estava igual.
instalar_se_mudou() {
  local origem="$1" destino="$2"
  if cmp -s "$origem" "$destino" 2>/dev/null; then
    return 1
  fi
  install -D -m 644 "$origem" "$destino"
  return 0
}

# Usuário de sistema sem shell, sem senha e sem pasta própria.
criar_usuario_sem_entrada() {
  if ! id "$1" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$1"
  fi
}

# Quando a unidade entrou em atividade pela última vez, em segundos. 0 se nunca entrou.
inicio_de() {
  local quando
  quando="$(systemctl show -p ActiveEnterTimestamp --value "$1" 2>/dev/null || true)"
  if [ -n "$quando" ]; then date -d "$quando" +%s 2>/dev/null || echo 0; else echo 0; fi
}

# Com que usuário o processo principal da unidade está rodando. Vazio se não há processo.
dono_do_processo() {
  stat -c %U "/proc/$(systemctl show -p MainPID --value "$1" 2>/dev/null)" 2>/dev/null || true
}

# Há arquivo mais novo que o processo? mais_novo_que <início em segundos> <caminho>...
# As dependências instaladas (node_modules) não contam: quem diz que mudaram é o bun.lock.
mais_novo_que() {
  local inicio="$1"; shift
  [ "$inicio" -gt 0 ] || return 1
  [ -n "$(find "$@" -path '*/node_modules' -prune -o -type f -newermt "@$inicio" -print -quit 2>/dev/null)" ]
}

# O corpo fica numa função para o bash ler o arquivo inteiro antes de executar. Rodando
# por `curl | bash`, um comando que lesse a entrada padrão engoliria o resto do script.
principal() {

if [ "$(id -u)" -ne 0 ]; then
  echo "Rode como root: sudo bash implantacao/montar.sh" >&2
  exit 1
fi

passo "1/11 Pacotes"
export DEBIAN_FRONTEND=noninteractive
# Máquina recém-criada costuma estar com a atualização automática segurando a trava do
# apt: espera por ela em vez de falhar.
APT=(apt-get -o DPkg::Lock::Timeout=300)
"${APT[@]}" update -qq
"${APT[@]}" install -y -qq curl ca-certificates gnupg unzip git rsync python3 openssh-client openssl \
  sudo util-linux debian-keyring debian-archive-keyring apt-transport-https

passo "2/11 Memória de troca (folga para o pico de carga do acervo)"
mem_mb="$(free -m | awk '/^Mem:/{print $2}')"
swap_mb="$(free -m | awk '/^Swap:/{print $2}')"
if [ "${mem_mb:-0}" -lt 4000 ] && [ "${swap_mb:-0}" -lt 512 ]; then
  ligadas="$(swapon --show=NAME --noheadings)"
  if grep -qx /swapfile <<<"$ligadas"; then
    echo "    /swapfile já ligado (${swap_mb} MB): fica como está"
  else
    if [ ! -e /swapfile ] && [ ! -L /swapfile ]; then
      echo "    RAM ${mem_mb} MB e sem troca: criando /swapfile de 2 GB"
      # O arquivo nasce com um nome só dele e só vira /swapfile depois de formatado, por um
      # link que não sobrescreve: se um /swapfile aparecer no meio, o ln falha e o script
      # para. Montagem interrompida deixa um /swapfile.montando.XXXXXX de 2 GB, que esta
      # rotina não apaga sozinha, porque não tem como provar que é dela.
      sobras="$(find / -maxdepth 1 -name 'swapfile.montando.*' 2>/dev/null)"
      if [ -n "$sobras" ]; then
        echo "    aviso: sobra de montagem interrompida, pode apagar à mão: $(tr '\n' ' ' <<<"$sobras")"
      fi
      novo="$(mktemp /swapfile.montando.XXXXXX)"
      fallocate -l 2G "$novo" 2>/dev/null || dd if=/dev/zero of="$novo" bs=1M count=2048 status=none
      mkswap "$novo" >/dev/null
      ln -T -- "$novo" /swapfile
      rm -- "$novo"
    else
      echo "    RAM ${mem_mb} MB e /swapfile desligado: conferindo antes de ligar"
      # Só liga o que o blkid reconhece como área de troca. Arquivo sem marca, com outra
      # marca ou que não se deixa ler pede olho de gente: o script para sem tocar nele.
      marca="" ; saida_blkid=0
      marca="$(blkid -p -o value -s TYPE /swapfile)" || saida_blkid=$?
      if [ "$saida_blkid" -ne 0 ] || [ "$marca" != "swap" ]; then
        echo "    ERRO: /swapfile já existe e o blkid não o reconhece como área de troca (saída $saida_blkid, marca '${marca}'). Veja o arquivo; se for sobra, apague e rode de novo." >&2
        exit 1
      fi
    fi
    swapon /swapfile
  fi
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
else
  echo "    ok (RAM ${mem_mb} MB, troca ${swap_mb} MB)"
fi

passo "3/11 Usuários: $USUARIO (clone, Bun e atualizadores; de root, só três linhas de sudo), $USUARIO_MCP (conector), $USUARIO_CONTA (login e cópia) e $USUARIO_VIGIA"
if ! id "$USUARIO" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$CASA" --shell /bin/bash "$USUARIO"
fi
chmod 755 "$CASA"
criar_usuario_sem_entrada "$USUARIO_MCP"
criar_usuario_sem_entrada "$USUARIO_CONTA"
criar_usuario_sem_entrada "$USUARIO_VIGIA"

passo "4/11 Repositório ($ORIGEM, branch $BRANCH)"
if [ ! -d "$REPO/.git" ]; then
  como_usuario git clone --quiet --branch "$BRANCH" "$ORIGEM" "$REPO"
else
  echo "    já clonado em $(como_usuario git -C "$REPO" rev-parse --short HEAD); quem avança é o atualizar.sh"
fi

passo "5/11 Bun, na versão fixada em implantacao/versoes.env"
# shellcheck disable=SC1091
. "$PASTA/versoes.env"
if [ "$("$BUN" --version 2>/dev/null || true)" != "$BUN_VERSAO" ]; then
  como_usuario bash -c "curl -fsSL https://bun.sh/install | bash -s 'bun-v$BUN_VERSAO'" >/dev/null
fi
echo "    bun $("$BUN" --version)"
# Pacote publicado com arquivo aberto à escrita de todos não fica assim aqui: quem executa
# o Bun e as dependências são outros usuários, que só podem ler.
como_usuario bash -c "cd '$VADE' && '$BUN' install --frozen-lockfile && chmod -R go-w node_modules '$CASA/.bun'"

passo "6/11 Guarda do journal (90 dias)"
if instalar_se_mudou "$PASTA/journald-retencao.conf" /etc/systemd/journald.conf.d/90-retencao.conf; then
  systemctl restart systemd-journald
fi

passo "Serviço de conta (login do MCP)"
# O MCP pede login na conexão e confere o token neste serviço, que roda na mesma máquina.
# Ele sobe antes do MCP. O segredo dele nasce aqui e fica aqui; o cliente do Google
# (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET) e a chave do envio de e-mail (CUSTOMERIO_TOKEN e CUSTOMERIO_ESPACO)
# são postos à mão em /etc/advocacia/conta.env. Sem o cliente do Google a tela de entrar
# não tem botão do Google; sem a chave de envio, não oferece o código por e-mail.
CONTA="$REPO/ferramentas/conta"
# A pasta dos segredos é do root; o grupo do serviço de conta entra nela só para ler o
# conta.env, que além do root só ele lê. Os outros arquivos da pasta são só do root: quem
# os lê é o systemd, na subida de cada unidade.
install -d -m 750 -o root -g "$USUARIO_CONTA" /etc/advocacia
if [ ! -f /etc/advocacia/conta.env ]; then
  ( umask 077 && echo "CONTA_SEGREDO=$(head -c 48 /dev/urandom | base64 | tr -d '\n')" > /etc/advocacia/conta.env )
  echo "    /etc/advocacia/conta.env criado com o segredo do serviço; falta o cliente do Google"
fi
chown root:"$USUARIO_CONTA" /etc/advocacia/conta.env
chmod 640 /etc/advocacia/conta.env
# Segredo que só o conector e o serviço de conta conhecem: é o que autoriza a entrega da
# contagem de uso pela rota interna. As duas unidades leem o mesmo arquivo.
if [ ! -f /etc/advocacia/interno.env ]; then
  ( umask 077 && echo "AA_SEGREDO_INTERNO=$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')" > /etc/advocacia/interno.env )
  echo "    /etc/advocacia/interno.env criado com o segredo da rota interna"
fi
chown root:root /etc/advocacia/interno.env
chmod 600 /etc/advocacia/interno.env
# Opcionais, postos à mão: o destino da cópia fora da máquina e o endereço do aviso do vigia.
for opcional in /etc/advocacia/copia.env /etc/advocacia/vigia.env; do
  if [ -f "$opcional" ]; then chown root:root "$opcional"; chmod 600 "$opcional"; fi
done
# O MCP só pede login se houver como entrar: cliente do Google (as duas variáveis) ou chave
# e espaço do envio do código por e-mail (as duas também). Sem nenhum dos dois a tela de entrar não teria botão, e a
# unidade do MCP teria de ser instalada sem as linhas do login, ou seja, ABERTA. Isso só
# acontece a pedido (AA_MCP_ABERTO=1). Sem o pedido a montagem para aqui, antes de tocar em
# qualquer serviço: um conta.env incompleto numa restauração não abre a produção.
login_pronto=""
if grep -qE '^GOOGLE_CLIENT_ID=.+' /etc/advocacia/conta.env && grep -qE '^GOOGLE_CLIENT_SECRET=.+' /etc/advocacia/conta.env; then login_pronto="sim"; fi
if grep -qE '^CUSTOMERIO_TOKEN=.+' /etc/advocacia/conta.env && grep -qE '^CUSTOMERIO_ESPACO=.+' /etc/advocacia/conta.env; then login_pronto="sim"; fi
if [ -z "$login_pronto" ] && [ "${AA_MCP_ABERTO:-}" != "1" ]; then
  {
    echo "    ERRO: /etc/advocacia/conta.env não tem como entrar, e sem isso o MCP subiria ABERTO, sem login."
    echo "          Falta uma destas duas coisas (uma linha NOME=valor para cada variável):"
    echo "            - GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET  (o botão do Google)"
    echo "            - CUSTOMERIO_TOKEN e CUSTOMERIO_ESPACO     (o código por e-mail)"
    echo "          Preencha o arquivo (como root; o dono e o modo são acertados aqui) e rode de novo:"
    echo "            sudo bash $PASTA/montar.sh"
    echo "          Para publicar o conector aberto de propósito:"
    echo "            sudo AA_MCP_ABERTO=1 bash $PASTA/montar.sh"
    echo "          A montagem parou aqui. O serviço de conta, o MCP e o Caddy não foram tocados nesta rodada."
  } >&2
  exit 1
fi
# Quem instala as dependências é o dono do clone, como sempre (o cache do Bun fica na pasta
# dele). O serviço de conta só lê: o código, as dependências e o próprio Bun, sem cache de
# transpilação (BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 na unidade).
como_usuario bash -c "cd '$CONTA' && '$BUN' install --frozen-lockfile && chmod -R go-w node_modules"
if ! runuser -u "$USUARIO_CONTA" -- test -r "$CONTA/src/servidor.ts" || ! runuser -u "$USUARIO_CONTA" -- test -x "$BUN"; then
  echo "    ERRO: o usuário $USUARIO_CONTA não consegue ler $CONTA ou executar $BUN. Confira os modos de $CASA e do clone (pastas 755, arquivos 644)." >&2
  exit 1
fi
# Máquina montada antes de o serviço de conta ter usuário próprio: o banco, as cópias e o
# que mais houver nessas pastas são do usuário `advocacia`. O acerto é feito com o serviço
# parado. A pasta de cima troca de dono primeiro e segue em 700: em nenhum momento o banco
# fica legível por outro usuário. Nada é apagado nem copiado; só mudam dono e modo.
migrar=""
for caminho in "$DADOS_CONTA" "$COPIAS_CONTA"; do
  if [ -e "$caminho" ] && [ -n "$(find "$caminho" \( ! -user "$USUARIO_CONTA" -o ! -group "$USUARIO_CONTA" -o -perm /077 \) -print -quit)" ]; then
    migrar="sim"
  fi
done
if [ -n "$migrar" ]; then
  echo "    $DADOS_CONTA ou $COPIAS_CONTA com dono ou modo antigo: parando o serviço de conta para acertar."
  echo "    O login fica fora do ar por alguns segundos. Se a montagem parar no meio, rode de novo: ela retoma daqui."
  # Segura a trava do atualizar.sh, para ele não reiniciar o serviço no meio do acerto.
  como_usuario mkdir -p "$CASA/.atualizacao"
  como_usuario touch "$CASA/.atualizacao/trava"
  exec 8< "$CASA/.atualizacao/trava"
  if ! flock -w 300 8; then
    echo "    ERRO: a atualização automática não soltou a trava em 5 minutos. Veja: systemctl status atualizar.service" >&2
    exit 1
  fi
  systemctl stop copia-conta.timer 2>/dev/null || true
  systemctl stop copia-conta.service 2>/dev/null || true
  systemctl stop conta 2>/dev/null || true
  if systemctl is-active --quiet conta; then
    echo "    ERRO: o serviço de conta não parou; nada foi mexido no banco. Veja: systemctl status conta" >&2
    exit 1
  fi
fi
# As unidades novas entram com o serviço já parado (quando há acerto a fazer) e antes de
# qualquer mexida no banco: o que subir daqui em diante sobe com o usuário certo.
mudou_conta=""
if instalar_se_mudou "$PASTA/conta.service" /etc/systemd/system/conta.service; then mudou_conta="sim"; fi
instalar_se_mudou "$PASTA/copia-conta.service" /etc/systemd/system/copia-conta.service || true
systemctl daemon-reload
systemctl enable --quiet conta
install -d -m 700 -o "$USUARIO_CONTA" -g "$USUARIO_CONTA" "$DADOS_CONTA" "$COPIAS_CONTA"
# Marca da última cópia boa, que o vigia lê: só a data, sem dado de conta.
install -d -m 755 -o "$USUARIO_CONTA" -g "$USUARIO_CONTA" "$MARCA_DA_COPIA"
if [ -n "$migrar" ]; then
  for caminho in "$DADOS_CONTA" "$COPIAS_CONTA"; do
    chown -R -h "$USUARIO_CONTA:$USUARIO_CONTA" "$caminho"
    find "$caminho" -type d -exec chmod 700 {} +
    find "$caminho" -type f -exec chmod 600 {} +
  done
  exec 8<&-
  echo "    dono e modo acertados: $(find "$DADOS_CONTA" "$COPIAS_CONTA" -type f | wc -l) arquivo(s), todos de $USUARIO_CONTA, modo 600"
fi

# Reinicia só com motivo: unidade nova, acerto de dono, serviço parado, ou código ou
# segredo no disco mais novo que o processo (conta.env editado à mão, por exemplo).
# Reiniciar custa dois segundos e não derruba quem já entrou: sessões e tokens estão no banco.
inicio_da_conta="$(inicio_de conta)"
if [ -n "$mudou_conta" ] || [ -n "$migrar" ] || ! systemctl is-active --quiet conta; then
  systemctl restart conta
elif [ "$(dono_do_processo conta)" != "$USUARIO_CONTA" ]; then
  # Montagem anterior interrompida depois de instalar a unidade e antes de reiniciar.
  echo "    o serviço de conta ainda roda com o usuário antigo: reiniciando"
  systemctl restart conta
elif mais_novo_que "$inicio_da_conta" "$CONTA" /etc/advocacia/conta.env /etc/advocacia/interno.env; then
  echo "    o código ou os segredos do serviço de conta são mais novos que o processo: reiniciando"
  systemctl restart conta
else
  echo "    unidade, código e segredos iguais e serviço de pé: sem reinício"
fi
conta_no_ar=""
for _ in $(seq 1 30); do
  if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3010/saude; then conta_no_ar="sim"; break; fi
  sleep 1
done
if [ -z "$conta_no_ar" ]; then
  echo "    ERRO: o serviço de conta não respondeu em 30 s. Veja: journalctl -u conta -n 50" >&2
  exit 1
fi
if [ "$(dono_do_processo conta)" != "$USUARIO_CONTA" ]; then
  echo "    ERRO: o serviço de conta está rodando como '$(dono_do_processo conta)', e não como $USUARIO_CONTA." >&2
  exit 1
fi
echo "    serviço de conta no ar, como $USUARIO_CONTA"
# Com como entrar, a unidade do MCP vai inteira e ele pede login. Sem, só se chega aqui com
# AA_MCP_ABERTO=1 (ver acima): a unidade vai sem as linhas do login, e o login liga na
# próxima montagem depois de o conta.env ser preenchido.
unidade_do_mcp="$(mktemp)"
if [ -n "$login_pronto" ]; then
  cp "$PASTA/vade-mecum-mcp.service" "$unidade_do_mcp"
  echo "    há como entrar: o MCP pede login na conexão"
else
  grep -v '^Environment=AUTH_' "$PASTA/vade-mecum-mcp.service" > "$unidade_do_mcp"
  echo "    AVISO: /etc/advocacia/conta.env não tem cliente do Google nem chave de envio. A pedido (AA_MCP_ABERTO=1), o MCP sobe ABERTO, sem login."
fi

passo "7/11 Serviço do MCP"
# Reiniciar o MCP tira o endereço do ar enquanto o acervo carrega. Só reinicia quando a
# unidade mudou ou quando o código no disco, ou o segredo interno, é mais novo que o
# processo de pé (o clone avançou e ninguém reiniciou, ou o segredo foi trocado); se está
# tudo igual e o serviço está de pé, fica como está.
# O serviço de conta já subiu no passo anterior: o conector novo o encontra pronto.
motor_mais_novo=""
inicio_do_mcp="$(inicio_de vade-mecum-mcp)"
if mais_novo_que "$inicio_do_mcp" "$VADE" /etc/advocacia/interno.env; then
  motor_mais_novo="sim"
fi
# O conector roda como $USUARIO_MCP e só lê: o código, as dependências e o Bun. Antes de
# subir, a montagem confere as duas coisas com o próprio usuário: que ele lê o que precisa
# e que não há, no que é do usuário de implantação, nada em que ele consiga escrever (um
# arquivo ou pasta com escrita para todos devolveria a ele o poder de trocar o código).
if ! runuser -u "$USUARIO_MCP" -- test -r "$VADE/src/http.ts" || ! runuser -u "$USUARIO_MCP" -- test -x "$BUN"; then
  echo "    ERRO: o usuário $USUARIO_MCP não consegue ler $VADE ou executar $BUN. Confira os modos de $CASA e do clone (pastas 755, arquivos 644)." >&2
  exit 1
fi
gravavel="$(runuser -u "$USUARIO_MCP" -- find "$CASA" ! -type l -writable -print 2>/dev/null | head -n 5 || true)"
if [ -n "$gravavel" ]; then
  {
    echo "    ERRO: o usuário do conector ($USUARIO_MCP) consegue escrever em arquivo do usuário de implantação:"
    echo "$gravavel" | sed 's/^/            /'
    echo "          Tire a escrita de grupo e de outros (chmod go-w) e rode de novo. O conector não foi tocado."
  } >&2
  exit 1
fi
if instalar_se_mudou "$unidade_do_mcp" /etc/systemd/system/vade-mecum-mcp.service; then
  systemctl daemon-reload
  systemctl enable --quiet vade-mecum-mcp
  systemctl restart vade-mecum-mcp
elif ! systemctl is-active --quiet vade-mecum-mcp; then
  systemctl enable --quiet vade-mecum-mcp
  systemctl restart vade-mecum-mcp
elif [ "$(dono_do_processo vade-mecum-mcp)" != "$USUARIO_MCP" ]; then
  # Montagem anterior interrompida depois de instalar a unidade e antes de reiniciar.
  echo "    o conector ainda roda com o usuário antigo: reiniciando"
  systemctl restart vade-mecum-mcp
elif [ -n "$motor_mais_novo" ]; then
  echo "    o código do conector ou o segredo interno é mais novo que o processo: reiniciando"
  systemctl restart vade-mecum-mcp
else
  echo "    unidade igual e serviço de pé: sem reinício"
fi
rm -f "$unidade_do_mcp"
"$PASTA/conferir.sh" http://127.0.0.1:8080 180
if [ "$(dono_do_processo vade-mecum-mcp)" != "$USUARIO_MCP" ]; then
  echo "    ERRO: o conector está rodando como '$(dono_do_processo vade-mecum-mcp)', e não como $USUARIO_MCP." >&2
  exit 1
fi

# A caixa de entrada segue a mesma regra: reinicia com a unidade nova, parada, ou com o
# código no disco mais novo que o processo.
inicio_da_caixa="$(inicio_de caixa-de-entrada)"
if instalar_se_mudou "$PASTA/caixa-de-entrada.service" /etc/systemd/system/caixa-de-entrada.service; then
  systemctl daemon-reload
  systemctl enable --quiet caixa-de-entrada
  systemctl restart caixa-de-entrada
elif ! systemctl is-active --quiet caixa-de-entrada; then
  systemctl enable --quiet caixa-de-entrada
  systemctl restart caixa-de-entrada
elif mais_novo_que "$inicio_da_caixa" "$REPO/ferramentas/manutencao"; then
  echo "    o código da caixa de entrada é mais novo que o processo: reiniciando"
  systemctl restart caixa-de-entrada
else
  echo "    caixa de entrada: unidade e código iguais e serviço de pé: sem reinício"
fi

passo "8/11 Caddy"
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  "${APT[@]}" update -qq
  "${APT[@]}" install -y -qq caddy
fi
echo "    $(caddy version | cut -d' ' -f1)"
install -d -m 755 /var/www/mcp/.well-known
install -d -m 755 -o "$USUARIO" -g "$USUARIO" /var/www/site /var/www/site/versoes
install -d -m 755 -o caddy -g caddy /var/log/caddy
# Enquanto nenhuma versão do site foi publicada, o atalho aponta para uma pasta vazia.
if [ ! -L /var/www/site/atual ]; then
  install -d -m 755 -o "$USUARIO" -g "$USUARIO" /var/www/site/versoes/vazio
  como_usuario ln -s versoes/vazio /var/www/site/atual
fi
# O Caddyfile da máquina só importa o do repositório: o que está na main é o que vale.
tmp_caddy="$(mktemp -d)"
mudou_caddy=""
echo "import $PASTA/Caddyfile" > "$tmp_caddy/Caddyfile"
printf '[Service]\nEnvironmentFile=-/etc/caddy/ambiente\n' > "$tmp_caddy/ambiente.conf"
instalar_se_mudou "$tmp_caddy/Caddyfile" /etc/caddy/Caddyfile && mudou_caddy="sim"
instalar_se_mudou "$tmp_caddy/ambiente.conf" /etc/systemd/system/caddy.service.d/ambiente.conf && mudou_caddy="sim"
if [ -n "${AA_NOME_MCP:-}${AA_NOME_SITE:-}${AA_NOME_WWW:-}${AA_NOME_CONTA:-}" ]; then
  {
    [ -n "${AA_NOME_MCP:-}" ] && echo "AA_NOME_MCP=$AA_NOME_MCP"
    [ -n "${AA_NOME_SITE:-}" ] && echo "AA_NOME_SITE=$AA_NOME_SITE"
    [ -n "${AA_NOME_WWW:-}" ] && echo "AA_NOME_WWW=$AA_NOME_WWW"
    [ -n "${AA_NOME_CONTA:-}" ] && echo "AA_NOME_CONTA=$AA_NOME_CONTA"
    true
  } > "$tmp_caddy/ambiente"
  instalar_se_mudou "$tmp_caddy/ambiente" /etc/caddy/ambiente && mudou_caddy="sim"
  echo "    nomes de teste em /etc/caddy/ambiente:"
  sed 's/^/      /' /etc/caddy/ambiente
fi
rm -rf "$tmp_caddy"
systemctl daemon-reload
systemctl enable --quiet caddy
if [ -n "$mudou_caddy" ] || ! systemctl is-active --quiet caddy; then
  # Nome ou ambiente novo só vale com o processo reiniciado.
  systemctl restart caddy
else
  # Mesma configuração de máquina: recarrega, para ler o Caddyfile do repositório sem cair.
  systemctl reload caddy
fi

passo "9/11 Permissão mínima para o usuário do serviço"
# Três linhas, sem senha: reiniciar o MCP, reiniciar o serviço de conta e recarregar o Caddy. Validadas antes de instalar.
SYSTEMCTL="$(command -v systemctl)"
tmp_sudo="$(mktemp)"
{
  echo "$USUARIO ALL=(root) NOPASSWD: $SYSTEMCTL restart vade-mecum-mcp"
  echo "$USUARIO ALL=(root) NOPASSWD: $SYSTEMCTL restart conta"
  echo "$USUARIO ALL=(root) NOPASSWD: $SYSTEMCTL reload caddy"
} > "$tmp_sudo"
if visudo -cf "$tmp_sudo" >/dev/null; then
  install -m 440 -o root -g root "$tmp_sudo" /etc/sudoers.d/advocacia-aberta
else
  echo "    ERRO: regra de sudo inválida; a atualização automática não vai conseguir reiniciar o serviço." >&2
fi
rm -f "$tmp_sudo"

passo "10/11 Chave de leitura do site (o repositório do site é privado)"
como_usuario install -d -m 700 "$CASA/.ssh"
if [ ! -f "$CASA/.ssh/site_ed25519" ]; then
  como_usuario ssh-keygen -q -t ed25519 -N '' -C "advocacia-aberta-site, leitura, $(hostname)" -f "$CASA/.ssh/site_ed25519"
fi
# A chave pública do GitHub vai fixada num arquivo só desta instalação, para a máquina
# não confiar no primeiro que responder. Impressão digital publicada pelo GitHub:
# SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU
# https://docs.github.com/pt/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints
como_usuario bash -c "cat > '$CASA/.ssh/site_known_hosts'" <<'CHAVE'
github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl
CHAVE
# O apelido entra no ~/.ssh/config uma vez; o que já estiver lá fica como está.
if ! grep -qs '^Host github-site$' "$CASA/.ssh/config"; then
  como_usuario bash -c "cat >> '$CASA/.ssh/config'" <<'CONFIG'
Host github-site
  HostName github.com
  User git
  IdentityFile ~/.ssh/site_ed25519
  IdentitiesOnly yes
  UserKnownHostsFile ~/.ssh/site_known_hosts
  StrictHostKeyChecking yes
CONFIG
fi
chmod 600 "$CASA/.ssh/config" "$CASA/.ssh/site_known_hosts"

passo "11/11 Atualização automática do MCP e do site, cópia diária do banco das contas e vigia"
# As pastas das cópias e do banco já foram criadas (ou acertadas) junto com o serviço de
# conta. A cópia local fica nesta máquina; com AA_COPIA_DESTINO em /etc/advocacia/copia.env
# ela também vai para fora (implantacao/README.md).
for unidade in atualizar.service atualizar.timer atualizar-site.service atualizar-site.timer \
  copia-conta.service copia-conta.timer vigia.service vigia.timer; do
  instalar_se_mudou "$PASTA/$unidade" "/etc/systemd/system/$unidade" || true
done
systemctl daemon-reload
systemctl enable --quiet --now atualizar.timer atualizar-site.timer copia-conta.timer vigia.timer
systemctl list-timers atualizar.timer atualizar-site.timer copia-conta.timer vigia.timer --no-pager 2>/dev/null | sed -n '1,5p' || true
# O vigia dá falha enquanto não houver cópia de ontem ou de hoje: numa máquina sem a marca
# da cópia (recém-montada, ou montada antes de a marca existir), a primeira sai agora.
if [ ! -e "$MARCA_DA_COPIA/ultima" ]; then
  if systemctl start copia-conta.service; then
    echo "    primeira cópia do banco das contas feita agora"
  else
    echo "    AVISO: a cópia do banco das contas falhou. Veja: journalctl -u copia-conta -n 30" >&2
  fi
fi
if ! grep -qsE '^AA_COPIA_DESTINO=.+' /etc/advocacia/copia.env; then
  echo "    AVISO: a cópia do banco das contas é só local. Para mandá-la para fora da máquina, veja \"Cópia fora da máquina\" em $PASTA/README.md"
fi
if ! grep -qsE '^AA_ALERTA_URL=.+' /etc/advocacia/vigia.env; then
  echo "    AVISO: o vigia não tem para onde avisar (falha fica só em systemctl --failed). Veja \"Vigia de saúde\" em $PASTA/README.md"
fi

if [ "${AA_GEO:-}" = "sim" ]; then
  passo "Extra: índice geográfico do relatório de uso (DB-IP Lite, CC BY 4.0)"
  tmp_geo="$(mktemp -d)"
  mes="$(date +%Y-%m)"
  anterior="$(date -d "$(date +%Y-%m-01) -1 month" +%Y-%m)"
  for m in "$mes" "$anterior"; do
    if curl -fsSL -o "$tmp_geo/dbip.csv.gz" "https://download.db-ip.com/free/dbip-city-lite-$m.csv.gz"; then
      python3 "$REPO/ferramentas/manutencao/construir_indice_geo.py" "$tmp_geo/dbip.csv.gz" /var/lib/dbip
      break
    fi
  done
  rm -rf "$tmp_geo"
fi

cat <<FIM

===================================================================
Máquina montada. O que fica fora dela, e só uma pessoa faz:

  1) Chave de leitura do site. Cadastre a chave pública abaixo em
     github.com/emidio-trancoso/advocacia-aberta-site > Settings > Deploy keys,
     sem marcar "Allow write access". Até lá o site não é publicado aqui.

$(sed 's/^/       /' "$CASA/.ssh/site_ed25519.pub")

  2) Rede: liberar a entrada nas portas 80 e 443 no firewall da nuvem.
  3) DNS: apontar os nomes para o IP público desta máquina.
  4) OpenAI: o arquivo de prova de posse do domínio, em
     /var/www/mcp/.well-known/openai-apps-challenge

Conferir de fora:  bash $PASTA/conferir.sh https://${AA_NOME_MCP:-mcp.advocaciaaberta.org}
===================================================================
FIM
}

principal "$@"
