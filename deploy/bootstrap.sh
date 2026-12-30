#!/usr/bin/env bash
#
# Bootstrap do MCP jurídico na VM (Ubuntu ARM, Oracle Always Free).
# Roda TUDO que é feito dentro da VM: Bun, portas (iptables), serviço systemd,
# Caddy e a atualização automática (timer que publica mudanças da main).
#
# Uso (na VM, com o código já presente):
#   bash ~/advocacia-aberta/deploy/bootstrap.sh
#
# Fora da VM ainda é preciso (uma vez): abrir 80/443 na Security List da VCN (console
# Oracle) e criar o registro DNS A de mcp.advocaciaaberta.org apontando para o IP da VM.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VADE="${REPO_ROOT}/ferramentas/pesquisa/vade-mecum"

echo "==> 0/6 Swap (proteção para VMs de pouca RAM, ex.: e2-micro 1 GB)"
mem_mb="$(free -m | awk '/^Mem:/{print $2}')"
swap_mb="$(free -m | awk '/^Swap:/{print $2}')"
if [ "${mem_mb:-0}" -lt 1600 ] && [ "${swap_mb:-0}" -lt 512 ]; then
  echo "    RAM ${mem_mb}MB e sem swap — criando /swapfile de 2GB"
  sudo fallocate -l 2G /swapfile 2>/dev/null || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
else
  echo "    ok (RAM ${mem_mb}MB, swap ${swap_mb}MB)"
fi

echo "==> Pré-requisitos (curl, ca-certificates, gnupg, unzip — faltam em imagens minimal)"
sudo apt-get update -qq || true
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates gnupg unzip || true

echo "==> 1/6 Bun"
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | bash
fi
export PATH="$HOME/.bun/bin:$PATH"
BUN="$(command -v bun)"
echo "    bun: ${BUN} ($(bun --version))"

echo "==> 2/6 Abrir 80/443 no iptables (Oracle); no GCP o firewall é da rede e este passo é pulado"
if command -v iptables >/dev/null 2>&1; then
  for porta in 80 443; do
    if ! sudo iptables -C INPUT -m state --state NEW -p tcp --dport "${porta}" -j ACCEPT 2>/dev/null; then
      if sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport "${porta}" -j ACCEPT 2>/dev/null; then
        echo "    porta ${porta}: regra adicionada"
      else
        echo "    porta ${porta}: não inseriu regra (ok se o firewall é gerenciado pela nuvem)"
      fi
    else
      echo "    porta ${porta}: já liberada"
    fi
  done
  command -v netfilter-persistent >/dev/null 2>&1 && sudo netfilter-persistent save >/dev/null 2>&1 || true
else
  echo "    iptables ausente — pulando (ex.: GCP, onde 80/443 é liberado no firewall da VPC)"
fi

echo "==> 3/6 Dependências do motor"
cd "${VADE}"
bun install

echo "==> 4/6 Serviço systemd (vade-mecum-mcp)"
sudo cp "${REPO_ROOT}/deploy/vade-mecum-mcp.service" /etc/systemd/system/vade-mecum-mcp.service
# Ajusta caminhos do unit para o local real do repo e do bun nesta VM.
sudo sed -i "s#/home/ubuntu/advocacia-aberta/ferramentas/pesquisa/vade-mecum#${VADE}#g" /etc/systemd/system/vade-mecum-mcp.service
sudo sed -i "s#/home/ubuntu/.bun/bin/bun#${BUN}#g" /etc/systemd/system/vade-mecum-mcp.service
sudo sed -i "s#^User=.*#User=$(whoami)#" /etc/systemd/system/vade-mecum-mcp.service
sudo systemctl daemon-reload
sudo systemctl enable --now vade-mecum-mcp
sudo systemctl --no-pager --full status vade-mecum-mcp | head -5 || true
echo "    healthcheck local (aguardando o serviço subir):"
for _ in $(seq 1 20); do curl -fsS http://127.0.0.1:8080/health && { echo; break; } || sleep 1; done

echo "==> 5/6 Caddy (HTTPS automático)"
if ! command -v caddy >/dev/null 2>&1; then
  sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update && sudo apt-get install -y caddy
fi
sudo mkdir -p /var/www/.well-known /var/log/caddy
sudo cp "${REPO_ROOT}/deploy/Caddyfile" /etc/caddy/Caddyfile
sudo systemctl restart caddy

echo "==> 6/6 Atualização automática (timer que puxa a main quando o Vade Mecum muda)"
chmod +x "${REPO_ROOT}/deploy/atualizar.sh"
# Regra sudoers mínima: só reiniciar o MCP, sem senha (validada antes de instalar).
SYSTEMCTL_BIN="$(command -v systemctl)"
tmp_sudo="$(mktemp)"
echo "$(whoami) ALL=(root) NOPASSWD: ${SYSTEMCTL_BIN} restart vade-mecum-mcp" > "$tmp_sudo"
if sudo visudo -cf "$tmp_sudo" >/dev/null; then
  sudo install -m 440 -o root -g root "$tmp_sudo" /etc/sudoers.d/vade-mecum-mcp
  echo "    sudoers: restart sem senha liberado para $(whoami)"
else
  echo "    ERRO: regra sudoers inválida — pulei (o restart automático pediria senha)"
fi
rm -f "$tmp_sudo"
for unit in atualizar.service atualizar.timer; do
  sudo cp "${REPO_ROOT}/deploy/${unit}" "/etc/systemd/system/${unit}"
done
# Ajusta caminhos e usuário do serviço de atualização para esta VM.
sudo sed -i "s#/home/ubuntu/advocacia-aberta#${REPO_ROOT}#g" /etc/systemd/system/atualizar.service
sudo sed -i "s#/home/ubuntu/.bun/bin/bun#${BUN}#g" /etc/systemd/system/atualizar.service
sudo sed -i "s#^User=.*#User=$(whoami)#" /etc/systemd/system/atualizar.service
sudo systemctl daemon-reload
sudo systemctl enable --now atualizar.timer
echo "    timer ativo — próxima verificação:"
systemctl list-timers atualizar.timer --no-pager 2>/dev/null | sed -n '1,2p' || true

echo
echo "==================================================================="
echo "PRONTO na VM. Falta, FORA da VM (uma vez):"
echo "  1) Security List da VCN: liberar ingress TCP 80 e 443 (0.0.0.0/0)"
echo "  2) DNS: A record  mcp.advocaciaaberta.org  ->  IP público desta VM"
echo "Depois teste de fora:  curl https://mcp.advocaciaaberta.org/health"
echo "==================================================================="
