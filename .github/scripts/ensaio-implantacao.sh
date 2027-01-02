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
# O usuário do serviço de conta e o do vigia não têm shell: o comando roda direto.
como_conta() { ( cd / && runuser -u advocacia-conta -- env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 "$@" ); }
como_vigia() { ( cd / && runuser -u advocacia-vigia -- env "$@" ); }
no_ar() { git -C "$CLONE" rev-parse --short HEAD; }
inicio() { systemctl show "$1" -p ActiveEnterTimestampMonotonic --value; }
dono_do_processo() { stat -c %U "/proc/$(systemctl show -p MainPID --value "$1")"; }
montar() {  # a montagem do ensaio: conector aberto a pedido, nos nomes locais
  AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio AA_MCP_ABERTO=1 \
    AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost AA_NOME_CONTA=http://conta.localhost \
    bash "$RAIZ/implantacao/montar.sh"
}
# O vigia chamado direto, com estado à parte e sem endereço de aviso.
vigia_a_parte() {  # vigia_a_parte VAR=valor... ; a saída fica em /tmp/ensaio/vigia-a-parte.txt
  rm -f /tmp/ensaio/vigia-a-parte/avisado
  vigia_com_estado "$@"
}
vigia_com_estado() {  # o mesmo, guardando o estado da chamada anterior
  como_vigia VIGIA_ESTADO=/tmp/ensaio/vigia-a-parte VIGIA_ESPERA=0 VIGIA_DISCO_MAX=99 \
    AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost AA_NOME_CONTA=http://conta.localhost \
    "$@" bash "$CLONE/implantacao/vigia.sh" > /tmp/ensaio/vigia-a-parte.txt 2>&1
}
# O ensaio parte a mesma unidade várias vezes em poucos segundos, e o systemd recusa a
# sexta partida em dez segundos ("start request repeated too quickly") sem rodar nada.
# `reset-failed` zera essa contagem. Em produção a cópia roda uma vez por dia e o vigia a
# cada cinco minutos: o limite não é alcançado.
partir() {  # partir <unidade>
  systemctl reset-failed "$1" 2>/dev/null || true
  systemctl start "$1"
}
BANCO=/var/lib/advocacia-conta/conta.sqlite
COPIAS=/var/backups/advocacia-conta
MARCA=/var/lib/advocacia-copia/ultima
FALSO=/tmp/ensaio/falso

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

# Servidor falso, só desta máquina: faz as vezes do servidor de metadados da nuvem, da API
# do Cloud Storage (2d) e do endereço que recebe o aviso do vigia (8).
mkdir -p "$FALSO/objetos"
cat > /tmp/ensaio/falso.py <<'PYEOF'
import json, os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

PASTA = sys.argv[1]

class Falso(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def responder(self, codigo, corpo):
        dados = json.dumps(corpo).encode()
        self.send_response(codigo)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(dados)))
        self.end_headers()
        self.wfile.write(dados)

    def do_GET(self):
        if urlsplit(self.path).path == "/token" and self.headers.get("Metadata-Flavor") == "Google":
            self.responder(200, {"access_token": "token-de-ensaio", "expires_in": 3599, "token_type": "Bearer"})
        else:
            self.responder(403, {"error": "sem o cabeçalho Metadata-Flavor"})

    def do_POST(self):
        partes = urlsplit(self.path)
        corpo = self.rfile.read(int(self.headers.get("content-length", "0")))
        if partes.path == "/alerta":
            with open(os.path.join(PASTA, "alertas"), "ab") as f:
                f.write(corpo.replace(b"\n", b" ") + b"\n")
            self.responder(200, {"ok": True})
            return
        if partes.path.startswith("/upload/storage/v1/b/") and partes.path.endswith("/o"):
            balde = partes.path.split("/")[5]
            consulta = parse_qs(partes.query)
            nome = consulta.get("name", [""])[0]
            if os.path.exists(os.path.join(PASTA, "recusar")):
                self.responder(403, {"error": {"code": 403, "message": "recusado pelo ensaio"}})
                return
            if self.headers.get("Authorization") != "Bearer token-de-ensaio" or consulta.get("uploadType") != ["media"] or not nome:
                self.responder(401, {"error": {"code": 401, "message": "pedido sem token ou sem nome"}})
                return
            with open(os.path.join(PASTA, "objetos", nome.replace("/", "__")), "wb") as f:
                f.write(corpo)
            with open(os.path.join(PASTA, "recebidos"), "a", encoding="utf-8") as f:
                f.write(f"{balde} {nome}\n")
            self.responder(200, {"kind": "storage#object", "bucket": balde, "name": nome, "size": str(len(corpo))})
            return
        self.responder(404, {"error": "rota desconhecida"})

