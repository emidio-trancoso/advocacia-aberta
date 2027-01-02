#!/usr/bin/env bash
#
# Monta do zero a máquina que serve o MCP e o site da Advocacia Aberta.
#
# Roda numa Ubuntu limpa, como root, e pode rodar de novo quantas vezes for preciso:
# cada passo confere o que já existe antes de mexer. Nenhum segredo entra aqui nem sai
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

USUARIO="advocacia"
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
"${APT[@]}" install -y -qq curl ca-certificates gnupg unzip git rsync python3 openssh-client \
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

passo "3/11 Usuário do serviço ($USUARIO, sem senha e sem sudo além de duas linhas)"
if ! id "$USUARIO" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$CASA" --shell /bin/bash "$USUARIO"
fi
chmod 755 "$CASA"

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
como_usuario bash -c "cd '$VADE' && '$BUN' install --frozen-lockfile"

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
install -d -m 700 /etc/advocacia
if [ ! -f /etc/advocacia/conta.env ]; then
  ( umask 077 && echo "CONTA_SEGREDO=$(head -c 48 /dev/urandom | base64 | tr -d '\n')" > /etc/advocacia/conta.env )
  echo "    /etc/advocacia/conta.env criado com o segredo do serviço; falta o cliente do Google"
fi
chmod 600 /etc/advocacia/conta.env
# Segredo que só o conector e o serviço de conta conhecem: é o que autoriza a entrega da
# contagem de uso pela rota interna. As duas unidades leem o mesmo arquivo.
if [ ! -f /etc/advocacia/interno.env ]; then
  ( umask 077 && echo "AA_SEGREDO_INTERNO=$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')" > /etc/advocacia/interno.env )
  echo "    /etc/advocacia/interno.env criado com o segredo da rota interna"
fi
chmod 600 /etc/advocacia/interno.env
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
    echo "          Preencha o arquivo (dono root, modo 600) e rode de novo:"
    echo "            sudo bash $PASTA/montar.sh"
    echo "          Para publicar o conector aberto de propósito:"
    echo "            sudo AA_MCP_ABERTO=1 bash $PASTA/montar.sh"
    echo "          A montagem parou aqui. O serviço de conta, o MCP e o Caddy não foram tocados nesta rodada."
  } >&2
  exit 1
fi
como_usuario bash -c "cd '$CONTA' && '$BUN' install --frozen-lockfile"
install -m 644 "$PASTA/conta.service" /etc/systemd/system/conta.service
systemctl daemon-reload
systemctl enable --quiet conta
# Reiniciar custa dois segundos e não derruba quem já entrou: sessões e tokens estão no banco.
systemctl restart conta
conta_no_ar=""
for _ in $(seq 1 30); do
  if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3010/saude; then conta_no_ar="sim"; break; fi
  sleep 1
done
if [ -z "$conta_no_ar" ]; then
  echo "    ERRO: o serviço de conta não respondeu em 30 s. Veja: journalctl -u conta -n 50" >&2
  exit 1
fi
echo "    serviço de conta no ar"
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
# unidade mudou ou quando o código no disco é mais novo que o processo de pé (o clone
# avançou e ninguém reiniciou); se está tudo igual e o serviço está de pé, fica como está.
# O serviço de conta já subiu no passo anterior: o conector novo o encontra pronto.
motor_mais_novo=""
inicio_do_mcp="$(date -d "$(systemctl show -p ActiveEnterTimestamp --value vade-mecum-mcp 2>/dev/null)" +%s 2>/dev/null || echo 0)"
if [ "$inicio_do_mcp" -gt 0 ] && [ -n "$(find "$REPO/ferramentas/pesquisa/vade-mecum" -path '*/node_modules' -prune -o -type f -newermt "@$inicio_do_mcp" -print -quit 2>/dev/null)" ]; then
  motor_mais_novo="sim"
fi
if instalar_se_mudou "$unidade_do_mcp" /etc/systemd/system/vade-mecum-mcp.service; then
  systemctl daemon-reload
  systemctl enable --quiet vade-mecum-mcp
  systemctl restart vade-mecum-mcp
elif ! systemctl is-active --quiet vade-mecum-mcp; then
  systemctl enable --quiet vade-mecum-mcp
  systemctl restart vade-mecum-mcp
elif [ -n "$motor_mais_novo" ]; then
  echo "    o código do conector no disco é mais novo que o processo: reiniciando"
  systemctl restart vade-mecum-mcp
else
  echo "    unidade igual e serviço de pé: sem reinício"
fi
rm -f "$unidade_do_mcp"
"$PASTA/conferir.sh" http://127.0.0.1:8080 180

# A caixa de entrada relê o código a cada montagem: reiniciar custa menos de um segundo.
install -m 644 "$PASTA/caixa-de-entrada.service" /etc/systemd/system/caixa-de-entrada.service
systemctl daemon-reload
systemctl enable --quiet caixa-de-entrada
systemctl restart caixa-de-entrada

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

passo "11/11 Atualização automática do MCP e do site, e cópia diária do banco das contas"
# A pasta das cópias é só do usuário do serviço: a cópia tem os e-mails e as sessões das
# contas. Ela fica nesta máquina; cópia fora dela ainda não existe (implantacao/README.md).
install -d -m 700 -o "$USUARIO" -g "$USUARIO" /var/backups/advocacia-conta
for unidade in atualizar.service atualizar.timer atualizar-site.service atualizar-site.timer \
  copia-conta.service copia-conta.timer; do
  install -m 644 "$PASTA/$unidade" "/etc/systemd/system/$unidade"
done
systemctl daemon-reload
systemctl enable --quiet --now atualizar.timer atualizar-site.timer copia-conta.timer
systemctl list-timers atualizar.timer atualizar-site.timer copia-conta.timer --no-pager 2>/dev/null | sed -n '1,4p' || true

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
