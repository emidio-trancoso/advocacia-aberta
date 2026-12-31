#!/usr/bin/env python3
"""Dá a área do Direito a cada novidade da base: lei com resumo, tema do STJ e julgado do STF.

Grava `base-juridica/areas.json`, que o conector e a página de novidades leem. A lista de
áreas é fechada e a mesma para as três fontes. Cada área traz de onde veio:

- `oficial`: o ramo que o Informativo do STF publica;
- `resumo`: a área escrita com o resumo da lei, convertida para a lista;
- `regra`: as palavras da questão e da tese (ou, sem elas, o assunto do processo);
- `leitura`: o registro foi lido e a área fixada em `lidas`, no próprio areas.json.

Só `oficial` vem da fonte. Registro sem sinal claro fica sem área e entra em `sem_area`.
Não usa rede nem IA: roda junto com a rotina de hora em hora.

    python3 ferramentas/manutencao/classificar_areas.py            # mostra a contagem
    python3 ferramentas/manutencao/classificar_areas.py --escrever
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
AREAS = ROOT / "base-juridica" / "areas.json"
RESUMOS = ROOT / "base-juridica" / "resumos.json"
DADOS = ROOT / "ferramentas" / "pesquisa" / "vade-mecum" / "data"
DESDE = "2026-01-01"  # o registro de leis começa aqui, e os tribunais acompanham

LISTA = {
    "Administrativo": "servidores, concursos, licitações, regulação, trânsito, educação e orçamento público",
    "Ambiental": "meio ambiente, questão agrária, mineração e povos indígenas",
    "Civil": "contratos, imóveis, condomínio, responsabilidade civil, seguros e registros públicos",
    "Constitucional": "organização do Estado, competências, processo legislativo e direitos fundamentais",
    "Consumidor": "relações de consumo, inclusive com bancos e planos de saúde",
    "Eleitoral": "eleições, partidos, candidaturas e direitos políticos",
    "Empresarial": "sociedades, recuperação judicial e falência, bancos, títulos de crédito, marcas e patentes",
    "Família e infância": "família, criança e adolescente, pessoa idosa e violência doméstica",
    "Penal": "crimes, processo penal e execução da pena",
    "Previdenciário": "INSS, regimes próprios, previdência complementar e benefício assistencial",
    "Processo civil": "recursos, execução, honorários, prazos e custas",
    "Saúde": "SUS, planos de saúde, medicamentos e vigilância sanitária",
    "Trabalho": "relação de emprego, FGTS, sindicatos e processo do trabalho",
    "Tributário": "impostos, contribuições, execução fiscal e aduana",
}
ORIGENS = {
    "oficial": "ramo do Direito publicado pelo STF no Informativo",
    "resumo": "classificada por nós: escrita por IA com o resumo da lei e convertida para a lista",
    "regra": "classificada por nós: palavras da questão e da tese ou, sem elas, assunto do processo",
    "leitura": "classificada por nós: registro lido por IA e área fixada",
}
SIGNIFICADO = (
    "A área do Direito de cada novidade desde 1º de janeiro de 2026: lei com resumo, tema do STJ e julgado do STF. "
    "Gerado por ferramentas/manutencao/classificar_areas.py; só `lidas` se edita à mão."
)

# O nome do ramo, sem acento e sem "Direito", como a fonte ou o resumo escreve.
# Vazio: o nome é conhecido e não corresponde a nenhuma área da lista.
RAMOS = {
    "Administrativo": "administrativo|regulatorio|educacional|transito|telecomunicacoes|transportes|urbanistico|financeiro"
                      "|advocacia e oab|advocacia estatuto da oab|militar|maritimo",
    "Ambiental": "ambiental|agrario|minerario",
    "Civil": "civil|imobiliario|notarial e registral|securitario|autoral",
    "Constitucional": "constitucional",
    "Consumidor": "consumidor",
    "Eleitoral": "eleitoral",
    "Empresarial": "empresarial|comercial|bancario|cooperativo|economico|recuperacao judicial e falencia|propriedade industrial",
    "Família e infância": "familia|familias|crianca e adolescente|pessoa idosa|mulheres|violencia domestica",
    "Penal": "penal|processual penal|processo penal|execucao penal|penal militar|processual penal militar",
    "Previdenciário": "previdenciario|assistencial|previdenciario militar",
    "Processo civil": "processual civil|processo civil|processual civil e trabalho",
    "Saúde": "saude|sanitario",
    "Trabalho": "trabalho|trabalhista|processual trabalho",
    "Tributário": "tributario|aduaneiro",
    "": "digital|protecao de dados e digital|humanos|pessoa com deficiencia|internacional|desportivo",
}
AREA_DO_RAMO = {nome: area for area, nomes in RAMOS.items() for nome in nomes.split("|")}

# Palavras que dizem a área, no texto sem acento e em minúsculas.
PALAVRAS = {
    "Administrativo": r"servidor(?:es)? (?:public|inativ|federa|estadua|municipa|ocupante|do extinto)|concursos? public|licitac|improbidade"
                      r"|administracao publica|atos? administrativ|infrac(?:ao|oes) administrativ|poder de policia|concessionaria"
                      r"|desapropria|ac(?:ao|oes) expropriatori|militares|magisterio|\bfies\b|10\.260|ensino superior|conselhos? (?:regiona|profissiona|de fiscalizacao)"
                      r"|\bantt\b|\bdnit\b|\banatel\b|agencias? reguladora|fundeb|\bfpm\b|fundos? de participacao|precatorio|\brpv\b"
                      r"|terrenos? de marinha|policia (?:civil|militar|penal)|tribuna(?:l|is) de contas|cargos? (?:public|em comissao)"
                      r"|regime remuneratorio|teto remuneratorio|energia eletrica|autotutela|decreto n?\.? ?20\.910|saneamento",
    "Ambiental": r"ambient(?:al|ais)\b|meio ambiente|florestal|desmatament|indigena|reforma agraria|unidades? de conservacao|minerac|\bpesca\b|bem-estar animal|mineral",
    "Civil": r"compra e venda|imove(?:l|is)\b|condomini|locac|usucapiao|danos? mora(?:l|is)|responsabilidade civil|inventari|heranca"
             r"|alienacao fiduciaria|hipotec|seguros? (?:de vida|habitaciona)|direitos? autora|registros? public|cartori|notaria|previdencia privada",
    "Consumidor": r"direitos? do consumidor|defesa do consumidor|consumidor(?:es)?\b(?! (?:final|contribuinte))|\bcdc\b|planos? de saude|repeticao em dobro|cartao de credito"
                  r"|cartoes de credito|consignad|conta-corrente|superendividament",
    "Eleitoral": r"eleitora|partidos? politico|candidaturas?\b|inelegib|direitos politicos",
    "Empresarial": r"recuperac(?:ao|oes) judicia|falencia|falimentar|societari|sociedades? (?:limitada|anonima|empresaria)|patentes?\b|propriedade industrial"
                   r"|cedulas? de credito|titulos? de credito|duplicata|desconsideracao da personalidade|contratos? bancari|instituic(?:ao|oes) financeira"
                   r"|capitalizacao (?:diaria|mensal|de juros)|cooperativas?\b|ordem economica",
    "Família e infância": r"pensao alimenticia|alimentos (?:devidos|gravidicos)|execucao de alimentos|adocao de crianca|criancas?\b|adolescentes?\b|\beca\b|violencia domestica"
                          r"|relacoes domesticas|contra a mulher|medidas? protetiva|maria da penha|pessoas? idosa|uniao estavel|infraciona",
    "Penal": r"\bcrimes?\b|crimina(?:l|is)\b|direito penal|codigo penal|execucao penal|processo penal|persecucao penal",
    "Previdenciário": r"beneficios? previdenciario|aposentadoria|pensao por morte|auxilio-(?:doenca|reclusao|acidente)|\binss\b|\brgps\b|8\.213|periodo de graca"
                      r"|previdencia (?:social|complementar|privada|fechada)|previdencia e assistencia|salario-maternidade|acao previdenciaria|demanda previdenciaria",
    "Processo civil": r"honorarios (?:advocaticios )?(?:sucumbenciais|de sucumbencia)|honorarios advocaticios|onus sucumbenciais|cumprimento de sentenca|penhor(?:a|abilidade)|impenhorave"
                      r"|recursos? especia|agravo|apelacao|acao rescisoria|rescisoria|\bcpc\b|codigo de processo civil|gratuidade d[ea] justica|justica gratuita|citacao"
                      r"|prazo recursal|astreintes|multas? cominatoria|liquidacao previa|execuc(?:ao|oes) (?:individua|civ)|sentenca coletiva|acao civil publica|remessa necessaria"
                      r"|coisa julgada|litisconsorci|sisbajud|fungibilidade|legitimidade (?:passiva|ativa|para propor)|mandado de seguranca coletivo|execucao fiscal contra|medida executiva atipica"
                      r"|direito processual",
    "Saúde": r"planos? de saude|medicament|\bsus\b|9\.656|medico-hospitalar|cobertura medico|vigilancia sanitaria|defesa da saude|destinad[oa]s a saude|epidemi",
    "Trabalho": r"trabalhist|justica do trabalho|\bclt\b|\bfgts\b|relacao de emprego|vinculo empregaticio|convenc(?:ao|oes) coletiva|sindica(?:l|is)\b|direito do trabalho|\bgreve\b|licenca-maternidade",
    "Tributário": r"(?<!nao )tribut(?!acao de energia)|\bicms\b|\biss(?:qn)?\b|\bipi\b|\bipva\b|\biptu\b|\bitbi\b|\bitcm?d\b|\birp[jf]\b|\bcsll\b|\bcofins\b|\bpis\b|impostos?\b"
                  r"|execuc(?:ao|oes) fisca|contribuic(?:ao|oes) (?:previdenciaria|socia|patrona)|salario-educacao|simples nacional|\bperse\b|divida ativa|refis\b",
}
PALAVRAS = {area: re.compile(regra) for area, regra in PALAVRAS.items()}

# O assunto do processo vale só quando a questão e a tese não dizem a área.
ASSUNTOS = {
    "Administrativo": r"administrativ|servidor|gratificac|reajuste|indice de 28|concurso|inscricao / documentacao|multas e demais|fies|ensino|energia|convenio|desapropria|anuidades|proventos|enquadramento",
    "Civil": r"direito civil|especies de contratos|compra e venda|despesas condominiais|assembleia|indenizacao|perdas e danos|alienacao fiduciaria|hipoteca|seguro",
    "Consumidor": r"consumidor|consumo|planos de saude|cartao de credito|consignado|bancarios|abatimento proporcional|praticas abusivas|telefonia",
    "Empresarial": r"empresas|sociedade|recuperacao judicial|falencia|patente|marca|cedula de credito|bancari|expurgos",
    "Previdenciário": r"previdenciari[oa]$|aposentadoria|art\. \d\d|rmi|auxilio-",
    "Processo civil": r"processual civil|honorarios|cumprimento|penhora|sucumb|recurso",
    "Saúde": r"saude|medicamentos|medico-hospitalar|\bsus\b",
    "Tributário": r"tributari|imposto|\bpis\b|cofins|contribuic|creditamento|divida ativa|cnd/",
    "Ambiental": r"ambienta|agraria",
}
ASSUNTOS = {area: re.compile(regra) for area, regra in ASSUNTOS.items()}

# O que cada órgão do STJ julga: fora daqui, a palavra apareceu de passagem.
NO_ORGAO = {
    "Primeira Seção": {"Administrativo", "Ambiental", "Previdenciário", "Processo civil", "Saúde", "Trabalho", "Tributário"},
    "Segunda Seção": {"Ambiental", "Civil", "Consumidor", "Empresarial", "Família e infância", "Previdenciário", "Processo civil", "Saúde"},
    "Terceira Seção": {"Família e infância"},
    "Corte Especial": set(LISTA) - {"Constitucional", "Penal"},
}


def sem_acento(texto: str) -> str:
    return unicodedata.normalize("NFD", texto).encode("ascii", "ignore").decode().lower()


def area_do_ramo(nome: str) -> str | None:
    """ "Direito Processual do Trabalho" vira "Trabalho"; `None` é nome que o mapa não conhece."""
    chave = re.sub(r"\(|\)", "", sem_acento(nome))
    chave = re.sub(r"\bdireitos?\b|\b(?:d[aeo]s?|a|ao)\b", " ", chave)
    # O "de" e o "da" que ligam nomes compostos também saem do mapa.
    return MAPA.get(" ".join(chave.split()))


MAPA = {" ".join(re.sub(r"\b(?:d[aeo]s?|a|ao)\b", " ", n).split()): a for n, a in AREA_DO_RAMO.items()}


def pelas_palavras(texto: str, permitidas: set[str], regras: dict[str, re.Pattern[str]] = PALAVRAS) -> set[str]:
    limpo = sem_acento(texto)
    return {area for area, regra in regras.items() if area in permitidas and regra.search(limpo)}


def areas_do_tema(tema: dict[str, Any]) -> set[str]:
    """Tema do STJ: a questão, depois a tese, e só então o assunto do processo, que muitas vezes é outro."""
    orgao = tema.get("orgaoJulgador") or ""
    permitidas = NO_ORGAO.get(orgao, set())
    base = {"Penal"} if orgao == "Terceira Seção" else set()
    questao, tese = tema.get("questao") or "", tema.get("teseFirmada") or ""
    achadas = pelas_palavras(questao, permitidas) or pelas_palavras(tese, permitidas)
    if not achadas and not base:
        achadas = pelas_palavras(" ; ".join(tema.get("assuntos") or []), permitidas, ASSUNTOS)
    return base | achadas


def data_iso(valor: str | None) -> str:
    try:
        return datetime.strptime(valor or "", "%d/%m/%Y").date().isoformat()
    except ValueError:
        return ""


def id_da_lei(norma: str) -> str:
    return re.sub(r"\W+", "-", norma.lower().replace("nº ", "").replace(".", "")).strip("-")


def reunir(resumos: dict, stj: dict, rg: dict, informativo: dict, lidas: dict[str, list[str]]) -> tuple[dict[str, Any], set[str]]:
    """Os registros desde DESDE, com as áreas; e os nomes de ramo que o mapa não conhece."""
    registros: dict[str, Any] = {}
    estranhos: set[str] = set()

    def por_ramo(nomes: list[str], origem: str) -> dict[str, str]:
        areas = {}
        for nome in nomes:
            area = area_do_ramo(nome)
            if area is None:
                estranhos.add(nome)
            elif area:
                areas[area] = origem
        return areas

    def guardar(ident: str, fonte: str, data: str, oficiais: dict[str, str], nossas: dict[str, str]) -> None:
        if ident in lidas:
            nossas = dict.fromkeys(lidas[ident], "leitura")
        areas = {**nossas, **oficiais}
        registros[ident] = {"fonte": fonte, "data": data, "areas": {a: areas[a] for a in LISTA if a in areas}}

    for lei in resumos["resumos"]:
        texto = f"{lei['titulo']} {lei['resumo']}"
        areas = por_ramo(lei.get("areas") or [], "resumo") or dict.fromkeys(pelas_palavras(texto, set(LISTA)), "regra")
        guardar(id_da_lei(lei["norma"]), "lei", lei.get("publicada_em") or lei["promovido_em"][:10], {}, areas)

    for tema in stj["temas"].values():
        julgado, afetado = data_iso(tema.get("dataJulgamento")), data_iso(tema.get("dataAfetacao"))
        if (julgado or afetado) >= DESDE:
            guardar(f"stj-tema-{tema['numero']}", "stj", julgado or afetado, {}, dict.fromkeys(areas_do_tema(tema), "regra"))

    itens = list(informativo["informativos"].values())
    ramos_do_tema: dict[str, list[str]] = {}
    for i in itens:
        if i.get("temaRG"):
            ramos_do_tema.setdefault(str(i["temaRG"]), []).extend(filter(None, i["ramoDireito"].split(";")))
    com_tese = set()
    for tema in rg["temas"].values():
        data = data_iso(tema.get("dataTese"))
        if data < DESDE or not (tema.get("tese") or "").strip():
            continue
        numero = str(tema["numero"])
        com_tese.add(numero)
        guardar(f"stf-tema-{numero}", "stf", data, por_ramo(ramos_do_tema.get(numero, []), "oficial"),
                dict.fromkeys(pelas_palavras(tema["titulo"], set(LISTA)), "regra"))
    vistos = set()
    for i in itens:
        data = data_iso(i["dataJulgamento"])
        chave = (data, " ".join(i["titulo"].split()))
        # O tema que já entrou com a tese, e o julgamento com vários processos, contam uma vez.
        if data < DESDE or str(i.get("temaRG") or "") in com_tese or chave in vistos:
            continue
        vistos.add(chave)
        guardar(i["id"].lower().replace("_", "-"), "stf", data, por_ramo(i["ramoDireito"].split(";") if i["ramoDireito"] else [], "oficial"),
                dict.fromkeys(pelas_palavras(f"{i['titulo']} ; {i['materia']}", set(LISTA)), "regra"))
    return dict(sorted(registros.items(), key=lambda r: (r[1]["data"], r[0]), reverse=True)), estranhos


def gerar(lidas: dict[str, list[str]]) -> tuple[dict[str, Any], set[str]]:
    ler = lambda caminho: json.loads(caminho.read_text(encoding="utf-8"))  # noqa: E731
    registros, estranhos = reunir(
        ler(RESUMOS), ler(DADOS / "flash_temas_stj.json"), ler(DADOS / "temas_rg_stf.json"), ler(DADOS / "informativo_stf.json"), lidas)
    return {
        "significado": SIGNIFICADO, "desde": DESDE, "areas": LISTA, "origens": ORIGENS,
        "sem_area": [i for i, r in registros.items() if not r["areas"]],
        "lidas": dict(sorted(lidas.items())), "registros": registros,
    }, estranhos


def escrever() -> None:
    """Regrava areas.json; o que foi fixado por leitura continua valendo."""
    lidas = json.loads(AREAS.read_text(encoding="utf-8"))["lidas"] if AREAS.exists() else {}
    dados, estranhos = gerar(lidas)
    # Um registro por linha: a mudança de uma área aparece sozinha no histórico.
    registros = ",\n".join(f"  {json.dumps(i)}: {json.dumps(r, ensure_ascii=False)}" for i, r in dados.pop("registros").items())
    corpo = json.dumps(dados, ensure_ascii=False, indent=1)
    AREAS.write_text(f'{corpo[:-2]},\n "registros": {{\n{registros}\n }}\n}}\n', encoding="utf-8")
    for nome in sorted(estranhos):
        print(f"área sem lugar na lista: {nome}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--escrever", action="store_true")
    args = parser.parse_args()
    if args.escrever:
        escrever()
    dados, estranhos = gerar(json.loads(AREAS.read_text(encoding="utf-8"))["lidas"] if AREAS.exists() else {})
    registros = dados["registros"].values()
    print(f"{len(registros)} registros; sem área: {len(dados['sem_area'])} {dict(Counter(r['fonte'] for r in registros if not r['areas']))}")
    for area in LISTA:
        print(f"{area:20}", dict(sorted(Counter(r["fonte"] for r in registros if area in r["areas"]).items())))
    print("nomes fora do mapa:", ", ".join(sorted(estranhos)) or "nenhum")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