HTTPServer(("127.0.0.1", 9911), Falso).serve_forever()
PYEOF
python3 /tmp/ensaio/falso.py "$FALSO" > /tmp/ensaio/falso.log 2>&1 &
for _ in $(seq 1 20); do
  if curl -s -m 2 -o /dev/null http://127.0.0.1:9911/; then break; fi
  sleep 0.5
done

titulo "1. montar.sh numa máquina limpa"
# O ensaio não tem cliente do Google nem chave de envio: pede o conector aberto com todas
# as letras. Sem o pedido o montar.sh para (conferido em 3b).
montar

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

titulo "2a. usuários separados: o conector não lê o que é do login"
confere "o serviço de conta ativo e respondendo" bash -c "systemctl is-active --quiet conta && curl -fsS -m 5 http://127.0.0.1:3010/saude"
confere "o serviço de conta roda como advocacia-conta" test "$(dono_do_processo conta)" = advocacia-conta
confere "o conector roda como advocacia-mcp" test "$(dono_do_processo vade-mecum-mcp)" = advocacia-mcp
confere "o usuário do conector não tem shell" test "$(getent passwd advocacia-mcp | cut -d: -f7)" = /usr/sbin/nologin
confere "o usuário do conector não tem sudo" bash -c "! sudo -l -U advocacia-mcp | grep -q NOPASSWD && ! runuser -u advocacia-mcp -- sudo -n true"
confere "o usuário do conector lê o código e executa o Bun" bash -c "cd / && runuser -u advocacia-mcp -- test -r '$CLONE/$VADE/src/http.ts' && runuser -u advocacia-mcp -- /srv/advocacia/.bun/bin/bun --version"
confere "o usuário do conector NÃO consegue escrever em nada do clone, do Bun nem do resto de /srv/advocacia" bash -c "[ -z \"\$(runuser -u advocacia-mcp -- find /srv/advocacia ! -type l -writable -print 2>/dev/null | head -n 1)\" ]"
confere "o usuário do conector NÃO cria arquivo no clone, na pasta do login nem ao lado do Bun" bash -c "! runuser -u advocacia-mcp -- touch '$CLONE/ferramentas/conta/src/escrita-de-ensaio' && ! runuser -u advocacia-mcp -- touch '$CLONE/implantacao/escrita-de-ensaio' && ! runuser -u advocacia-mcp -- touch /srv/advocacia/.bun/bin/escrita-de-ensaio"
confere "o usuário do conector NÃO altera o código do login nem o Bun" bash -c "! runuser -u advocacia-mcp -- sh -c 'echo x >> $CLONE/ferramentas/conta/src/servidor.ts' && ! runuser -u advocacia-mcp -- sh -c 'echo x >> /srv/advocacia/.bun/bin/bun'"
confere "o usuário do conector NÃO lê o banco das contas, o conta.env nem o interno.env" bash -c "! runuser -u advocacia-mcp -- cat '$BANCO' && ! runuser -u advocacia-mcp -- cat /etc/advocacia/conta.env && ! runuser -u advocacia-mcp -- cat /etc/advocacia/interno.env"
confere "o usuário do conector NÃO lê o ambiente do processo de conta nem alcança a raiz do processo" bash -c "! runuser -u advocacia-mcp -- cat /proc/\$(systemctl show -p MainPID --value conta)/environ && ! runuser -u advocacia-mcp -- ls /proc/\$(systemctl show -p MainPID --value conta)/root/"
confere "o usuário do conector NÃO lê a chave de leitura do site" bash -c "! runuser -u advocacia-mcp -- cat /srv/advocacia/.ssh/site_ed25519"
confere "o conector recebe o segredo interno pelo systemd" bash -c "grep -qa AA_SEGREDO_INTERNO /proc/\$(systemctl show -p MainPID --value vade-mecum-mcp)/environ"
confere "unidades do login e do vigia sem erro para o systemd" systemd-analyze verify /etc/systemd/system/conta.service /etc/systemd/system/vigia.service /etc/systemd/system/vigia.timer
confere "as duas unidades com o aperto ligado" bash -c "for u in conta vade-mecum-mcp; do [ \"\$(systemctl show \$u -p ProtectSystem --value) \$(systemctl show \$u -p NoNewPrivileges --value) \$(systemctl show \$u -p ProtectHome --value)\" = 'strict yes yes' ] || exit 1; done"
confere "o usuário do serviço de conta não tem shell" test "$(getent passwd advocacia-conta | cut -d: -f7)" = /usr/sbin/nologin
confere "o banco das contas: de advocacia-conta, modo 600, em pasta 700" test "$(stat -c '%U %a' "$BANCO") $(stat -c '%U %a' /var/lib/advocacia-conta)" = "advocacia-conta 600 advocacia-conta 700"
confere "nada nas pastas do login é de outro usuário nem aberto a grupo ou a outros" test -z "$(find /var/lib/advocacia-conta "$COPIAS" \( ! -user advocacia-conta -o -perm /077 \) -print -quit)"
confere "o conta.env: do root, lido só pelo grupo do serviço de conta" test "$(stat -c '%U %G %a' /etc/advocacia/conta.env)" = "root advocacia-conta 640"
confere "o interno.env: só do root" test "$(stat -c '%U %G %a' /etc/advocacia/interno.env)" = "root root 600"
confere "o usuário advocacia NÃO lê o banco das contas" bash -c "! runuser -u advocacia -- cat '$BANCO'"
confere "o usuário advocacia NÃO lista a pasta do banco" bash -c "! runuser -u advocacia -- ls /var/lib/advocacia-conta"
confere "o usuário advocacia NÃO lê o conta.env" bash -c "! runuser -u advocacia -- cat /etc/advocacia/conta.env"
confere "o usuário advocacia NÃO lê o interno.env" bash -c "! runuser -u advocacia -- cat /etc/advocacia/interno.env"
confere "o usuário advocacia NÃO lê o ambiente do processo de conta" bash -c "! runuser -u advocacia -- cat /proc/\$(systemctl show -p MainPID --value conta)/environ"
confere "o usuário do vigia também não lê o banco nem o conta.env" bash -c "! runuser -u advocacia-vigia -- cat '$BANCO' && ! runuser -u advocacia-vigia -- cat /etc/advocacia/conta.env"
confere "o serviço de conta lê o conta.env e não o altera" bash -c "runuser -u advocacia-conta -- cat /etc/advocacia/conta.env && ! runuser -u advocacia-conta -- touch /etc/advocacia/conta.env"
confere "o serviço de conta não escreve no clone" bash -c "! runuser -u advocacia-conta -- touch '$CLONE/ferramentas/conta/src/escrita-de-ensaio'"

