#!/usr/bin/env bash
# Monta o ZIP do plugin no formato que platform.openai.com/plugins aceita.
# Uso: ferramentas/manutencao/empacotar-plugin-openai.sh [destino.zip]
#
# O repositório guarda o plugin no formato que o Codex lê direto do clone
# (.codex-plugin/plugin.json, skills em .codex-plugin/skills/<n.n-nome>/ e o
# servidor MCP dentro do manifesto). O envio à OpenAI pede outra disposição:
# skills/<nome>/SKILL.md na raiz, .mcp.json na raiz com a autenticação
# declarada, e o manifesto apontando para os dois. Este script faz a conversão;
# nada aqui é editado à mão.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DESTINO="${1:-$RAIZ/advocacia-aberta-plugin.zip}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PACOTE="$TMP/advocacia-aberta"
mkdir -p "$PACOTE/.codex-plugin" "$PACOTE/skills" "$PACOTE/assets"

for dir in "$RAIZ"/.codex-plugin/skills/*/; do
  nome="$(sed -n 's/^name:[[:space:]]*//p' "$dir/SKILL.md" | head -1)"
  [ -n "$nome" ] || { echo "skill sem name: $dir" >&2; exit 1; }
  mkdir -p "$PACOTE/skills/$nome"
  cp -R "$dir". "$PACOTE/skills/$nome/"
done
cp "$RAIZ"/.codex-plugin/assets/* "$PACOTE/assets/"
cp "$RAIZ/LICENSE" "$PACOTE/LICENSE"

python3 - "$RAIZ/.codex-plugin/plugin.json" "$PACOTE" <<'PY'
import json, sys
origem, pacote = sys.argv[1], sys.argv[2]
m = json.load(open(origem, encoding="utf-8"))
servidores = {}
for chave, s in m["mcpServers"].items():
    servidores[chave] = {
        "url": s["url"],
        "extensions": {"com.openai": {"auth": {"type": "none"}}},
    }
json.dump({"mcpServers": servidores}, open(pacote + "/.mcp.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=2)
m["mcpServers"] = "./.mcp.json"
m["skills"] = "./skills/"
json.dump(m, open(pacote + "/.codex-plugin/plugin.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=2)
PY

rm -f "$DESTINO"
(cd "$PACOTE" && zip -qr "$DESTINO" . -x '.DS_Store')
echo "Pacote em $DESTINO"
unzip -l "$DESTINO" | tail -1
