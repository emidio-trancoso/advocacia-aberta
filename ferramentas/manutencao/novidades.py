#!/usr/bin/env python3
"""Gera base-juridica/novidades.json: o que mudou na base, com o antes e o depois.

`snapshots.json` guarda contagens e uma amostra de identificadores; quem quer ler a
mudança precisa do texto. Este arquivo nasce de comparação direta entre a versão
publicada antes e a de agora, sem modelo de linguagem, e é a fonte do que o site mostra.

Uso avulso, para refazer o histórico a partir do Git:

    python3 ferramentas/manutencao/novidades.py --de <commit> --ate <commit>
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Iterable

ROOT = Path(__file__).resolve().parents[2]
FONTES = ROOT / "base-juridica" / "fontes.json"
NOVIDADES = ROOT / "base-juridica" / "novidades.json"

MAXIMO_LOTES = 400
MAXIMO_ITENS = 60
MAXIMO_TEXTO = 1500

# Por coleção, os campos que o leitor reconhece como mudança. Diferença só nos demais
# (endereço, hierarquia, palavras-chave) é contada em `so_registro`, sem virar item.
CAMPOS = {
    "artigos": ["texto"],
    "sumulas": ["enunciado", "status"],
    "teses": ["enunciado"],
    "temas": ["situacao", "teseFirmada", "tese", "questao", "titulo"],
    "informativos": ["titulo", "teseJulgado", "resumo", "situacao"],
    "espelhos": ["ementa", "tese"],
}


def carregar(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def encurtar(valor: Any) -> str:
    texto = " ".join(str(valor or "").split())
    return texto if len(texto) <= MAXIMO_TEXTO else texto[: MAXIMO_TEXTO - 1] + "…"


ANOTACAO = re.compile(
    r"(Reda[çc][ãa]o dada|Inclu[íi]d[oa]|Revogad[oa]|Acrescid[oa]|Renumerad[oa]|Vide)\s+"
    r"(?:pel[oa]\s+)?((?:Lei Complementar|Lei|Decreto-[Ll]ei|Decreto|Medida Provis[óo]ria|"
    r"Emenda Constitucional)\s+n[ºo°.]*\s*[\d.]+(?:/\d{4})?),?\s+de\s+(?:[^()]*?)(\d{4})",
    re.IGNORECASE,
)


def normas_alteradoras(velho: str, novo: str, ano_da_promocao: int) -> list[str]:
    """Normas recentes que a página passou a citar e que antes não citava.

    É o que separa mudança da lei de conserto da página ou da nossa leitura dela: a
    compilação do Planalto anota, no próprio dispositivo, a norma que o alterou.
    """
    def citadas(texto: str) -> Counter:
        return Counter(
            (verbo.lower()[:5], f"{' '.join(nome.split())}, de {ano}", int(ano))
            for verbo, nome, ano in ANOTACAO.findall(" ".join(texto.split()))
        )

    # Conta cada anotação com o verbo: "Vide EC 141" que vira "Redação dada pela EC 141" é a
    # mudança chegando, mesmo quando outro inciso do artigo já citava a mesma emenda.
    acrescentadas = citadas(novo) - citadas(velho)
    return list(dict.fromkeys(
        nome for _, nome, ano in acrescentadas if ano >= ano_da_promocao - 1
    ))


def essencial(valor: str) -> str:
    """Troca de espaço, travessão ou aspas na página oficial não é mudança para o leitor."""
    return re.sub(r"[\s\-–—\"“”'‘’]+", "", valor)


def trecho_da_mudanca(velho: str, novo: str) -> tuple[str, str]:
    """Texto longo mostra a parte que mudou, e não o começo igual dos dois lados."""
    velho, novo = " ".join(velho.split()), " ".join(novo.split())
    if max(len(velho), len(novo)) <= MAXIMO_TEXTO:
        return velho, novo
    igual = 0
    for a, b in zip(velho, novo):
        if a != b:
            break
        igual += 1
    inicio = max(0, igual - 200)
    if inicio:
        inicio = velho.find(" ", inicio) + 1 or inicio
    prefixo = "…" if inicio else ""
    return prefixo + encurtar(velho[inicio:]), prefixo + encurtar(novo[inicio:])


def rotulo(colecao: str, identificador: str, registro: dict[str, Any]) -> str:
    if colecao == "artigos":
        numero = str(registro.get("numero") or identificador)
        return f"art. {numero}" if numero[:1].isdigit() else numero
    if colecao == "sumulas":
        return f"Súmula {registro.get('numero', identificador)}"
    if colecao == "temas":
        return f"Tema {registro.get('numero', identificador)}"
    if colecao == "teses":
        return f"Edição {registro.get('edicao')}, tese {registro.get('tese_numero')}"
    if colecao == "informativos":
        return (
            f"Informativo {registro.get('edicao')}: "
            f"{registro.get('classeProcesso', '')} {registro.get('numeroProcesso', '')}".strip()
        )
    return f"{registro.get('classe', '')} {registro.get('numeroProcesso', identificador)}".strip()


def campos_visiveis(colecao: str, registro: dict[str, Any]) -> dict[str, str]:
    return {
        campo: encurtar(registro[campo])
        for campo in CAMPOS.get(colecao, [])
        if registro.get(campo)
    }


def cabecalho(objeto: dict[str, Any], arquivo: str) -> tuple[str, str | None]:
    meta = objeto.get("_meta") if isinstance(objeto.get("_meta"), dict) else objeto
    nome = meta.get("nome") or meta.get("lei")
    if not nome:
        nomes = {
            "sumulas_stj.json": "Súmulas do STJ",
            "sumulas_stf.json": "Súmulas do STF",
            "sumulas_vinculantes.json": "Súmulas vinculantes do STF",
            "jt_stj.json": "Jurisprudência em Teses do STJ",
            "flash_temas_stj.json": "Temas do STJ",
            "temas_rg_stf.json": "Temas de repercussão geral do STF",
            "informativo_stf.json": "Informativo do STF",
            "espelhos_stj.json": "Acórdãos do STJ",
        }
        nome = nomes.get(arquivo, arquivo)
    return str(nome), meta.get("url_base")


def lote_do_arquivo(
    conjunto: str,
    arquivo: str,
    colecao: str,
    antes: dict[str, Any],
    depois: dict[str, Any],
    quando: str,
) -> dict[str, Any] | None:
    antigos, novos = antes.get(colecao, {}), depois.get(colecao, {})
    itens: list[dict[str, Any]] = []
    contagem = {"incluidos": 0, "alterados": 0, "retirados": 0, "so_registro": 0}
    for ident in [*novos, *(i for i in antigos if i not in novos)]:
        velho, novo = antigos.get(ident), novos.get(ident)
        if velho == novo:
            continue
        registro = novo or velho or {}
        vista_velha = {c: str(velho.get(c) or "") for c in CAMPOS.get(colecao, [])} if velho else {}
        vista_nova = {c: str(novo.get(c) or "") for c in CAMPOS.get(colecao, [])} if novo else {}
        if velho and novo:
            if all(essencial(vista_velha[c]) == essencial(vista_nova[c]) for c in vista_nova):
                contagem["so_registro"] += 1
                continue
            tipo = "alterado"
        else:
            tipo = "incluido" if novo else "retirado"
        contagem[tipo + "s"] += 1
        if len(itens) >= MAXIMO_ITENS:
            continue
        item: dict[str, Any] = {
            "id": ident,
            "tipo": tipo,
            "rotulo": rotulo(colecao, ident, registro),
        }
        if colecao == "artigos":
            normas = normas_alteradoras(
                str((velho or {}).get("texto") or ""),
                str((novo or {}).get("texto") or ""),
                int(quando[:4]),
            )
            item["natureza"] = "norma" if normas else "pagina"
            if normas:
                item["normas"] = normas
        else:
            item["natureza"] = "tribunal"
        if registro.get("url"):
            item["url"] = registro["url"]
        if velho:
            item["antes"] = campos_visiveis(colecao, velho)
        if novo:
            item["depois"] = campos_visiveis(colecao, novo)
        if tipo == "alterado":
            mudaram = [c for c in vista_nova if essencial(vista_velha[c]) != essencial(vista_nova[c])]
            pares = {c: trecho_da_mudanca(vista_velha[c], vista_nova[c]) for c in mudaram}
            item["antes"] = {c: par[0] for c, par in pares.items() if par[0]}
            item["depois"] = {c: par[1] for c, par in pares.items() if par[1]}
        itens.append(item)
    if not itens:
        return None
    nome, url = cabecalho(depois, arquivo)
    lote = {
        "promovido_em": quando,
        "conjunto": conjunto,
        "arquivo": arquivo,
        "nome": nome,
        **contagem,
        "itens": itens,
    }
    if url:
        lote["url"] = url
    return lote


def arquivos_por_conjunto() -> Iterable[tuple[str, str, str]]:
    for conjunto, config in carregar(FONTES)["conjuntos"].items():
        if not config.get("adaptador") or not config.get("chave_colecao"):
            continue
        destinos = (
            [config["destino"]]
            if config.get("destino")
            else [f["destino"] for f in config.get("fontes", []) if f.get("destino")]
        )
        for arquivo in destinos:
            yield conjunto, arquivo, config["chave_colecao"]


def gerar_lotes(
    antes: Callable[[str], dict[str, Any] | None],
    depois: Callable[[str], dict[str, Any] | None],
    quando: str,
) -> list[dict[str, Any]]:
    lotes = []
    for conjunto, arquivo, colecao in arquivos_por_conjunto():
        velho, novo = antes(arquivo), depois(arquivo)
        if velho is None or novo is None:
            continue
        lote = lote_do_arquivo(conjunto, arquivo, colecao, velho, novo, quando)
        if lote:
            lotes.append(lote)
    return lotes


def gravar(lotes: list[dict[str, Any]], caminho: Path = NOVIDADES) -> None:
    atuais = carregar(caminho)["lotes"] if caminho.exists() else []
    chaves = {(l["promovido_em"], l["arquivo"]) for l in lotes}
    todos = lotes + [l for l in atuais if (l["promovido_em"], l["arquivo"]) not in chaves]
    todos.sort(key=lambda l: (l["promovido_em"], l["arquivo"]), reverse=True)
    saida = {
        "significado": (
            "O que mudou na base a cada atualização, comparando o texto publicado antes "
            "com o que a fonte oficial traz agora. promovido_em é quando a mudança entrou "
            "na base, e não a data de publicação da norma ou da decisão. natureza: norma = a "
            "página oficial passou a citar a norma que alterou o dispositivo (em normas); "
            "pagina = o texto da página ou a leitura dela mudou sem norma nova citada; "
            "tribunal = súmula, tema, tese, informativo ou acórdão."
        ),
        "lotes": todos[:MAXIMO_LOTES],
    }
    caminho.write_text(json.dumps(saida, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def do_git(commit: str) -> Callable[[str], dict[str, Any] | None]:
    pasta = carregar(FONTES)["diretorio_publicado"]

    def ler(arquivo: str) -> dict[str, Any] | None:
        r = subprocess.run(
            ["git", "show", f"{commit}:{pasta}/{arquivo}"], cwd=ROOT, capture_output=True
        )
        return json.loads(r.stdout) if r.returncode == 0 else None

    return ler


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--de", required=True)
    parser.add_argument("--ate", required=True)
    args = parser.parse_args()
    quando = subprocess.run(
        ["git", "log", "-1", "--format=%cI", args.ate],
        cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout.strip()
    from datetime import datetime, timezone

    quando = datetime.fromisoformat(quando).astimezone(timezone.utc).isoformat(timespec="seconds")
    lotes = gerar_lotes(do_git(args.de), do_git(args.ate), quando)
    gravar(lotes)
    print(f"{len(lotes)} arquivo(s) com mudança de texto entre {args.de} e {args.ate}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