titulo "2b. cópia de segurança do banco das contas"
confere "timer da cópia habilitado e ativo" bash -c "systemctl is-enabled --quiet copia-conta.timer && systemctl is-active --quiet copia-conta.timer"
confere "unidades da cópia sem erro para o systemd" systemd-analyze verify /etc/systemd/system/copia-conta.service /etc/systemd/system/copia-conta.timer
confere "rodar a cópia uma vez termina bem" partir copia-conta.service
copia_feita="$(find "$COPIAS" -maxdepth 1 -type f -name 'conta-*.sqlite' | head -n 1)"
copia_feita="${copia_feita:-$COPIAS/nenhuma-copia}"
conferir_copia() { como_conta bash -c "cd $CLONE/ferramentas/conta && /srv/advocacia/.bun/bin/bun run src/copia.ts conferir '$1'"; }
confere "a cópia gerou um arquivo, e só um" test "$(find "$COPIAS" -mindepth 1 | wc -l)" = 1
confere "a cópia abre, passa no exame do SQLite e tem a tabela das contas" conferir_copia "$copia_feita"
confere "a cópia roda como advocacia-conta" test "$(systemctl show copia-conta.service -p User --value)" = advocacia-conta
confere "pasta das cópias: do usuário do serviço de conta, modo 700" test "$(stat -c '%U %a' "$COPIAS")" = "advocacia-conta 700"
confere "arquivo da cópia: do usuário do serviço de conta, modo 600" test "$(stat -c '%U %a' "$copia_feita" 2>/dev/null)" = "advocacia-conta 600"
confere "o usuário advocacia NÃO lê a cópia nem lista a pasta das cópias" bash -c "! runuser -u advocacia -- cat '$copia_feita' && ! runuser -u advocacia -- ls '$COPIAS'"
confere "o usuário do conector NÃO lê a cópia nem lista a pasta das cópias" bash -c "! runuser -u advocacia-mcp -- cat '$copia_feita' && ! runuser -u advocacia-mcp -- ls '$COPIAS'"
confere "sem destino de fora: a marca diz que a cópia de hoje é só local" bash -c "grep -qx 'local=$(date +%F)' $MARCA && grep -qx 'fora=so-local' $MARCA"
confere "sem destino de fora: o registro diz que a cópia é só local" bash -c "journalctl -u copia-conta.service --no-pager | grep -q 'a cópia é só local'"
confere "a marca da cópia é legível pelo vigia e só tem a data e o estado do envio" bash -c "runuser -u advocacia-vigia -- cat $MARCA > /tmp/ensaio/marca-lida && [ \"\$(grep -cE '^(local|fora)=' /tmp/ensaio/marca-lida)\" = 2 ] && [ \"\$(wc -l < /tmp/ensaio/marca-lida)\" = 2 ]"
confere "o serviço de conta segue atendendo depois da cópia" curl -fsS -m 5 http://127.0.0.1:3010/saude
confere "clone limpo depois da cópia" test -z "$(git -C "$CLONE" status --porcelain)"

