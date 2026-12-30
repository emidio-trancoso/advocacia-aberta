#!/usr/bin/env bash
#
# Ensaio da pasta implantacao/ numa máquina DESCARTÁVEL (o runner da CI).
#
# Monta a máquina com o montar.sh a partir do commit em teste e exercita o que ela faz
# sozinha em produção. Cria usuário, instala pacotes e escreve em /etc: não rode numa
# máquina que você queira manter.
#
# Uso (na raiz do repositório):  sudo AA_ENSAIO=maquina-descartavel bash .github/scripts/ensaio-implantacao.sh

set -euo pipefail

if [ "${AA_ENSAIO:-}" != "maquina-descartavel" ]; then
  echo "Este ensaio altera a máquina inteira. Só roda com AA_ENSAIO=maquina-descartavel." >&2
  exit 1
fi

RAIZ="$(pwd)"
ORIGEM=/tmp/ensaio/origem.git
AUTOR=/tmp/ensaio/autor
SITE=/tmp/ensaio/site.git
SITE_AUTOR=/tmp/ensaio/site-autor
CLONE=/srv/advocacia/advocacia-aberta
VADE=ferramentas/pesquisa/vade-mecum
falhas=0

titulo() { echo; echo "===== $* ====="; }
confere() {  # confere "descrição" comando...
  local descricao="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  ok     $descricao"; else echo "  FALHOU $descricao"; falhas=$((falhas + 1)); fi
}
G() { git -C "$AUTOR" -c user.name=ensaio -c user.email=ensaio@exemplo.invalid "$@"; }
como() { ( cd /srv/advocacia && runuser -u advocacia -- env HOME=/srv/advocacia MCP_BRANCH=ensaio MCP_ESPERA=90 "$@" ); }
no_ar() { git -C "$CLONE" rev-parse --short HEAD; }

titulo "0. origem local com o commit em teste, na branch ensaio"
mkdir -p /tmp/ensaio
git config --system --add safe.directory '*'
git -C "$RAIZ" branch -f ensaio HEAD
git clone -q --bare --single-branch --branch ensaio "$RAIZ" "$ORIGEM"
git --git-dir="$ORIGEM" symbolic-ref HEAD refs/heads/ensaio
git clone -q "$ORIGEM" "$AUTOR"
chmod -R a+rwX /tmp/ensaio
for nome in mcp.localhost site.localhost www.localhost; do
  grep -q " $nome\$" /etc/hosts || echo "127.0.0.1 $nome" >> /etc/hosts
done

titulo "1. montar.sh numa máquina limpa"
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio \
  AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost \
  bash "$RAIZ/implantacao/montar.sh"

titulo "2. o que a máquina montada tem"
# shellcheck disable=SC1091
. "$RAIZ/implantacao/versoes.env"
confere "bun na versão fixada ($BUN_VERSAO)" test "$(/srv/advocacia/.bun/bin/bun --version)" = "$BUN_VERSAO"
confere "clone limpo depois de instalar as dependências" test -z "$(git -C "$CLONE" status --porcelain)"
confere "serviço do MCP ativo" systemctl is-active --quiet vade-mecum-mcp
confere "Caddy ativo" systemctl is-active --quiet caddy
confere "timer do MCP ativo" systemctl is-active --quiet atualizar.timer
confere "timer do site ativo" systemctl is-active --quiet atualizar-site.timer
confere "unidades sem erro para o systemd" systemd-analyze verify /etc/systemd/system/vade-mecum-mcp.service /etc/systemd/system/atualizar.service /etc/systemd/system/atualizar.timer /etc/systemd/system/atualizar-site.service /etc/systemd/system/atualizar-site.timer
confere "journal limitado a 90 dias" bash -c "systemd-analyze cat-config systemd/journald.conf | grep -q '^MaxRetentionSec=90day'"
confere "sudo do usuário do serviço: só as duas linhas" bash -c "[ \"\$(sudo -l -U advocacia | grep -c NOPASSWD)\" = 2 ]"
confere "busca real pelo Caddy" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
ip_da_rede="$(hostname -I | awk '{print $1}')"
confere "o MCP responde na própria máquina (127.0.0.1:8080)" curl -fsS -m 5 http://127.0.0.1:8080/health
confere "o MCP não responde pelo endereço de rede ($ip_da_rede:8080)" bash -c "! curl -fsS -m 5 http://$ip_da_rede:8080/health"

titulo "3. rodar o montar.sh de novo não reinicia o que não mudou"
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio \
  AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost \
  bash "$RAIZ/implantacao/montar.sh" > /tmp/ensaio/segunda-montagem.txt 2>&1
confere "o processo do MCP é o mesmo depois da segunda montagem" test "$antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"

titulo "4. atualizar.sh: sem novidade, só documentação, motor que funciona"
inicial="$(no_ar)"
como "$CLONE/implantacao/atualizar.sh"
confere "sem novidade: clone parado em $inicial" test "$(no_ar)" = "$inicial"

echo "nota de ensaio" >> "$AUTOR/CONTRIBUTING.md"; G commit -qam "docs: só documentação"; G push -q
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
como "$CLONE/implantacao/atualizar.sh"
confere "só documentação: clone avançou" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"
confere "só documentação: sem reinício" test "$antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"

echo "// comentário de ensaio" >> "$AUTOR/$VADE/src/http.ts"; G commit -qam "motor: mudança que funciona"; G push -q
como "$CLONE/implantacao/atualizar.sh"
bom="$(git -C "$AUTOR" rev-parse --short HEAD)"
confere "motor que funciona: clone em $bom" test "$(no_ar)" = "$bom"
confere "motor que funciona: serviço reiniciado" test "$antes" != "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"

