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
for nome in mcp.localhost site.localhost www.localhost conta.localhost; do
  grep -q " $nome\$" /etc/hosts || echo "127.0.0.1 $nome" >> /etc/hosts
done

titulo "1. montar.sh numa máquina limpa"
# O ensaio não tem cliente do Google nem chave de envio: pede o conector aberto com todas
# as letras. Sem o pedido o montar.sh para (conferido em 3b).
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio AA_MCP_ABERTO=1 \
  AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost AA_NOME_CONTA=http://conta.localhost \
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
confere "sudo do usuário do serviço: só as três linhas" bash -c "[ \"\$(sudo -l -U advocacia | grep -c NOPASSWD)\" = 3 ]"
confere "busca real pelo Caddy" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
confere "o MCP roda com o sistema de arquivos somente leitura" test "$(systemctl show vade-mecum-mcp -p ProtectSystem --value)" = strict
ip_da_rede="$(hostname -I | awk '{print $1}')"
confere "o MCP responde na própria máquina (127.0.0.1:8080)" curl -fsS -m 5 http://127.0.0.1:8080/health
confere "o MCP não responde pelo endereço de rede ($ip_da_rede:8080)" bash -c "! curl -fsS -m 5 http://$ip_da_rede:8080/health"

titulo "2b. cópia de segurança do banco das contas"
confere "timer da cópia habilitado e ativo" bash -c "systemctl is-enabled --quiet copia-conta.timer && systemctl is-active --quiet copia-conta.timer"
confere "unidades da cópia sem erro para o systemd" systemd-analyze verify /etc/systemd/system/copia-conta.service /etc/systemd/system/copia-conta.timer
confere "rodar a cópia uma vez termina bem" systemctl start copia-conta.service
copia_feita="$(find /var/backups/advocacia-conta -maxdepth 1 -type f -name 'conta-*.sqlite' | head -n 1)"
copia_feita="${copia_feita:-/var/backups/advocacia-conta/nenhuma-copia}"
confere "a cópia gerou um arquivo, e só um" test "$(find /var/backups/advocacia-conta -mindepth 1 | wc -l)" = 1
confere "a cópia abre, passa no exame do SQLite e tem a tabela das contas" como env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bash -c "cd $CLONE/ferramentas/conta && /srv/advocacia/.bun/bin/bun run src/copia.ts conferir '$copia_feita'"
confere "pasta das cópias: do usuário do serviço, modo 700" test "$(stat -c '%U %a' /var/backups/advocacia-conta)" = "advocacia 700"
confere "arquivo da cópia: do usuário do serviço, modo 600" test "$(stat -c '%U %a' "$copia_feita" 2>/dev/null)" = "advocacia 600"
confere "o serviço de conta segue atendendo depois da cópia" curl -fsS -m 5 http://127.0.0.1:3010/saude
confere "clone limpo depois da cópia" test -z "$(git -C "$CLONE" status --porcelain)"

titulo "3. rodar o montar.sh de novo não reinicia o que não mudou"
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
printf 'Host posto-a-mao\n  HostName exemplo.invalid\n' >> /srv/advocacia/.ssh/config
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio AA_MCP_ABERTO=1 \
  AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost AA_NOME_CONTA=http://conta.localhost \
  bash "$RAIZ/implantacao/montar.sh" > /tmp/ensaio/segunda-montagem.txt 2>&1
confere "o processo do MCP é o mesmo depois da segunda montagem" test "$antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"

confere "o que foi posto à mão no ~/.ssh/config continua lá" grep -q '^Host posto-a-mao$' /srv/advocacia/.ssh/config
confere "o apelido do site aparece uma vez só no ~/.ssh/config" test "$(grep -c '^Host github-site$' /srv/advocacia/.ssh/config)" = 1

titulo "3b. sem o pedido explícito, o montar.sh não publica o conector aberto"
# O conta.env desta máquina só tem o segredo do serviço, como numa restauração incompleta.
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
conta_antes="$(systemctl show conta -p ActiveEnterTimestampMonotonic --value)"
saida=0
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio bash "$RAIZ/implantacao/montar.sh" > /tmp/ensaio/montagem-sem-pedido.txt 2>&1 || saida=$?
confere "sem como entrar e sem AA_MCP_ABERTO: o montar.sh sai com 1" test "$saida" = 1
confere "a mensagem diz o que falta e como pedir o conector aberto" bash -c "grep -q 'GOOGLE_CLIENT_ID' /tmp/ensaio/montagem-sem-pedido.txt && grep -q 'CUSTOMERIO_TOKEN' /tmp/ensaio/montagem-sem-pedido.txt && grep -q 'AA_MCP_ABERTO=1' /tmp/ensaio/montagem-sem-pedido.txt"
confere "a montagem parou antes do serviço do MCP" bash -c "! grep -q '7/11' /tmp/ensaio/montagem-sem-pedido.txt"
confere "o MCP e o serviço de conta não foram reiniciados" test "$antes $conta_antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value) $(systemctl show conta -p ActiveEnterTimestampMonotonic --value)"
confere "o MCP segue atendendo" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30