titulo "2c. vigia numa máquina com o conector aberto"
mkdir -p /tmp/ensaio/vigia-a-parte; chown advocacia-vigia /tmp/ensaio/vigia-a-parte
saida=0; vigia_a_parte || saida=$?
confere "conector aberto sem o vigia saber: sai com 1 e diz que o conector está aberto" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (mcp-aberto)' /tmp/ensaio/vigia-a-parte.txt"
saida=0; vigia_a_parte VIGIA_MCP_ABERTO=1 || saida=$?
confere "conector aberto a pedido (VIGIA_MCP_ABERTO=1): o vigia sai com 0" test "$saida" = 0

titulo "2d. cópia fora da máquina, contra um servidor falso"
printf 'AA_COPIA_DESTINO=gs://balde-de-ensaio/contas\nAA_COPIA_METADADOS=http://127.0.0.1:9911/token\nAA_COPIA_API=http://127.0.0.1:9911\n' > /etc/advocacia/copia.env
confere "com destino de fora: a cópia termina bem" partir copia-conta.service
confere "o balde recebeu um objeto, e só um, com o prefixo e a data no nome" bash -c "[ \"\$(wc -l < $FALSO/recebidos)\" = 1 ] && grep -qE '^balde-de-ensaio contas/conta-$(date +%F)-[0-9]{6}Z\.sqlite\$' $FALSO/recebidos"
confere "o que chegou ao balde é a cópia local, byte a byte" bash -c "cmp \"\$(find $FALSO/objetos -type f | head -n 1)\" '$copia_feita'"
confere "a marca diz que a cópia foi enviada" grep -qx 'fora=enviada' "$MARCA"
confere "o token não ficou no registro da cópia" bash -c "! journalctl -u copia-conta.service --no-pager | grep -q 'token-de-ensaio'"
touch "$FALSO/recusar"
saida=0; partir copia-conta.service || saida=$?
confere "envio recusado: a unidade termina com erro" test "$saida" != 0
confere "envio recusado: a unidade aparece em falha" systemctl is-failed --quiet copia-conta.service
confere "envio recusado: a cópia local continua lá e boa" conferir_copia "$copia_feita"
confere "envio recusado: a marca diz que o envio falhou, com a cópia local de hoje" bash -c "grep -qx 'local=$(date +%F)' $MARCA && grep -qx 'fora=falhou' $MARCA"
confere "envio recusado: nada novo chegou ao balde" test "$(wc -l < "$FALSO/recebidos")" = 1
rm -f "$FALSO/recusar"
printf 'AA_COPIA_DESTINO=gs://balde-de-ensaio/contas\nAA_COPIA_METADADOS=http://127.0.0.1:9/token\nAA_COPIA_API=http://127.0.0.1:9911\n' > /etc/advocacia/copia.env
saida=0; partir copia-conta.service || saida=$?
confere "sem servidor de metadados: a unidade termina com erro e a cópia local fica" bash -c "[ '$saida' != 0 ] && [ -s '$copia_feita' ]"
printf 'AA_COPIA_DESTINO=balde-sem-gs\n' > /etc/advocacia/copia.env
saida=0; partir copia-conta.service || saida=$?
confere "destino mal escrito: a unidade termina com erro" test "$saida" != 0
rm -f /etc/advocacia/copia.env
confere "sem o arquivo de destino: a cópia volta a ser só local e termina bem" bash -c "systemctl reset-failed copia-conta.service 2>/dev/null; systemctl start copia-conta.service && grep -qx 'fora=so-local' $MARCA"
confere "a cópia segue sendo um arquivo só na pasta" test "$(find "$COPIAS" -mindepth 1 | wc -l)" = 1

titulo "3. rodar o montar.sh de novo não reinicia o que não mudou"
antes="$(inicio vade-mecum-mcp) $(inicio conta) $(inicio caixa-de-entrada) $(systemctl show caddy -p MainPID --value)"
printf 'Host posto-a-mao\n  HostName exemplo.invalid\n' >> /srv/advocacia/.ssh/config
saida=0; montar > /tmp/ensaio/segunda-montagem.txt 2>&1 || saida=$?
confere "a segunda montagem termina bem" test "$saida" = 0
confere "segunda montagem: o MCP, o serviço de conta, a caixa de entrada e o Caddy não foram reiniciados" test "$antes" = "$(inicio vade-mecum-mcp) $(inicio conta) $(inicio caixa-de-entrada) $(systemctl show caddy -p MainPID --value)"
confere "segunda montagem: nenhum acerto de dono foi preciso" bash -c "! grep -q 'dono e modo acertados' /tmp/ensaio/segunda-montagem.txt"
confere "segunda montagem: os quatro timers seguem ativos" systemctl is-active --quiet atualizar.timer atualizar-site.timer copia-conta.timer vigia.timer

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