titulo "5. atualizar.sh: versão quebrada volta atrás, com o Caddyfile junto"
{ echo 'throw new Error("ensaio: versão que não sobe");'; cat "$AUTOR/$VADE/src/http.ts"; } > /tmp/ensaio/http.ts
cp /tmp/ensaio/http.ts "$AUTOR/$VADE/src/http.ts"
echo "# troca de ensaio" >> "$AUTOR/implantacao/Caddyfile"
G commit -qam "motor quebrado, com o Caddyfile mudando junto"; G push -q
quebrado="$(git -C "$AUTOR" rev-parse HEAD)"
saida=0; como env MCP_ESPERA=30 "$CLONE/implantacao/atualizar.sh" || saida=$?
confere "versão quebrada: o script sai com 1" test "$saida" = 1
confere "versão quebrada: clone de volta em $bom" test "$(no_ar)" = "$bom"
confere "versão quebrada: commit anotado como recusado" test "$(cat /srv/advocacia/.atualizacao/recusado)" = "$quebrado"
confere "versão quebrada: o Caddyfile do clone voltou" bash -c "! grep -q 'troca de ensaio' $CLONE/implantacao/Caddyfile"
confere "versão quebrada: o serviço atende de novo" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30

antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
como "$CLONE/implantacao/atualizar.sh"
confere "rodada seguinte: o commit recusado não é tentado de novo" test "$antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"

sed -i '1d' "$AUTOR/$VADE/src/http.ts"; echo "// segundo comentário de ensaio" >> "$AUTOR/$VADE/src/http.ts"
G commit -qam "motor: conserto"; G push -q
como "$CLONE/implantacao/atualizar.sh"
confere "conserto: clone na ponta da branch" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"
confere "conserto: a anotação de recusado saiu" test ! -e /srv/advocacia/.atualizacao/recusado
confere "conserto: o Caddy segue ativo com o Caddyfile novo" systemctl is-active --quiet caddy

titulo "6. atualizar-site.sh: três publicações e uma quebrada"
git init -q --bare "$SITE"; git init -q "$SITE_AUTOR"
publicar() {
  ( cd "$SITE_AUTOR" && git checkout -q --orphan "tmp-$1" && git add -A \
    && git -c user.name=ensaio -c user.email=ensaio@exemplo.invalid commit -qm "publicação $1" \
    && git branch -M publicado && git push -qf "$SITE" publicado )
  chmod -R a+rX "$SITE"
}
site() { ( cd /srv/advocacia && runuser -u advocacia -- env HOME=/srv/advocacia SITE_ORIGEM="$SITE" /srv/advocacia/advocacia-aberta/implantacao/atualizar-site.sh ); }
mkdir -p "$SITE_AUTOR/acervo/sumulas/419" "$SITE_AUTOR/.well-known"
echo '<p>início v1</p>' > "$SITE_AUTOR/index.html"
echo '<p>súmula 419</p>' > "$SITE_AUTOR/acervo/sumulas/419/index.html"
echo '# Súmula 419' > "$SITE_AUTOR/acervo/sumulas/419.md"
echo 'prova de posse' > "$SITE_AUTOR/.well-known/mcp-registry-auth"
publicar 1; site
confere "primeira publicação no ar" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v1'"
confere "pasta com ponto servida da raiz" bash -c "curl -fsS http://site.localhost/.well-known/mcp-registry-auth | grep -q 'prova de posse'"
confere "cópia Markdown sai como text/markdown" bash -c "curl -fsSI http://site.localhost/acervo/sumulas/419.md | grep -qi '^content-type: text/markdown; charset=utf-8'"
confere "cópia Markdown aponta a página canônica" bash -c "curl -fsSI http://site.localhost/acervo/sumulas/419.md | grep -qi '^link: <https://advocaciaaberta.org/acervo/sumulas/419/>; rel=\"canonical\"'"
confere "nenhum marcador dentro da pasta servida" bash -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' http://site.localhost/.publicado)\" = 404 ]"
confere "www redireciona para o nome sem www" bash -c "curl -sI http://www.localhost/acervo/ | grep -qi '^location: .*site.localhost/acervo/'"

echo '<p>início v2</p>' > "$SITE_AUTOR/index.html"; echo 'v2' > "$SITE_AUTOR/versao.txt"
publicar 2; site
confere "segunda publicação no ar, com o versao.txt" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v2' && curl -fsS http://site.localhost/versao.txt | grep -q v2"
confere "a versão anterior ficou guardada" test "$(find /var/www/site/versoes -mindepth 1 -maxdepth 1 -type d ! -name vazio | wc -l)" = 2
confere "arquivo igual ocupa o disco uma vez só" test "$(find /var/www/site/versoes -path '*/acervo/sumulas/419/index.html' -links 2 | wc -l)" = 2

rm "$SITE_AUTOR/index.html"
publicar 3-quebrada
saida=0; site || saida=$?
confere "publicação sem index.html: recusada com saída 1" test "$saida" = 1
confere "publicação sem index.html: o site no ar não mudou" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v2'"

titulo "7. o registro de acesso"
sleep 1
confere "nenhum endereço completo no registro do MCP" bash -c "! grep -q '\"remote_ip\":\"127.0.0.1\"' /var/log/caddy/mcp.log"
confere "o registro do MCP tem linhas" test -s /var/log/caddy/mcp.log

titulo "resultado"
if [ "$falhas" -gt 0 ]; then
  echo "$falhas conferência(s) falharam."
  echo; echo "--- journal do atualizar e do MCP (últimas linhas)"
  journalctl -u vade-mecum-mcp -u atualizar.service -u caddy --no-pager -n 60 || true
  exit 1
fi
echo "todas as conferências passaram."
