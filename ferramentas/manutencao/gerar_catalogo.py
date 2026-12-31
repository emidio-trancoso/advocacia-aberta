#!/usr/bin/env python3
"""Mantém as contagens do `base-juridica/CATALOGO.md` iguais às da base publicada.

O catálogo descreve a base em prosa, e as tabelas de contagem eram escritas à mão:
a base passou a se atualizar sozinha e a descrição ficou parada (em 30/12/2026 ela
ainda trazia os números de julho). Aqui as tabelas passam a sair dos próprios
arquivos publicados, pelo mesmo inventário da auditoria estrutural.

Só muda o que está entre os marcadores `<!-- gerado:NOME -->` e
`<!-- /gerado:NOME -->`. O texto fora deles é de quem escreve e não é tocado; por
isso ele não deve repetir contagem que muda a cada atualização.

- `--escrever` regrava os blocos (roda depois de cada promoção, como os índices);
- `--verificar` falha se algum bloco difere do que a base diz, sem consultar a rede.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import auditar_base_juridica as auditoria  # noqa: E402

RAIZ = Path(__file__).resolve().parents[2]
DATA = RAIZ / "ferramentas" / "pesquisa" / "vade-mecum" / "data"
CATALOGO = RAIZ / "base-juridica" / "CATALOGO.md"
NORMAS = RAIZ / "base-juridica" / "expansao" / "normas.json"

# Diplomas que entraram antes da expansão por grupos e têm linha própria no catálogo.
NUCLEO = (
    "ADCT", "CC", "CDC", "CE", "CF", "CLT", "CP", "CPC", "CPP", "CTB", "CTN",
    "ECA", "LBPS", "LD", "LEP", "LGPD", "LINDB", "LLC", "LMP",
)
MARCADOR = re.compile(r"<!-- gerado:([a-z0-9-]+) -->\n(.*?)<!-- /gerado:\1 -->", re.DOTALL)


def milhar(numero: int) -> str:
    return f"{numero:,}".replace(",", ".")


def dia(carimbo: str | None) -> str:
    return (carimbo or "")[:10] or "sem data"


def tabela(cabecalho: list[str], linhas: list[list[str]], direita: set[int] = frozenset()) -> str:
    regua = ["---:" if indice in direita else "---" for indice in range(len(cabecalho))]
    saida = ["| " + " | ".join(cabecalho) + " |", "|" + "|".join(regua) + "|"]
    saida += ["| " + " | ".join(linha) + " |" for linha in linhas]
    return "\n".join(saida) + "\n"


def contagem(pares: dict[str, int]) -> str:
    """'Trânsito em Julgado (1.289), Cancelado (22)', do mais frequente ao menos."""
    ordenados = sorted(pares.items(), key=lambda par: (-par[1], par[0]))
    return ", ".join(f"{nome} ({milhar(total)})" for nome, total in ordenados)


def colecao(arquivo: str, chave: str) -> list[dict[str, Any]]:
    dados = json.loads((DATA / arquivo).read_text(encoding="utf-8"))[chave]
    return list(dados.values()) if isinstance(dados, dict) else list(dados)


def preenchidos(itens: list[dict[str, Any]], campo: str) -> int:
    return sum(1 for item in itens if str(item.get(campo) or "").strip())


def blocos() -> dict[str, str]:
    inv = auditoria.auditar()["inventario"]
    leis = {item["codigo"]: item for item in inv["legislacao"]}
    sumulas = {item["conjunto"]: item for item in inv["sumulas"]}
    teses, temas, rg = inv["jurisprudencia_em_teses"], inv["temas_repetitivos"], inv["temas_repercussao_geral"]
    informativo, espelhos = inv["informativo"], inv["espelhos_stj"]
    total_leis = inv["total_registros_legislacao"]

    datas = [item["gerado_em"] for item in inv["legislacao"]] + [item["gerado_em"] for item in inv["sumulas"]]
    datas += [teses["gerado_em"], temas["gerado_em"], rg["gerado_em"], informativo["gerado_em"], espelhos["gerado_em"]]
    limitacoes = json.loads((DATA / "limitacoes.json").read_text(encoding="utf-8"))["itens"]
    lexico = json.loads((DATA / "lexico_juridico.json").read_text(encoding="utf-8"))
    equivalencias = next(valor for chave, valor in lexico.items() if chave != "_meta")

    publicadas = json.loads((DATA / "leis_publicadas.json").read_text(encoding="utf-8"))["alteracoes"]

    saida: dict[str, str] = {}
    saida["cabecalho"] = tabela(
        ["Campo", "Valor"],
        [
            ["Contagens", "geradas dos arquivos publicados por `gerar_catalogo.py`; não são escritas à mão"],
            ["Arquivo mais recente da base", dia(max(datas))],
            ["Local atual dos dados", "`ferramentas/pesquisa/vade-mecum/data/`"],
            ["Escopo", "inventário, metadados, cobertura do motor e rastreabilidade interna"],
        ],
    )

    megabytes = round(inv["tamanho_bytes"] / 1_000_000)
    saida["visao-geral"] = tabela(
        ["Acervo", "Arquivos principais", "Quantidade observada", "Tamanho ou cobertura"],
        [
            ["Legislação", str(len(leis)), f"{milhar(total_leis)} registros", f"{len(leis)} diplomas"],
            ["Súmulas", str(len(sumulas)), f"{milhar(inv['total_sumulas'])} registros", "STJ, STF e vinculantes do STF"],
            ["Jurisprudência em Teses", "1", f"{milhar(teses['teses'])} teses", f"{milhar(teses['edicoes'])} edições do STJ"],
            ["Temas repetitivos", "1", f"{milhar(temas['temas'])} temas", "STJ"],
            ["Temas de repercussão geral", "1", f"{milhar(rg['temas'])} temas", "STF"],
            ["Informativo STF", "1", f"{milhar(informativo['julgados'])} julgados", f"{milhar(informativo['edicoes'])} edições do STF"],
            ["Espelhos de acórdãos", "1", f"{milhar(espelhos['espelhos'])} acórdãos", f"{espelhos['orgaos']} órgãos uniformizadores do STJ"],
            ["Índices auxiliares", f"{inv['indices_legislacao']['arquivos']} em `indices/` + 2 de súmulas + índices embutidos", "derivados", "palavras-chave, termos de busca e anotações de vigência"],
            ["Declarações de método", "2", f"{len(limitacoes)} limitações + {len(equivalencias)} equivalências", "`limitacoes.json` e `lexico_juridico.json`, curados"],
            ["Leis publicadas", "1", f"{milhar(len(publicadas))} mudanças de artigo", "o que já foi publicado e ainda não vale ou não foi consolidado"],
            ["Total em JSON", str(inv["arquivos_json"]), "—", f"{milhar(inv['tamanho_bytes'])} bytes, cerca de {megabytes} MB"],
        ],
        direita={1, 2},
    )

    saida["legislacao-nucleo"] = (
        f"Todos os {milhar(total_leis)} registros legislativos possuem URL individual. Os metadados apontam\n"
        "para páginas compiladas do Planalto.\n\n"
        + tabela(
            ["Código", "Diploma", "Gerado em", "Registros", "Índice"],
            [
                [
                    f"`{codigo}`", leis[codigo]["nome"], dia(leis[codigo]["gerado_em"]), milhar(leis[codigo]["registros"]),
                    "curado preservado + complemento derivado" if leis[codigo]["indice_precomputado"] else "derivado (texto integral)",
                ]
                for codigo in NUCLEO
            ],
            direita={2, 3},
        )
    )

    normas = json.loads(NORMAS.read_text(encoding="utf-8"))["normas"]
    grupos: dict[str, list[str]] = {}
    for norma in normas:
        grupos.setdefault(norma["grupo"], []).append(norma["sigla"])
    linhas_grupos = [
        [f"`{grupo}`", str(len(siglas)), milhar(sum(leis[sigla]["registros"] for sigla in siglas if sigla in leis)),
         str(sum(1 for sigla in siglas if sigla not in leis))]
        for grupo, siglas in grupos.items()
    ]
    saida["legislacao-grupos"] = tabela(["Grupo", "Diplomas", "Registros", "Sem arquivo publicado"], linhas_grupos, direita={1, 2, 3})

    motor = inv["motor_legislacao"]
    saida["legislacao-cobertura"] = tabela(
        ["Superfície", "Cobertura observada"],
        [
            ["Arquivos disponíveis", f"{len(motor['codigos_com_arquivo'])} diplomas; a lista completa está no registro do motor e no manifesto da expansão"],
            ["Códigos declarados no TypeScript", f"{len(motor['codigos_declarados'])}; sem arquivo: {len(motor['codigos_sem_arquivo'])}"],
            ["Busca `todos`", f"{len(motor['codigos_na_busca_todos'])} códigos; fora dela: {len(motor['codigos_fora_da_busca_todos'])}"],
            ["Esquema MCP e sua documentação", "gerados a partir do mesmo registro central"],
        ],
    )

    nomes = {"STJ": "STJ", "STF": "STF não vinculantes", "STF vinculantes": "STF vinculantes"}
    saida["sumulas"] = tabela(
        ["Conjunto", "Gerado em", "Registros", "Estado dos registros", "URLs oficiais"],
        [
            [nomes.get(conjunto, conjunto), dia(item["gerado_em"]), milhar(item["registros"]),
             "; ".join(f"{milhar(total)} {estado}" for estado, total in sorted(item["status"].items(), key=lambda par: -par[1])),
             milhar(item["registros_com_url"])]
            for conjunto, item in sumulas.items()
        ],
        direita={1, 2, 4},
    )

    def campos(linhas: list[list[str]]) -> str:
        return tabela(["Campo", "Valor observado"], linhas, direita={1})

    saida["jt"] = campos([
        ["Arquivo", f"`{teses['arquivo']}`"], ["Gerado em", dia(teses["gerado_em"])],
        ["Edições distintas", milhar(teses["edicoes"])], ["Teses", milhar(teses["teses"])],
    ])

    itens_temas = colecao(temas["arquivo"], "temas")
    saida["temas-stj"] = campos([
        ["Arquivo", f"`{temas['arquivo']}`"], ["Gerado em", dia(temas["gerado_em"])],
        ["Temas", milhar(temas["temas"])], ["Temas com tese firmada", milhar(preenchidos(itens_temas, "teseFirmada"))],
    ]) + "\nSituações observadas: " + contagem(temas["status"]) + ".\n"

    itens_rg = colecao(rg["arquivo"], "temas")
    saida["temas-rg"] = campos([
        ["Arquivo", f"`{rg['arquivo']}`"], ["Gerado em", dia(rg["gerado_em"])],
        ["Temas", milhar(rg["temas"])], ["Temas com tese firmada", milhar(preenchidos(itens_rg, "tese"))],
    ]) + "\nSituações observadas: " + contagem(rg["situacoes"]) + ".\n"

    itens_informativo = colecao(informativo["arquivo"], "informativos")
    edicoes = sorted({int(item["edicao"]) for item in itens_informativo if str(item.get("edicao") or "").isdigit()})
    saida["informativo"] = campos([
        ["Arquivo", f"`{informativo['arquivo']}`"], ["Gerado em", dia(informativo["gerado_em"])],
        ["Julgados", milhar(informativo["julgados"])],
        ["Edições distintas", f"{milhar(informativo['edicoes'])} (numeradas de {milhar(edicoes[0])} a {milhar(edicoes[-1])})"],
        ["Julgados com tese registrada", milhar(preenchidos(itens_informativo, "teseJulgado"))],
    ])

    por_orgao = Counter(str(item.get("orgao") or "sem órgão") for item in colecao(espelhos["arquivo"], "espelhos"))
    saida["espelhos"] = campos([
        ["Arquivo", f"`{espelhos['arquivo']}`"], ["Gerado em", dia(espelhos["gerado_em"])],
        ["Acórdãos", milhar(espelhos["espelhos"])],
        ["Acórdãos com tese registrada", milhar(espelhos["espelhos_com_tese"])],
    ]) + "\nPor órgão: " + contagem(dict(por_orgao)) + ".\n"
    return saida


def aplicar(texto: str, novos: dict[str, str]) -> str:
    """Troca o miolo de cada bloco marcado; marcador sem conteúdo ou conteúdo sem marcador é erro."""
    vistos: set[str] = set()

    def trocar(achado: re.Match[str]) -> str:
        nome = achado.group(1)
        if nome not in novos:
            raise ValueError(f"marcador desconhecido no catálogo: gerado:{nome}")
        vistos.add(nome)
        return f"<!-- gerado:{nome} -->\n{novos[nome]}<!-- /gerado:{nome} -->"

    saida = MARCADOR.sub(trocar, texto)
    faltam = sorted(set(novos) - vistos)
    if faltam:
        raise ValueError("bloco gerado sem marcador no catálogo: " + ", ".join(faltam))
    return saida


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    grupo = parser.add_mutually_exclusive_group(required=True)
    grupo.add_argument("--escrever", action="store_true")
    grupo.add_argument("--verificar", action="store_true")
    args = parser.parse_args()

    atual = CATALOGO.read_text(encoding="utf-8")
    esperado = aplicar(atual, blocos())
    if args.escrever:
        if esperado != atual:
            CATALOGO.write_text(esperado, encoding="utf-8")
        print("CATALOGO.md " + ("regravado." if esperado != atual else "já estava em dia."))
        return 0
    if esperado != atual:
        print(
            "CATALOGO.md não corresponde à base publicada. "
            "Rode gerar_catalogo.py --escrever depois de promover.",
            file=sys.stderr,
        )
        return 1
    print("CATALOGO.md corresponde à base publicada.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