titulo "3c. máquina montada antes dos usuários separados: a montagem acerta dono e modo sem perder dado"
# Refaz o estado antigo: o serviço rodando como `advocacia`, dono do banco e das cópias,
# banco legível pelo grupo, conta.env só do root, e uma pasta deixada pelo root.
systemctl stop conta
sed -i -e 's/^User=advocacia-conta$/User=advocacia/' -e '/^Group=advocacia-conta$/d' /etc/systemd/system/conta.service
systemctl daemon-reload
chown -R advocacia:advocacia /var/lib/advocacia-conta "$COPIAS"
chmod 644 "$BANCO"
mkdir -p /var/lib/advocacia-conta/antes-da-restauracao
echo "guardado" > /var/lib/advocacia-conta/antes-da-restauracao/arquivo-antigo
chown root:root /etc/advocacia /etc/advocacia/conta.env; chmod 700 /etc/advocacia; chmod 600 /etc/advocacia/conta.env
systemctl start conta
for _ in $(seq 1 30); do
  if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3010/saude; then break; fi
  sleep 1
done
confere "estado antigo refeito: o serviço de conta roda como advocacia e o conector lê o banco" bash -c "[ \"\$(stat -c %U /proc/\$(systemctl show -p MainPID --value conta))\" = advocacia ] && runuser -u advocacia -- head -c 16 '$BANCO'"
inode_antes="$(stat -c %i "$BANCO")"
antes="$(inicio vade-mecum-mcp)"
saida=0; montar > /tmp/ensaio/montagem-de-maquina-antiga.txt 2>&1 || saida=$?
confere "máquina antiga: a montagem termina bem" test "$saida" = 0
confere "máquina antiga: a montagem diz que acertou dono e modo" grep -q 'dono e modo acertados' /tmp/ensaio/montagem-de-maquina-antiga.txt
confere "máquina antiga: tudo nas pastas do login passou a advocacia-conta, fechado a grupo e a outros" test -z "$(find /var/lib/advocacia-conta "$COPIAS" \( ! -user advocacia-conta -o ! -group advocacia-conta -o -perm /077 \) -print -quit)"
confere "máquina antiga: o banco é o mesmo arquivo, sem cópia nem troca" test "$inode_antes" = "$(stat -c %i "$BANCO")"
confere "máquina antiga: o banco abre, passa no exame do SQLite e tem a tabela das contas" conferir_copia "$BANCO"
confere "máquina antiga: o que estava guardado ao lado do banco continua lá" grep -qx guardado /var/lib/advocacia-conta/antes-da-restauracao/arquivo-antigo
confere "máquina antiga: a cópia já feita continua lá e boa" conferir_copia "$copia_feita"
confere "máquina antiga: o serviço de conta voltou, como advocacia-conta" bash -c "curl -fsS -m 5 http://127.0.0.1:3010/saude && [ \"\$(stat -c %U /proc/\$(systemctl show -p MainPID --value conta))\" = advocacia-conta ]"
confere "máquina antiga: o conta.env voltou a root, grupo advocacia-conta, 640" test "$(stat -c '%U %G %a' /etc/advocacia/conta.env)" = "root advocacia-conta 640"
confere "máquina antiga: o usuário advocacia não lê mais o banco, a cópia nem o conta.env" bash -c "! runuser -u advocacia -- cat '$BANCO' && ! runuser -u advocacia -- cat '$copia_feita' && ! runuser -u advocacia -- cat /etc/advocacia/conta.env"
confere "máquina antiga: o MCP não foi reiniciado pelo acerto" test "$antes" = "$(inicio vade-mecum-mcp)"
confere "máquina antiga: o timer da cópia voltou a ficar ativo" systemctl is-active --quiet copia-conta.timer
confere "máquina antiga: a trava da atualização foi solta" como flock -n /srv/advocacia/.atualizacao/trava true
antes="$(inicio vade-mecum-mcp) $(inicio conta) $(inicio caixa-de-entrada)"
saida=0; montar > /tmp/ensaio/montagem-depois-do-acerto.txt 2>&1 || saida=$?
confere "montagem seguinte: termina bem, sem acerto e sem reinício" bash -c "[ '$saida' = 0 ] && ! grep -q 'dono e modo acertados' /tmp/ensaio/montagem-depois-do-acerto.txt && [ '$antes' = \"\$(systemctl show vade-mecum-mcp -p ActiveEnterTimestampMonotonic --value) \$(systemctl show conta -p ActiveEnterTimestampMonotonic --value) \$(systemctl show caixa-de-entrada -p ActiveEnterTimestampMonotonic --value)\" ]"
rm -rf /var/lib/advocacia-conta/antes-da-restauracao

