#!/usr/bin/env python3
"""Escreve, com IA, o resumo de cada lei nova que mudou a base, para quem advoga.

A unidade é a lei nova, e não o diploma alterado: a Lei 15.601/2026 mexe na CLT e na Lei
8.212, e sai num resumo só. O texto da lei continua vindo da fonte oficial, sem IA; o que
a IA escreve fica separado, em `base-juridica/resumos.json`, com o modelo e a data.

Roda numa máquina com o Claude Code conectado (`claude`), depois de atualizar_sozinho.py:

    python3 ferramentas/manutencao/resumir_novidades.py              # só o que falta
    python3 ferramentas/manutencao/resumir_novidades.py --publicar
    python3 ferramentas/manutencao/resumir_novidades.py --refazer "Lei nº 15.587, de 2026"
"""

from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import atualizar_sozinho as auto  # noqa: E402

RESUMOS = auto.ROOT / "base-juridica" / "resumos.json"
NOVIDADES = auto.ROOT / "base-juridica" / "novidades.json"
PRIMEIRA_LEI = "2026-01-01"  # o registro de resumos começa em 2026
DADOS = auto.ROOT / "ferramentas" / "pesquisa" / "vade-mecum" / "data"
LEIS = DADOS / "leis_publicadas.json"
MODELO = "claude-sonnet-5-6"
SIGNIFICADO = (
    "Resumos escritos por IA, um por lei nova que mudou a base. O texto da lei está em "
    "novidades.json e na fonte oficial, sem IA. noticias traz só endereço que respondeu."
)

PEDIDO = """Você escreve para advogados brasileiros sobre a {norma}. Abaixo estão o texto da lei nova,
como o Planalto publica, e os artigos de leis que ela mudou, com o antes e o depois.

Faça duas coisas:
1. Resuma o que a lei muda, usando somente esses textos. Pena, prazo, percentual, data e requisito
   saem exatamente como estão ali. Texto riscado ou vetado não vale. A parte da lei que não aparece
   nos artigos comparados também conta, se for importante.
2. Procure na web de uma a três notícias ou artigos sobre a {norma}. Prefira ConJur, Migalhas,
   Agência Senado, Agência Câmara e tribunais. Use só endereço que apareceu na busca e que trate
   desta lei. Se não achar, devolva a lista vazia.

Se a mudança dos artigos veio de outra lei, e a {norma} só é citada neles, responda apenas
{{"sem_mudanca": true}}. Senão, responda apenas com um JSON, sem cerca de código:
{{"titulo": "a regra nova mais importante, em até 90 caracteres, sem o número da lei",
 "resumo": "duas ou três frases curtas: o que mudou e quem sente isso na prática",
 "areas": ["uma ou duas áreas do Direito"],
 "publicada_em": "AAAA-MM-DD, a data da publicação da lei no Diário Oficial; vazio se o texto não disser",
 "vacatio_legis": "o prazo entre a publicação e a entrada em vigor, como a lei o escreve (ex.: 2 meses); vazio se ela vale na publicação",
 "vigencia": "desde quando vale, com a data quando a lei permite calcular; se há datas diferentes, as principais",
 "comparacao": [{{"tema": "o assunto, em poucas palavras", "onde": "art. 30 da Lei 9.605", "era": "como era", "ficou": "como ficou",
   "vale_desde": "AAAA-MM-DD em que esta linha passou ou passa a valer; vazio se não der para calcular"}}],
 "atencao": "uma frase, só quando há consequência para caso em andamento ou prazo; senão, vazio",
 "noticias": [{{"titulo": "", "veiculo": "", "url": "", "data": "AAAA-MM-DD ou vazio"}}]}}

O que você escreve vai direto ao leitor da página, que não vê estes textos: nada sobre "os textos",
"o trecho" ou o que você recebeu. O título diz a regra ("jornada cai de 44 para 40 horas"), e nunca
que regras mudaram. O título também precisa resistir a um advogado desconfiado: se a lei só escreve o
que a prática já admitia, o verbo é "assegura" ou "prevê", e não "passa a ter"; mudança em etapas traz
a etapa que vale agora e a data da próxima; perdão, isenção ou multa diz de quê; número de anos não
pode ser lido como idade. A comparação tem até seis linhas, da mais importante para a menos, cada lado em
até 200 caracteres. Quando não havia regra antes, "era" diz "não havia regra"; data que ainda não chegou é "passa a valer em", e nunca "vale desde"; linha cujo texto
anterior você não tem fica de fora. Termo técnico só no sentido do foro: a conduta que ganha tipo penal
separado vira "crime autônomo"; "crime próprio" é o que exige qualidade do autor, como o peculato. Português simples, frases afirmativas, sem adjetivo de efeito.

"""