# Daqui em diante o ensaio chama o atualizar.sh à mão e confere o resultado de cada
# chamada. Os temporizadores, que a montagem deixou ligados (conferido em 1), rodam o
# mesmo script a cada dez minutos: quando um dispara no meio, fica com a trava e a
# chamada do ensaio sai com "outra rodada em andamento" sem fazer nada.
systemctl stop atualizar.timer atualizar-site.timer
while systemctl is-active --quiet atualizar.service || systemctl is-active --quiet atualizar-site.service; do sleep 1; done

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

titulo "5b. atualizar.sh: instalação de dependências que falha volta atrás"
bom="$(no_ar)"
python3 - "$AUTOR/$VADE/package.json" <<'PYEOF'
import json, sys
caminho = sys.argv[1]
pacote = json.load(open(caminho, encoding="utf-8"))
pacote.setdefault("dependencies", {})["left-pad"] = "1.3.0"
json.dump(pacote, open(caminho, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
PYEOF
G commit -qam "dependência nova sem atualizar o bun.lock"; G push -q
quebrado="$(git -C "$AUTOR" rev-parse HEAD)"
saida=0; como "$CLONE/implantacao/atualizar.sh" || saida=$?
confere "instalação que falha: o script sai com 1" test "$saida" = 1
confere "instalação que falha: clone de volta em $bom" test "$(no_ar)" = "$bom"
confere "instalação que falha: commit anotado como recusado" test "$(cat /srv/advocacia/.atualizacao/recusado)" = "$quebrado"
confere "instalação que falha: clone limpo depois da volta" test -z "$(git -C "$CLONE" status --porcelain)"
confere "instalação que falha: o serviço atende" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
G revert --no-edit HEAD >/dev/null; G push -q
como "$CLONE/implantacao/atualizar.sh"
confere "depois do conserto: clone na ponta da branch" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"

titulo "5c. atualizar.sh: Caddyfile que o Caddy recusa não fica no disco"
bom="$(no_ar)"
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
echo 'isto não é um Caddyfile {' >> "$AUTOR/implantacao/Caddyfile"
G commit -qam "Caddyfile inválido"; G push -q
quebrado="$(git -C "$AUTOR" rev-parse HEAD)"
saida=0; como "$CLONE/implantacao/atualizar.sh" || saida=$?
confere "Caddyfile inválido: o script sai com 1" test "$saida" = 1
confere "Caddyfile inválido: clone de volta em $bom" test "$(no_ar)" = "$bom"
confere "Caddyfile inválido: commit anotado como recusado" test "$(cat /srv/advocacia/.atualizacao/recusado)" = "$quebrado"
confere "Caddyfile inválido: o MCP não foi reiniciado" test "$antes" = "$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
confere "Caddyfile inválido: o Caddy segue atendendo" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
confere "Caddyfile inválido: o arquivo no disco passa na validação do Caddy" caddy adapt --config /etc/caddy/Caddyfile
G revert --no-edit HEAD >/dev/null; G push -q
como "$CLONE/implantacao/atualizar.sh"
confere "depois do conserto: clone na ponta da branch" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"

titulo "5d. atualizar.sh: clone alterado à mão, ou com commit local, não avança"
bom="$(no_ar)"
echo "nota de ensaio 2" >> "$AUTOR/CONTRIBUTING.md"; G commit -qam "docs: segunda nota"; G push -q
como bash -c "echo 'mexida à mão' >> $CLONE/README.md"
saida=0; como "$CLONE/implantacao/atualizar.sh" || saida=$?
confere "clone alterado: o script sai com 1" test "$saida" = 1
confere "clone alterado: não avançou" test "$(no_ar)" = "$bom"
confere "clone alterado: a mexida à mão continua lá" grep -q 'mexida à mão' "$CLONE/README.md"
como git -C "$CLONE" checkout -q -- README.md
como git -C "$CLONE" -c user.name=ensaio -c user.email=ensaio@exemplo.invalid commit -q --allow-empty -m "commit feito na máquina"
local_com_commit="$(no_ar)"
saida=0; como "$CLONE/implantacao/atualizar.sh" || saida=$?
confere "commit local: o script sai com 1" test "$saida" = 1
confere "commit local: o clone ficou onde estava" test "$(no_ar)" = "$local_com_commit"
como git -C "$CLONE" reset -q --hard "$bom"
como "$CLONE/implantacao/atualizar.sh"
confere "clone limpo de novo: avançou até a ponta" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"

titulo "5e. atualizar.sh: reinício que falha não passa por sucesso"
bom="$(no_ar)"
antes="$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)"
mv /etc/sudoers.d/advocacia-aberta /tmp/ensaio/sudoers-guardado
echo "// terceiro comentário de ensaio" >> "$AUTOR/$VADE/src/http.ts"; G commit -qam "motor: mudança boa, numa máquina sem a permissão de reiniciar"; G push -q
sem_reinicio="$(git -C "$AUTOR" rev-parse HEAD)"
saida=0; como "$CLONE/implantacao/atualizar.sh" < /dev/null || saida=$?
confere "reinício que falha: o script sai com 2" test "$saida" = 2
confere "reinício que falha: clone de volta em $bom" test "$(no_ar)" = "$bom"
confere "reinício que falha: commit anotado como recusado" test "$(cat /srv/advocacia/.atualizacao/recusado)" = "$sem_reinicio"
confere "reinício que falha: o processo antigo segue atendendo" bash -c "[ '$antes' = \"\$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)\" ] && curl -fsS -m 5 http://127.0.0.1:8080/health"
install -m 440 -o root -g root /tmp/ensaio/sudoers-guardado /etc/sudoers.d/advocacia-aberta
echo "// quarto comentário de ensaio" >> "$AUTOR/$VADE/src/http.ts"; G commit -qam "motor: commit seguinte, com a permissão de volta"; G push -q
como "$CLONE/implantacao/atualizar.sh"
confere "com a permissão de volta: clone na ponta e serviço reiniciado" bash -c "[ \"\$(git -C $CLONE rev-parse HEAD)\" = \"\$(git -C $AUTOR rev-parse HEAD)\" ] && [ '$antes' != \"\$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value)\" ]"

titulo "5f. atualizar.sh: serviço de conta que reinicia e não responde não passa por sucesso"
CONTA_SRC=ferramentas/conta/src/servidor.ts
{ echo 'throw new Error("ensaio: serviço de conta que não sobe");'; cat "$AUTOR/$CONTA_SRC"; } > /tmp/ensaio/servidor.ts
cp /tmp/ensaio/servidor.ts "$AUTOR/$CONTA_SRC"
G commit -qam "conta: versão que não sobe"; G push -q
conta_quebrada="$(git -C "$AUTOR" rev-parse HEAD)"
saida=0; como "$CLONE/implantacao/atualizar.sh" < /dev/null || saida=$?
confere "conta que não sobe: o script sai com 2" test "$saida" = 2
confere "conta que não sobe: o clone fica no commit novo, sem volta atrás" test "$(git -C "$CLONE" rev-parse HEAD)" = "$conta_quebrada"
confere "conta que não sobe: a anotação ficou" test "$(cat /srv/advocacia/.atualizacao/conta-sem-resposta)" = "$conta_quebrada"
confere "conta que não sobe: o MCP segue atendendo" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
saida=0; como "$CLONE/implantacao/atualizar.sh" < /dev/null || saida=$?
confere "rodada seguinte, sem novidade: continua saindo com 2" test "$saida" = 2
# Um commit recusado na ponta da branch não esconde a conta fora do ar.
echo "nota de ensaio, conta fora do ar" >> "$AUTOR/CONTRIBUTING.md"; G commit -qam "docs: commit que será dado como recusado"; G push -q
dado_como_recusado="$(git -C "$AUTOR" rev-parse HEAD)"
como bash -c "echo $dado_como_recusado > /srv/advocacia/.atualizacao/recusado"
saida=0; como "$CLONE/implantacao/atualizar.sh" < /dev/null || saida=$?
confere "commit recusado na ponta, conta fora do ar: continua saindo com 2" test "$saida" = 2
confere "commit recusado na ponta: o clone não avançou" test "$(git -C "$CLONE" rev-parse HEAD)" = "$conta_quebrada"
como rm -f /srv/advocacia/.atualizacao/recusado
G revert --no-edit "$conta_quebrada" >/dev/null; G push -q
saida=0; como "$CLONE/implantacao/atualizar.sh" < /dev/null || saida=$?
confere "conserto da conta: o script sai com 0" test "$saida" = 0
confere "conserto da conta: o serviço responde" curl -fsS -m 5 http://127.0.0.1:3010/saude
confere "conserto da conta: a anotação saiu" test ! -e /srv/advocacia/.atualizacao/conta-sem-resposta
confere "conserto da conta: clone na ponta da branch" test "$(no_ar)" = "$(git -C "$AUTOR" rev-parse --short HEAD)"

titulo "6. atualizar-site.sh: três publicações e uma quebrada no fim"
git init -q --bare "$SITE"; git init -q "$SITE_AUTOR"
publicar() {
  ( cd "$SITE_AUTOR" && git checkout -q --orphan "tmp-$1" && git add -A \
    && git -c user.name=ensaio -c user.email=ensaio@exemplo.invalid commit -qm "publicação $1" \
    && git branch -M publicado && git push -qf "$SITE" publicado )
  chmod -R a+rX "$SITE"
}
site() { ( cd /srv/advocacia && runuser -u advocacia -- env HOME=/srv/advocacia SITE_ORIGEM="$SITE" /srv/advocacia/advocacia-aberta/implantacao/atualizar-site.sh ); }
mkdir -p "$SITE_AUTOR/acervo/sumulas/419" "$SITE_AUTOR/.well-known"
echo '<html><p>início v1</p></html>' > "$SITE_AUTOR/index.html"
echo '<html><p>acervo</p></html>' > "$SITE_AUTOR/acervo/index.html"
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

echo '<html><p>início v2</p></html>' > "$SITE_AUTOR/index.html"; echo 'v2' > "$SITE_AUTOR/versao.txt"
publicar 2; site
confere "segunda publicação no ar, com o versao.txt" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v2' && curl -fsS http://site.localhost/versao.txt | grep -q v2"
confere "a versão anterior ficou guardada" test "$(find /var/www/site/versoes -mindepth 1 -maxdepth 1 -type d ! -name vazio | wc -l)" = 2
confere "arquivo igual ocupa o disco uma vez só" test "$(find /var/www/site/versoes -path '*/acervo/sumulas/419/index.html' -links 2 | wc -l)" = 2

echo '<html><p>início v3</p></html>' > "$SITE_AUTOR/index.html"
publicar 3; site
confere "terceira publicação no ar" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v3'"
confere "a limpeza deixou a versão no ar e a anterior, e só elas" test "$(find /var/www/site/versoes -mindepth 1 -maxdepth 1 -type d | wc -l)" = 2
confere "a pasta no ar continua no disco depois da limpeza" test -d "/var/www/site/$(readlink /var/www/site/atual)"
no_ar_site="$(basename "$(readlink /var/www/site/atual)")"
anterior_site="$(find /var/www/site/versoes -mindepth 1 -maxdepth 1 -type d ! -name "$no_ar_site" -printf '%f\n')"
confere "o espelho local tem a publicação corrente" git -C /srv/advocacia/site-publicado cat-file -e "$no_ar_site^{commit}"
confere "o espelho local já soltou a publicação anterior" bash -c "! git -C /srv/advocacia/site-publicado cat-file -e '$anterior_site^{commit}'"

echo '<html><p>início v4, cortado no me' > "$SITE_AUTOR/index.html"
publicar 4-quebrada
saida=0; site || saida=$?
confere "publicação com a capa cortada: recusada com saída 1" test "$saida" = 1
confere "publicação com a capa cortada: o site no ar não mudou" bash -c "curl -fsS http://site.localhost/ | grep -q 'início v3'"

titulo "7. o registro de acesso"
sleep 1
confere "nenhum endereço completo no registro do MCP" bash -c "! grep -q '\"remote_ip\":\"127.0.0.1\"' /var/log/caddy/mcp.log"
confere "o registro do MCP tem linhas" test -s /var/log/caddy/mcp.log

titulo "resultado"
if [ "$falhas" -gt 0 ]; then
  echo "$falhas conferência(s) falharam."
  echo; echo "--- journal do atualizar e do MCP (últimas linhas)"
  journalctl -u vade-mecum-mcp -u atualizar.service -u caddy --no-pager -n 60 || true
  echo; echo "--- journal do serviço de conta e da cópia (últimas linhas)"
  journalctl -u conta -u copia-conta.service --no-pager -n 40 || true
  echo; echo "--- montagem sem o pedido do conector aberto"
  cat /tmp/ensaio/montagem-sem-pedido.txt 2>/dev/null || true
  exit 1
fi
echo "todas as conferências passaram."