titulo "3d. montagem interrompida: unidade nova instalada e o conector ainda com o usuário antigo"
# Refaz o meio de uma montagem que caiu: a unidade no disco já é a nova, e o processo de pé
# ainda é o de antes, rodando como `advocacia`.
cp /etc/systemd/system/vade-mecum-mcp.service /tmp/ensaio/unidade-do-mcp
sed -i -e 's/^User=advocacia-mcp$/User=advocacia/' -e '/^Group=advocacia-mcp$/d' /etc/systemd/system/vade-mecum-mcp.service
systemctl daemon-reload; systemctl restart vade-mecum-mcp
bash "$RAIZ/implantacao/conferir.sh" http://127.0.0.1:8080 180 >/dev/null 2>&1 || true
cp /tmp/ensaio/unidade-do-mcp /etc/systemd/system/vade-mecum-mcp.service
systemctl daemon-reload
confere "estado refeito: unidade nova no disco, conector ainda como advocacia" bash -c "[ \"\$(stat -c %U /proc/\$(systemctl show -p MainPID --value vade-mecum-mcp))\" = advocacia ] && grep -q '^User=advocacia-mcp\$' /etc/systemd/system/vade-mecum-mcp.service"
antes="$(inicio conta)"
saida=0; montar > /tmp/ensaio/montagem-interrompida.txt 2>&1 || saida=$?
confere "montagem interrompida: a rodada seguinte termina bem" test "$saida" = 0
confere "montagem interrompida: o conector passou a rodar como advocacia-mcp" test "$(dono_do_processo vade-mecum-mcp)" = advocacia-mcp
confere "montagem interrompida: o conector atende" bash "$RAIZ/implantacao/conferir.sh" http://mcp.localhost 30
confere "montagem interrompida: o serviço de conta não foi reiniciado" test "$antes" = "$(inicio conta)"
chmod o+w "$CLONE/CONTRIBUTING.md"
antes="$(inicio vade-mecum-mcp)"
saida=0; montar > /tmp/ensaio/montagem-com-arquivo-aberto.txt 2>&1 || saida=$?
confere "arquivo do clone com escrita para todos: a montagem para com erro e diz qual" bash -c "[ '$saida' = 1 ] && grep -q 'CONTRIBUTING.md' /tmp/ensaio/montagem-com-arquivo-aberto.txt"
confere "arquivo do clone com escrita para todos: o conector não foi tocado" test "$antes" = "$(inicio vade-mecum-mcp)"
chmod o-w "$CLONE/CONTRIBUTING.md"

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

titulo "8. vigia de saúde: tudo certo sai com 0; falha dá um aviso só; a volta dá o de normalizado"
# O vigia confere o pedido de login. O ensaio liga o login com um cliente do Google de
# mentira (ninguém entra com ele), e a montagem passa a valer sem o pedido do conector aberto.
sleep 1
printf 'GOOGLE_CLIENT_ID=cliente-de-ensaio\nGOOGLE_CLIENT_SECRET=segredo-de-ensaio\n' >> /etc/advocacia/conta.env
antes="$(inicio conta)"
saida=0
AA_ORIGEM="$ORIGEM" AA_BRANCH=ensaio \
  AA_NOME_MCP=http://mcp.localhost AA_NOME_SITE=http://site.localhost AA_NOME_WWW=http://www.localhost AA_NOME_CONTA=http://conta.localhost \
  bash "$RAIZ/implantacao/montar.sh" > /tmp/ensaio/montagem-com-login.txt 2>&1 || saida=$?
confere "com como entrar no conta.env: a montagem termina bem sem o pedido do conector aberto" test "$saida" = 0
confere "conta.env editado à mão: a montagem reiniciou o serviço de conta" test "$antes" != "$(inicio conta)"
confere "timer do vigia habilitado e ativo" bash -c "systemctl is-enabled --quiet vigia.timer && systemctl is-active --quiet vigia.timer"
confere "o vigia roda como advocacia-vigia" test "$(systemctl show vigia.service -p User --value)" = advocacia-vigia
# Até aqui o timer rodou o vigia com o conector aberto, e ele deu falha (é o que se espera
# dele). O ensaio para o timer, limpa esse estado e passa a chamar a unidade à mão.
systemctl stop vigia.timer
while systemctl is-active --quiet vigia.service || [ "$(systemctl show vigia.service -p ActiveState --value)" = activating ]; do sleep 1; done
rm -f /var/lib/advocacia-vigia/avisado
systemctl reset-failed vigia.service 2>/dev/null || true
# A marca da cópia não fica por conta do que as seções anteriores deixaram: uma cópia
# agora, sem destino de fora, deixa a de hoje como boa e só local.
rm -f /etc/advocacia/copia.env
confere "antes do vigia: cópia de hoje feita, só local" bash -c "systemctl reset-failed copia-conta.service 2>/dev/null; systemctl start copia-conta.service && grep -qx 'local=$(date +%F)' $MARCA && grep -qx 'fora=so-local' $MARCA"
printf 'AA_ALERTA_URL=http://127.0.0.1:9911/alerta\nVIGIA_ESPERA=2\nVIGIA_DISCO_MAX=99\n' > /etc/advocacia/vigia.env
: > "$FALSO/alertas"
avisos() { wc -l < "$FALSO/alertas"; }