def mudancas_por_norma(lotes: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Junta, por lei nova, os artigos de todos os diplomas que ela mudou."""
    normas: dict[str, dict[str, Any]] = {}
    for lote in lotes:
        for item in lote["itens"]:
            for norma in item.get("normas") or []:
                grupo = normas.setdefault(norma, {"promovido_em": lote["promovido_em"], "itens": []})
                grupo["itens"].append({"diploma": lote["nome"], "arquivo": lote["arquivo"], **item})
    return normas


def leis_por_valer() -> dict[str, dict[str, Any]]:
    """As leis já publicadas que ainda vão mudar a base: o resumo sai no dia da publicação, e não no da vigência."""
    if not LEIS.exists():
        return {}
    diplomas = {}
    for caminho in DADOS.glob("lei_*.json"):
        meta = json.loads(caminho.read_text(encoding="utf-8"))["_meta"]
        diplomas[meta["codigo"]] = (caminho.name, meta["nome"])
    normas: dict[str, dict[str, Any]] = {}
    for m in json.loads(LEIS.read_text(encoding="utf-8"))["alteracoes"]:
        if m["publicada_em"] < PRIMEIRA_LEI or m["codigo"] not in diplomas:
            continue
        arquivo, diploma = diplomas[m["codigo"]]
        grupo = normas.setdefault(nome_da_norma(m["norma"]), {
            "promovido_em": m["publicada_em"], "publicada_em": m["publicada_em"], "datas": [], "itens": [],
            "clausula": m["clausula"],
        })
        grupo["datas"].append(m["vale_desde"])
        grupo["itens"].append({
            "diploma": diploma, "arquivo": arquivo, "id": m["artigo"], "rotulo": f"Art. {m['artigo']}",
            "tipo": m["tipo"], "antes": {"texto": texto_atual(arquivo, m["artigo"])}, "depois": {"texto": m["texto"]},
        })
    return normas


def nome_da_norma(curto: str) -> str:
    """ "Lei 15.582/2026" vira "Lei nº 15.582, de 2026", como em novidades.json."""
    nome, ano = curto.split("/")
    especie, numero = nome.rsplit(" ", 1)
    return f"{especie} nº {numero}, de {ano}"


def grupos_a_resumir() -> dict[str, dict[str, Any]]:
    """O que mudou na base manda; a lei que ainda não vale entra pelo que foi publicado, com as datas dela."""
    grupos = leis_por_valer()
    for norma, grupo in mudancas_por_norma(json.loads(NOVIDADES.read_text(encoding="utf-8"))["lotes"]).items():
        datas = {c: grupos[norma][c] for c in ("publicada_em", "datas", "clausula")} if norma in grupos else {}
        grupos[norma] = {**grupo, **datas}
    return grupos


def manter_publicacao(grupos: dict[str, dict[str, Any]], feitos: list[dict[str, Any]]) -> None:
    """Refazer o resumo não apaga a data de publicação já conhecida: a lei sumiria do dia em que muda."""
    for feito in feitos:
        grupo = grupos.get(feito["norma"])
        if grupo is not None and not grupo.get("publicada_em"):
            grupo["publicada_em"] = feito.get("publicada_em") or ""


def data_unica(grupo: dict[str, Any]) -> str:
    """A data em que a lei passa a valer, quando a cláusula dá uma só para a lei inteira."""
    if re.search(r"\b[IVX]+\s*[-–]", grupo.get("clausula") or ""):
        return ""
    datas = set(grupo.get("datas") or [])
    return datas.pop() if len(datas) == 1 else ""


def texto_atual(arquivo: str, artigo: str) -> str:
    dados = json.loads((DADOS / arquivo).read_text(encoding="utf-8"))
    return str(dados["artigos"].get(artigo, {}).get("texto", ""))[:8000]


@lru_cache(maxsize=256)
def versoes(arquivo: str) -> tuple[dict[str, Any], ...]:
    """Os artigos do diploma em cada versão gravada no Git, da mais nova para a mais velha."""
    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=auto.ROOT, capture_output=True, text=True, check=True).stdout

    caminho = (DADOS / arquivo).relative_to(auto.ROOT).as_posix()
    commits = git("log", "-12", "--format=%H", "--", caminho).split()
    return tuple(json.loads(git("show", f"{c}:{caminho}")).get("artigos") or {} for c in commits)


def texto_anterior(arquivo: str, artigo: str, norma: str) -> str:
    """O artigo inteiro na última versão em que esta lei ainda não o tinha mudado."""
    numero = re.search(r"nº ([\d.]+)", norma)
    for artigos in versoes(arquivo):
        texto = str((artigos.get(artigo) or {}).get("texto") or "")
        if numero and numero.group(1) not in texto:
            return texto[:8000]
    return ""


def endereco_da_lei(norma: str) -> str:
    """Onde o Planalto publica a lei nova. "Lei nº 15.601, de 2026" fica em .../2026/lei/l15601.htm."""
    achado = re.match(r"(.+?) nº ([\d.]+), de (\d{4})", norma)
    if not achado:
        return ""
    tipo, numero, ano = achado.group(1).lower(), achado.group(2).replace(".", ""), int(achado.group(3))
    raiz = "https://www.planalto.gov.br/ccivil_03"
    inicio = 2023 + 4 * ((ano - 2023) // 4)
    pasta = f"{raiz}/_ato{inicio}-{inicio + 3}/{ano}"
    if tipo.startswith("emenda"):
        return f"{raiz}/constituicao/Emendas/Emc/emc{numero}.htm"
    if tipo.startswith("lei complementar"):
        return f"{raiz}/leis/lcp/lcp{numero}.htm"
    if tipo.startswith("medida"):
        return f"{pasta}/mpv/mpv{numero}.htm"
    return f"{pasta}/lei/l{numero}.htm" if tipo == "lei" else ""


def texto_da_lei(norma: str) -> str:
    url = endereco_da_lei(norma)
    if not url:
        return ""
    with tempfile.TemporaryDirectory() as pasta:
        destino = Path(pasta) / "lei.htm"
        try:
            # O mesmo download da coleta, com a identificação do projeto e o limite de domínio oficial.
            auto.base.baixar(url, destino)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            return ""
        conteudo = destino.read_bytes()
    try:
        bruto = conteudo.decode("utf-8")
    except UnicodeDecodeError:
        bruto = conteudo.decode("cp1252", errors="replace")
    bruto = re.sub(r"(?is)<(script|style|strike|s|del)\b.*?</\1>", " ", bruto)
    texto = html.unescape(re.sub(r"<[^>]+>", " ", bruto))
    return re.sub(r"\s+", " ", texto).strip()[:60000]


def ler_json(resposta: str) -> dict[str, Any]:
    achado = re.search(r"\{.*\}", resposta, re.S)
    if not achado:
        raise ValueError("a resposta veio sem JSON")
    dados = json.loads(achado.group(0))
    if dados.get("sem_mudanca") is True:
        return dados
    if not dados.get("titulo") or not dados.get("resumo") or not isinstance(dados.get("comparacao"), list):
        raise ValueError("faltou título, resumo ou comparação")
    return dados


def responde(url: str) -> bool:
    if not url.startswith("https://"):
        return False
    saida = subprocess.run(
        ["curl", "-sL", "-o", "/dev/null", "-m", "20", "-w", "%{http_code}", url],
        capture_output=True, text=True, check=False,
    ).stdout
    # 403 é portal que recusa robô, e abre no navegador de quem lê. 404 é endereço errado.
    return saida[:1] == "2" or saida == "403"


def resumir(norma: str, grupo: dict[str, Any]) -> dict[str, Any]:
    itens = [
        {
            "diploma": i["diploma"], "artigo": i["rotulo"], "tipo": i["tipo"],
            "antes": (i.get("antes") or {}).get("texto", ""),
            "depois": (i.get("depois") or {}).get("texto", ""),
            "texto_anterior_inteiro": texto_anterior(i["arquivo"], i["id"], norma),
            "texto_atual_inteiro": texto_atual(i["arquivo"], i["id"]),
        }
        for i in grupo["itens"]
    ]
    lei = texto_da_lei(norma)
    datas = ""
    if grupo.get("publicada_em"):
        datas = f"Data de publicação: {grupo['publicada_em']}. "
        datas += f"Conta já conferida: vale desde {data_unica(grupo)}; use esta data.\n\n" if data_unica(grupo) else "\n\n"
    pedido = (
        PEDIDO.format(norma=norma) + datas
        + f"## A lei nova\n\n{lei or 'O Planalto não respondeu. Deixe a vigencia vazia.'}\n\n"
        + "## Os artigos que ela mudou\n\n" + json.dumps(itens, ensure_ascii=False, indent=1)
    )
    with tempfile.TemporaryDirectory() as pasta:
        saida = subprocess.run(
            ["claude", "-p", "--model", MODELO, "--tools", "WebSearch,WebFetch",
             "--allowedTools", "WebSearch,WebFetch", "--output-format", "json"],
            input=pedido, capture_output=True, text=True, cwd=pasta, timeout=600, check=False,
        )
    if saida.returncode:
        raise RuntimeError((saida.stderr or saida.stdout)[-300:])
    dados = ler_json(json.loads(saida.stdout)["result"])
    return montar(norma, grupo, dados, MODELO, endereco_da_lei(norma) if lei else "")


def montar(norma: str, grupo: dict[str, Any], dados: dict[str, Any], autor: str, url: str) -> dict[str, Any]:
    """O registro publicado: o texto é de quem escreveu, o resto sai da base."""
    if dados.get("sem_mudanca"):
        return {"norma": norma, "promovido_em": grupo["promovido_em"], "sem_mudanca": True}
    onde: dict[str, list[str]] = {}
    for i in grupo["itens"]:
        onde.setdefault(i["arquivo"], []).append(i["id"])
    return {
        "norma": norma,
        "promovido_em": grupo["promovido_em"],
        "url": url,
        "publicada_em": grupo.get("publicada_em") or data_iso(dados.get("publicada_em")),
        **{c: dados.get(c) or "" for c in ("vacatio_legis", "titulo", "resumo", "vigencia", "atencao")},
        "areas": dados.get("areas") or [],
        "comparacao": [
            {**{c: x[c] for c in ("tema", "onde", "era", "ficou")},
             "vale_desde": data_unica(grupo) or data_iso(x.get("vale_desde"))}
            for x in dados["comparacao"]
        ],
        "noticias": [
            {c: str(n.get(c) or "") for c in ("titulo", "veiculo", "url", "data")}
            for n in dados.get("noticias") or [] if responde(str(n.get("url", "")))
        ],
        "artigos": onde,
        "escrito_por": autor,
        "escrito_em": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def data_iso(valor: Any) -> str:
    try:
        return date.fromisoformat(str(valor)).isoformat()
    except ValueError:
        return ""


def no_formato(r: Any) -> bool:
    if not isinstance(r, dict) or not all(isinstance(r.get(c), str) and r[c] for c in ("norma", "promovido_em")):
        return False
    if r.get("sem_mudanca") is True:
        return True
    linhas, areas, noticias = r.get("comparacao"), r.get("areas", []), r.get("noticias", [])
    return (
        all(isinstance(r.get(c), str) and r[c].strip() for c in ("titulo", "resumo", "vigencia"))
        and all(isinstance(r.get(c, ""), str) for c in ("atencao", "vacatio_legis"))
        and isinstance(areas, list) and all(isinstance(a, str) for a in areas)
        and isinstance(noticias, list) and all(isinstance(n, dict) for n in noticias)
        and isinstance(linhas, list) and bool(linhas)
        and all(isinstance(x, dict) and all(isinstance(x.get(c), str) for c in ("tema", "onde", "era", "ficou"))
                for x in linhas)
    )


def recebidos(pasta: Path, recusados: dict[str, str] | None = None) -> dict[str, dict[str, Any]]:
    """Os resumos que o Muse depositou, por lei; registro fora do formato fica de fora, em `recusados`."""
    caminho = pasta / "resumos" / "resumos.json"
    if not caminho.exists():
        return {}
    bons = {}
    for r in json.loads(caminho.read_text(encoding="utf-8"))["resumos"]:
        if no_formato(r):
            bons[r["norma"]] = r
        else:
            print(f"resumo recebido fora do formato: {str(r)[:120]}", file=sys.stderr)
            if recusados is not None:
                norma = r.get("norma") if isinstance(r, dict) else None
                recusados[str(norma or "resumo sem o nome da lei")] = "o resumo recebido está fora do formato"
    return bons


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refazer", action="append", default=[], help="nome da norma, como em resumos.json")
    parser.add_argument("--receber", type=Path, help="usa os resumos desta pasta de depósito, sem chamar a IA daqui")
    parser.add_argument("--publicar", action="store_true")
    parser.add_argument("--relato", type=Path, help="grava aqui os resumos que não entraram")
    args = parser.parse_args()

    gravado = json.loads(RESUMOS.read_text(encoding="utf-8")) if RESUMOS.exists() else {}
    feitos = [*gravado.get("resumos", []), *gravado.get("sem_mudanca", [])]
    por_norma = {r["norma"]: r for r in feitos if r["norma"] not in args.refazer}
    grupos = grupos_a_resumir()
    manter_publicacao(grupos, feitos)
    faltam = [
        n for n, g in grupos.items()
        # A mesma lei pode chegar em duas levas: artigo novo refaz o resumo.
        if n not in por_norma or por_norma[n]["promovido_em"] < g["promovido_em"]
    ]
    print(f"a resumir: {', '.join(faltam) or 'nada'}", flush=True)

    recusados: dict[str, str] = {}
    prontos = recebidos(args.receber, recusados) if args.receber else {}
    if args.receber:
        print(f"esperando resumo: {', '.join(n for n in faltam if n not in prontos) or 'nada'}", flush=True)
        faltam = [n for n in faltam if n in prontos]
        # Recusa de lei que já tem resumo válido é sobra de um pacote antigo, não falta nada.
        esperadas = {n for n, g in grupos.items() if n not in por_norma or por_norma[n]["promovido_em"] < g["promovido_em"]}
        recusados = {n: m for n, m in recusados.items() if n in esperadas or n not in grupos and n not in por_norma}
        # Resumo escrito antes de a lei ganhar artigo novo não vale pelo estado de agora.
        velhos = [n for n in faltam if prontos[n]["promovido_em"] != grupos[n]["promovido_em"]]
        for n in velhos:
            print(f"{n}: o resumo recebido é de {prontos[n]['promovido_em']}; a lei mudou depois", file=sys.stderr)
            recusados[n] = "o resumo recebido é anterior à última mudança da lei"
        faltam = [n for n in faltam if n not in velhos]

    def tentar(norma: str) -> tuple[str, dict[str, Any] | None, str]:
        for _ in range(2):
            try:
                if norma in prontos:
                    return norma, montar(norma, grupos[norma], prontos[norma], "Muse (Meta)", endereco_da_lei(norma)), ""
                return norma, resumir(norma, grupos[norma]), ""
            except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as erro:
                falha = str(erro)
        return norma, None, falha

    novos = []
    with ThreadPoolExecutor(max_workers=5) as fila:
        for norma, resumo, falha in fila.map(tentar, faltam):
            if resumo:
                por_norma[norma] = resumo
                novos.append(norma)
                print(f"{norma}: {resumo.get('titulo') or 'só anotação, sem mudança de regra'}", flush=True)
            else:
                print(f"{norma}: fica para a próxima rodada: {falha}", file=sys.stderr)
                recusados[norma] = falha.strip()[:200] or "o resumo não pôde ser montado"
    if args.relato:
        args.relato.write_text(json.dumps({"falhas": recusados}, ensure_ascii=False), encoding="utf-8")
    # A lista que o Muse lê para saber o que escrever.
    pendentes = [
        {"norma": n, "promovido_em": g["promovido_em"], "url": endereco_da_lei(n)} for n, g in sorted(grupos.items())
        if n not in por_norma or por_norma[n]["promovido_em"] < g["promovido_em"]
    ]
    if not novos and pendentes == gravado.get("faltam"):
        return 0
    # Pela data da lei; sem ela, pela data em que a base mudou.
    ordenados = sorted(
        por_norma.values(),
        key=lambda r: (r.get("publicada_em") or r["promovido_em"][:10], r["promovido_em"], r["norma"]), reverse=True,
    )
    RESUMOS.write_text(
        json.dumps({
            "significado": SIGNIFICADO,
            "faltam": pendentes,
            "resumos": [r for r in ordenados if not r.get("sem_mudanca")],
            # Leis que só deixaram anotação na página: ficam aqui para não serem lidas de novo.
            "sem_mudanca": [r for r in ordenados if r.get("sem_mudanca")],
        }, ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8",
    )
    auto.classificar_areas()
    if args.publicar:
        auto.publicar("resumos: " + (", ".join(novos[:3]) or "a lista do que falta escrever") + (f" e mais {len(novos) - 3}" if len(novos) > 3 else "")
                      + "\n\nEscrito por IA a partir do antes e do depois de novidades.json.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