saida=0; partir vigia.service || saida=$?
confere "tudo certo: o vigia sai com 0" test "$saida" = 0
confere "tudo certo: o registro diz o que foi conferido" bash -c "journalctl -u vigia.service --no-pager -n 5 | grep -q 'ok: login, documentos, chaves'"
confere "tudo certo: nenhum aviso enviado" test "$(avisos)" = 0

systemctl stop conta
saida=0; partir vigia.service || saida=$?
confere "serviço de conta parado: o vigia sai com erro" test "$saida" != 0
confere "serviço de conta parado: a unidade aparece em falha" systemctl is-failed --quiet vigia.service
confere "serviço de conta parado: um aviso só, em JSON com o campo text, dizendo o que falhou" bash -c "[ \"\$(wc -l < $FALSO/alertas)\" = 1 ] && python3 -c 'import json,sys; t=json.loads(open(sys.argv[1], encoding=\"utf-8\").readline())[\"text\"]; sys.exit(0 if \"serviço de conta\" in t and \"falha\" in t else 1)' $FALSO/alertas"
saida=0; partir vigia.service || saida=$?
confere "rodada seguinte com a mesma falha: erro de novo, e nenhum aviso novo" bash -c "[ '$saida' != 0 ] && [ \"\$(wc -l < $FALSO/alertas)\" = 1 ]"

systemctl start conta
for _ in $(seq 1 30); do
  if curl -fsS -m 3 -o /dev/null http://127.0.0.1:3010/saude; then break; fi
  sleep 1
done
saida=0; partir vigia.service || saida=$?
confere "serviço de conta de volta: o vigia sai com 0" test "$saida" = 0
confere "serviço de conta de volta: saiu o aviso de volta ao normal, e só ele" bash -c "[ \"\$(wc -l < $FALSO/alertas)\" = 2 ] && tail -n 1 $FALSO/alertas | grep -q 'voltou ao normal'"
saida=0; partir vigia.service || saida=$?
confere "rodada seguinte, tudo certo: sai com 0 e nenhum aviso novo" bash -c "[ '$saida' = 0 ] && [ \"\$(wc -l < $FALSO/alertas)\" = 2 ]"

# As conferências da máquina, chamando o script direto, com estado à parte e sem aviso.
saida=0; vigia_a_parte VIGIA_DISCO_MAX=1 || saida=$?
confere "disco acima do limite: o vigia sai com 1 e diz que é o disco" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (disco)' /tmp/ensaio/vigia-a-parte.txt"
printf 'local=2020-01-01\nfora=so-local\n' > /tmp/ensaio/marca-velha
saida=0; vigia_a_parte COPIA_MARCA=/tmp/ensaio/marca-velha || saida=$?
confere "cópia velha: o vigia sai com 1 e diz que falta a cópia" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (copia-do-banco)' /tmp/ensaio/vigia-a-parte.txt"
printf 'local=%s\nfora=falhou\n' "$(date +%F)" > /tmp/ensaio/marca-velha
saida=0; vigia_a_parte COPIA_MARCA=/tmp/ensaio/marca-velha || saida=$?
confere "envio da cópia falhou: o vigia sai com 1 e diz que a cópia não foi para fora" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (copia-para-fora)' /tmp/ensaio/vigia-a-parte.txt"
saida=0; vigia_a_parte COPIA_MARCA=/tmp/ensaio/marca-que-nao-existe || saida=$?
confere "sem marca de cópia: o vigia sai com 1" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (copia-do-banco)' /tmp/ensaio/vigia-a-parte.txt"
saida=0; vigia_a_parte || saida=$?
confere "chamado direto, tudo certo: o vigia sai com 0" test "$saida" = 0
saida=0; vigia_a_parte VIGIA_MCP_ABERTO=1 || saida=$?
confere "conector com login e o vigia avisado de que estaria aberto: sai com 1" bash -c "[ '$saida' = 1 ] && grep -q 'FALHA (mcp-pede-login)' /tmp/ensaio/vigia-a-parte.txt"

# Endereço de aviso configurado no meio de uma falha: o primeiro aviso tem de sair.
saida=0; vigia_a_parte VIGIA_DISCO_MAX=1 || saida=$?
confere "falha sem endereço de aviso: sai com 1 e nada fica anotado como avisado" bash -c "[ '$saida' = 1 ] && [ ! -e /tmp/ensaio/vigia-a-parte/avisado ] && [ \"\$(wc -l < $FALSO/alertas)\" = 2 ]"
saida=0; vigia_com_estado VIGIA_DISCO_MAX=1 AA_ALERTA_URL=http://127.0.0.1:9911/alerta || saida=$?
confere "endereço configurado com a falha ainda ativa: o aviso sai na rodada seguinte" bash -c "[ '$saida' = 1 ] && [ \"\$(wc -l < $FALSO/alertas)\" = 3 ] && tail -n 1 $FALSO/alertas | grep -q 'disco' && [ -s /tmp/ensaio/vigia-a-parte/avisado ]"
saida=0; vigia_com_estado VIGIA_DISCO_MAX=1 AA_ALERTA_URL=http://127.0.0.1:9911/alerta || saida=$?
confere "mesma falha de novo: nenhum aviso novo" bash -c "[ '$saida' = 1 ] && [ \"\$(wc -l < $FALSO/alertas)\" = 3 ]"
saida=0; vigia_com_estado VIGIA_DISCO_MAX=1 AA_ALERTA_URL=http://127.0.0.1:9/fora-do-ar VIGIA_MCP_ABERTO=1 || saida=$?
confere "falha nova e o aviso não sai: o estado não muda, para a rodada seguinte tentar de novo" bash -c "[ '$saida' = 1 ] && [ \"\$(cat /tmp/ensaio/vigia-a-parte/avisado)\" = disco ]"
saida=0; vigia_com_estado AA_ALERTA_URL=http://127.0.0.1:9911/alerta || saida=$?
confere "falha resolvida: sai o aviso de volta ao normal" bash -c "[ '$saida' = 0 ] && [ \"\$(wc -l < $FALSO/alertas)\" = 4 ] && tail -n 1 $FALSO/alertas | grep -q 'voltou ao normal' && [ ! -e /tmp/ensaio/vigia-a-parte/avisado ]"

# Nome que aceita a conexão e não responde: o vigia tem de terminar sozinho, com erro e
# com o aviso enviado, dentro do prazo da unidade, em vez de ser morto pelo systemd.
python3 -c 'import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", 9933)); s.listen(64)
abertas = []
while True:
    abertas.append(s.accept()[0])' > /tmp/ensaio/mudo.log 2>&1 &
sleep 1
printf 'AA_ALERTA_URL=http://127.0.0.1:9911/alerta\nVIGIA_DISCO_MAX=99\nAA_NOME_MCP=http://127.0.0.1:9933\nAA_NOME_CONTA=http://127.0.0.1:9933\n' > /etc/advocacia/vigia.env
comeco="$(date +%s)"
saida=0; partir vigia.service || saida=$?
levou=$(( $(date +%s) - comeco ))
confere "nomes que não respondem: o vigia termina sozinho com erro, sem ser morto pelo prazo da unidade (levou ${levou}s)" bash -c "[ '$saida' != 0 ] && [ \"\$(systemctl show vigia.service -p Result --value)\" = exit-code ] && [ '$levou' -lt 200 ]"
confere "nomes que não respondem: a segunda conferência aconteceu, com a espera padrão" bash -c "journalctl -u vigia.service --no-pager -n 30 | grep -q 'conferindo de novo em 30s'"
confere "nomes que não respondem: o aviso saiu, dizendo que o conector não respondeu" bash -c "[ \"\$(wc -l < $FALSO/alertas)\" = 5 ] && tail -n 1 $FALSO/alertas | grep -q 'respondeu 000'"
printf 'AA_ALERTA_URL=http://127.0.0.1:9911/alerta\nVIGIA_ESPERA=2\nVIGIA_DISCO_MAX=99\n' > /etc/advocacia/vigia.env

titulo "resultado"
if [ "$falhas" -gt 0 ]; then
  echo "$falhas conferência(s) falharam."
  echo; echo "--- journal do atualizar e do MCP (últimas linhas)"
  journalctl -u vade-mecum-mcp -u atualizar.service -u caddy --no-pager -n 60 || true
  echo; echo "--- journal do serviço de conta e da cópia (últimas linhas)"
  journalctl -u conta -u copia-conta.service --no-pager -n 40 || true
  echo; echo "--- journal do vigia (últimas linhas)"
  journalctl -u vigia.service --no-pager -n 40 || true
  for arquivo in montagem-sem-pedido segunda-montagem montagem-de-maquina-antiga montagem-depois-do-acerto montagem-interrompida montagem-com-arquivo-aberto montagem-com-login vigia-a-parte; do
    echo; echo "--- /tmp/ensaio/$arquivo.txt (últimas linhas)"
    tail -n 40 "/tmp/ensaio/$arquivo.txt" 2>/dev/null || true
  done
  echo; echo "--- o que o servidor falso recebeu"
  cat "$FALSO/recebidos" "$FALSO/alertas" 2>/dev/null || true
  exit 1
fi
echo "todas as conferências passaram."
