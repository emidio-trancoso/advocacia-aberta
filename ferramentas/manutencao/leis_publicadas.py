#!/usr/bin/env python3
"""Lê cada lei no dia em que sai e guarda o que ela muda no acervo e desde quando.

O texto compilado do Planalto só mostra a mudança quando ela já foi consolidada. Entre a
publicação e a entrada em vigor, quem consulta o artigo não sabe que ele vai mudar. Este
script parte da lista oficial do Senado, lê no Planalto a lei publicada e grava em
`data/leis_publicadas.json`, por artigo atingido: o texto novo ao pé da letra, a cláusula
de vigência como a lei a escreve e a data que sai dela.

Data que a cláusula não permite calcular fica vazia, e a consulta mostra a cláusula.

    python3 ferramentas/manutencao/leis_publicadas.py              # só as que faltam
    python3 ferramentas/manutencao/leis_publicadas.py --publicar
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import tempfile
import unicodedata
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import atualizar_sozinho as auto  # noqa: E402
import resumir_novidades as resumos  # noqa: E402

SAIDA = resumos.DADOS / "leis_publicadas.json"
LISTA = "https://legis.senado.leg.br/dadosabertos/legislacao/lista?tipo={tipo}&ano={ano}"
SEM_DATA_NA_PAGINA = "a página ainda não diz quando a lei foi publicada"
ESPECIES = {"LEI": "Lei", "LCP": "Lei Complementar", "EMC": "Emenda Constitucional", "MPV": "Medida Provisória"}
SIGNIFICADO = (
    "Leis já publicadas cujo texto novo ainda não vale, ou ainda não está no texto compilado da base. "
    "texto e clausula são cópia da lei; vale_desde vazio quer dizer que a lei não permite calcular a data."
)
# Data que não sai da conta, e sim de quem a decidiu.
DATA_DECIDIDA = {
    # O STF manteve 16/12/2026 como início da jornada de 42 horas.
    "Emenda Constitucional 141/2026": "2026-12-16",
}
SEM_CLAUSULA = (
    "A lei não diz quando entra em vigor. Vale a regra geral: 45 dias depois da publicação "
    "(art. 1º da Lei de Introdução às Normas do Direito Brasileiro)."
)
# Dias que o Planalto pode levar para pôr no texto compilado uma lei que já vale.
CONSOLIDACAO = 60
MESES = ("janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro",
         "outubro", "novembro", "dezembro")
ORDINAIS = ("primeiro", "segundo", "terceiro", "quarto", "quinto", "sexto", "sétimo", "oitavo", "nono", "décimo")
NUMERO_POR_EXTENSO = r"(?:\s*\([^)]*\))?"
ALVO = re.compile(
    r"(?P<especie>Lei Complementar|Decreto-Lei|Lei|Decreto|Medida Provisória)\s+n[º°o.]*\s*(?P<numero>\d[\d.]*)"
    r"|(?P<adct>Ato das Disposições Constitucionais Transitórias)|(?P<cf>Constituição Federal)",
)
ARTIGO = re.compile(r"^Art\.?\s*(\d[\d.]*)\s*[º°o]?\s*((?:-\s?[A-Z]{1,3})*)\s*[.\-–]?\s*", re.ASCII | re.IGNORECASE)


def paragrafos(bruto: str) -> list[str]:
    """O texto da lei, um parágrafo por linha, sem o que a página traz riscado."""
    bruto = re.sub(r"(?is)<(script|style|strike|s|del|head|title)\b.*?</\1>", " ", bruto)
    bruto = re.sub(r"(?is)<(\w+)\b[^>]*line-through[^>]*>.*?</\1>", " ", bruto)
    bruto = re.sub(r"(?i)</?(p|div|br|tr|table|h\d|blockquote)\b[^>]*>", "\x00", bruto)
    texto = html.unescape(re.sub(r"<[^>]+>", " ", bruto)).replace("\xa0", " ")
    linhas = (re.sub(r"\s+", " ", linha).strip() for linha in texto.split("\x00"))
    return [linha for linha in linhas if linha]


ABRE = ("“", "‘", "\"")
# Depois das aspas ainda vêm o (NR), a anotação do Planalto e o rótulo do link de vigência.
FIM_DE_CITACAO = re.compile(r"([”’\"])\s*(?:\([^)]*\)\s*)*(?:Vigência|Produção de efeitos?)?\s*[.;]?\s*$")
DIVISAO = re.compile(r"^[“‘\"\s]*(?:LIVRO|TÍTULO|CAPÍTULO|SEÇÃO|SUBSEÇÃO)\s+[IVXLC]+(?:-[A-Z]+)?\b", re.IGNORECASE)


def numero_do_artigo(linha: str) -> str:
    achado = ARTIGO.match(linha.lstrip("“‘\"' "))
    if not achado:
        return ""
    return achado.group(1).replace(".", "") + re.sub(r"\s", "", achado.group(2)).upper()


def partes(linhas: list[str]) -> list[dict[str, Any]]:
    """Os artigos da própria lei, cada um com o que ele diz e os trechos que cita entre aspas."""
    artigos: list[dict[str, Any]] = []
    aberta = simples = False
    for linha in linhas:
        if re.match(r"(Brasília,|Este texto não substitui)", linha):
            break
        citando = aberta or linha.startswith(ABRE)
        # Artigo citado abre aspas; e, dentro de aspas abertas, tudo é citação.
        if not citando and numero_do_artigo(linha):
            artigos.append({"numero": numero_do_artigo(linha), "proprio": [linha], "citado": []})
        elif artigos:
            artigos[-1]["citado" if citando else "proprio"].append(linha)
        # O termo entre aspas no meio da frase abre e fecha na mesma linha, e não encerra a citação.
        abre = linha.count("“") + linha.startswith(("‘", "\""))
        if linha.startswith(ABRE):
            simples = bool(re.match(r"“?\s*‘", linha))
        fim = FIM_DE_CITACAO.search(linha)
        if fim and fim.group(1) == "’" and not simples:
            fim = None  # aspa simples solta no meio de um artigo citado entre aspas duplas
        fecha = linha.count("”") + bool(fim and fim.group(1) != "”")
        if citando:
            aberta = not (fim and (fecha > abre or (not aberta and fecha >= abre)))
        else:
            aberta = abre > fecha
    return artigos


def limpar_citacao(linhas: list[str]) -> str:
    """O texto novo sem as aspas da lei alteradora, sem o (NR) e sem os rótulos de link do Planalto."""
    limpas = [
        re.sub(r"\s*(?:\(NR\)|\(?(?:Vigência|Produção de efeitos?)\)?)\s*$", "", linha).strip() for linha in linhas
    ]
    texto = "\n\n".join(linha for linha in limpas if linha)
    texto = re.sub(r"\s*\.(?:\s*\.){4,}\s*", " [...]\n\n", texto).strip()
    texto = re.sub(r"[\s“”‘’\"]*(?:\(NR\)?)?[\s“”‘’\"]*$", "", texto).lstrip("“‘\" ")
    texto = re.sub(r"[”’]\s*\(NR\)|(?m:^[\s“”‘’\"]+$)", "", texto)
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"(?:\[\.\.\.\]\s*){2,}", "[...]\n\n", texto)).strip()


def alvo_do_texto(texto: str) -> str:
    """ "Lei 13.105", "CF" ou "ADCT": o primeiro diploma que o comando da alteração nomeia."""
    achado = ALVO.search(texto)
    if not achado:
        return ""
    if achado.group("adct"):
        return "ADCT"
    if achado.group("cf"):
        return "ADCT" if "Ato das Disposições" in texto[: achado.start() + 200] and "Transitórias" in texto else "CF"
    return f"{achado.group('especie')} {achado.group('numero').rstrip('.')}"


def artigos_citados(texto: str) -> set[str]:
    """Os números depois de "art." ou "arts.", com o intervalo "19 a 32" aberto."""
    numeros: set[str] = set()
    # "450, exceto os §§ 1º e 5º, 461" e "58, caput, 60, § 3º, 62": o pedaço do artigo não corta a lista.
    texto = re.sub(r"\s*,\s*(?:exceto\s+)?(?:os?\s+)?(?:§§?\s*\d+º(?:\s*(?:,|e)\s*\d+º)*|caput)(?=\s*(?:,|e\b|;))", "", texto)
    texto = re.sub(r"\s*\(VETADO\)", "", texto)  # "arts. 4º (VETADO) e 7º": o veto a um não corta os outros
    um = r"\d[\d.]*\s*[º°o]?(?:\s?-\s?[A-Z]{1,2}\b)?"
    for grupo in re.finditer(rf"\barts?\.\s*({um}(?:\s*(?:,|e|a|ao)\s*(?:arts?\.\s*)?{um})*)", texto):
        anterior, ligacao = "", ""
        for item in re.finditer(rf"({um})|\b(ao?)\b", grupo.group(1)):
            if item.group(2):
                ligacao = "a"
                continue
            numero = re.sub(r"[\s.º°o]", "", item.group(1))
            if ligacao:
                # "1º a 5º-A" passa pelo 5; "168-A a 168-C" passa pelo 168-B.
                (de, letra_de), (ate, letra_ate) = (n.partition("-")[::2] for n in (anterior, numero))
                numeros |= {str(n) for n in range(int(de) + 1, int(ate) + (1 if letra_ate and de != ate else 0))}
                if de == ate and len(letra_de) == len(letra_ate) == 1:
                    numeros |= {f"{de}-{chr(n)}" for n in range(ord(letra_de), ord(letra_ate))}
            numeros.add(numero)
            anterior, ligacao = numero, ""
    return numeros


def alteracoes(artigos: list[dict[str, Any]]) -> list[dict[str, str]]:
    achadas: list[dict[str, str]] = []
    alvo = ""
    for artigo in artigos:
        comando = " ".join(artigo["proprio"])
        if artigo["citado"]:
            alvo = alvo_do_texto(comando) or alvo
            atual: list[str] = []
            numero = ""
            for linha in [*artigo["citado"], ""]:
                novo = numero_do_artigo(linha)
                divisao = DIVISAO.match(linha)
                if (novo or divisao or not linha) and numero:
                    achadas.append({"alvo": alvo, "artigo": numero, "pelo": artigo["numero"], "tipo": "redacao",
                                    "texto": limpar_citacao(atual)})
                    atual = []
                if novo or divisao:
                    numero, atual = novo, []
                atual.append(linha)
        elif re.search(r"\b[Ff]icam? revogad|\b[Rr]evogam-se|\b[Rr]evoga-se", comando):
            for trecho in re.split(r"(?=\b[IVXL]+\s*[-–]\s)", comando):
                if "(Revogad" in trecho:
                    continue  # a própria revogação já caiu
                trecho = re.sub(r"\s*\([^)]*pela? (?:Lei|Medida)[^)]*\)", "", trecho)
                lista = re.search(r"seguintes dispositivos d[aoe]\s+", trecho)
                if lista and (diploma := ALVO.match(trecho, lista.end())):
                    # "os seguintes dispositivos da Lei nº X: a) o art. 13; b)...": o diploma vem antes.
                    for numero in sorted(artigos_citados(trecho[diploma.end():])):
                        achadas.append({"alvo": alvo_do_texto(diploma.group(0)), "artigo": numero,
                                        "pelo": artigo["numero"], "tipo": "revogacao", "texto": trecho.strip(" ;")})
                    continue
                inicio = 0
                for diploma in ALVO.finditer(trecho):
                    antes, inicio = trecho[inicio:diploma.start()], diploma.end()
                    for numero in sorted(artigos_citados(antes)):
                        achadas.append({"alvo": alvo_do_texto(diploma.group(0)), "artigo": numero,
                                        "pelo": artigo["numero"], "tipo": "revogacao", "texto": trecho.strip(" ;")})
    return achadas


def somar(publicada: date, quantos: int, unidade: str) -> date:
    """A contagem do art. 8º, § 1º, da LC 95/1998: conta o dia da publicação e vale no dia seguinte ao último.

    Mês e ano acabam no dia de mesmo número, e a lei vale no seguinte: o STJ fixou 18/03/2016 para o
    CPC, publicado em 17/03/2015 com um ano de prazo (Enunciado Administrativo 1).
    """
    if unidade.startswith("dia"):
        return publicada + timedelta(days=quantos)
    meses = publicada.month - 1 + quantos * (12 if unidade.startswith("ano") else 1)
    ano, mes = publicada.year + meses // 12, meses % 12 + 1
    ultimo = (date(ano + mes // 12, mes % 12 + 1, 1) - timedelta(days=1)).day
    return date(ano, mes, min(publicada.day, ultimo)) + timedelta(days=1)


def data_da_expressao(texto: str, publicada: date) -> tuple[date | None, str]:
    """A primeira data que o trecho da cláusula diz, e o prazo quando ela vem de um."""
    achadas: list[tuple[int, date, str]] = []
    for m in re.finditer(rf"(\d{{1,2}})\s*[º°o]?\s+de\s+({'|'.join(MESES)})\s+de\s+(\d{{4}})", texto):
        # "Lei nº 11.945, de 4 de junho de 2009" é o nome da lei, e não prazo.
        if not re.search(r"\d,\s+de\s+$", texto[: m.start()]):
            achadas.append((m.start(), date(int(m.group(3)), MESES.index(m.group(2)) + 1, int(m.group(1))), ""))
    for m in re.finditer(rf"primeiro dia do ({'|'.join(ORDINAIS)}) mês (?:subsequente|seguinte)", texto):
        meses = publicada.month - 1 + ORDINAIS.index(m.group(1)) + 1
        achadas.append((m.start(), date(publicada.year + meses // 12, meses % 12 + 1, 1), ""))
    for m in re.finditer(r"1\s*[º°o]?\s+de\s+janeiro\s+do\s+(?:ano|exercício)\s+(?:seguinte|subsequente)", texto):
        dia = date(publicada.year + 1, 1, 1)
        minimo = re.search(rf"mínimo de (\d+){NUMERO_POR_EXTENSO}\s*dias", texto[m.end():])
        if minimo:
            dia = max(dia, publicada + timedelta(days=int(minimo.group(1))))
        return dia, ""
    for m in re.finditer(rf"(\d+)\s*[º°o]?{NUMERO_POR_EXTENSO}\s*(dias?|m[eê]s(?:es)?|anos?)\b", texto):
        unidade = unicodedata.normalize("NFD", m.group(2)).encode("ascii", "ignore").decode()
        achadas.append((m.start(), somar(publicada, int(m.group(1)), unidade), f"{m.group(1)} {m.group(2)}"))
    for m in re.finditer(r"na data d[ea]\s+(?:sua\s+)?publicação", texto):
        achadas.append((m.start(), publicada, ""))
    if not achadas:
        return None, ""
    _, dia, prazo = min(achadas)
    return dia, prazo


def clausula_de_vigencia(artigos: list[dict[str, Any]]) -> str:
    """O artigo que diz quando a lei passa a valer. Há página com espaço no meio das palavras."""
    for artigo in reversed(artigos):
        junto = re.sub(r"\s", "", artigo["proprio"][0]).lower()
        if re.search(r"entr(a|am|ará|arão|a-se)emvig(or|ência)", junto):
            return " ".join(artigo["proprio"])
    return ""


def itens_da_clausula(clausula: str) -> tuple[str, list[str]]:
    """A cabeça e os incisos. Inciso que a página repete com redação nova fica só na última."""
    pedacos = re.split(r"(?<![\w.])(?=[IVX]+\s*[-–]\s)", clausula)
    por_numero: dict[str, str] = {}
    for item in pedacos[1:]:
        por_numero[re.match(r"[IVX]+", item).group(0)] = item
    return pedacos[0], [
        item for item in por_numero.values()
        if not re.fullmatch(r"[IVX]+\s*[-–]\s*\(?VETADO\)?[\s;.]*e?\s*", item)
    ]


def em_parte(item: str, numero: str) -> bool:
    """O inciso pega só um pedaço do artigo: "inciso V do art. 23", "450, exceto os §§ 1º e 5º"."""
    aqui = rf"\b{re.escape(numero)}\s*[º°o]?(?![\d-])"
    antes = rf"(?:inciso|alínea|§§?)[^;]{{0,40}}\bd[oa]s?\s+arts?\.\s*{aqui}"
    depois = rf"{aqui}\s*,?\s*(?:exceto|caput|§|inciso|na parte|apenas)"
    return bool(re.search(f"{antes}|{depois}", item))


def vigencia(clausula: str, publicada: date | None, alteracao: dict[str, str]) -> tuple[str, str, date | None]:
    """Desde quando uma alteração vale, o prazo, e a data mais distante que a cláusula admite para ela.

    Data vazia quer dizer que a cláusula dá mais de uma resposta para o artigo; o limite diz se
    alguma delas ainda está por vir.
    """
    if not clausula or not publicada:
        return "", "", None

    def certa(achada: tuple[date | None, str]) -> tuple[str, str, date | None]:
        return (achada[0].isoformat() if achada[0] else "", achada[1], achada[0])

    cabeca, itens = itens_da_clausula(clausula)
    # "entra em vigor na data de sua publicação e produz efeitos a partir de X": o que se sente é X.
    efeitos = re.split(r"\bproduz\w*\b", cabeca, maxsplit=1)
    if not itens:
        dia, prazo = data_da_expressao(efeitos[-1], publicada)
        if re.search(r"quanto a|em relação a|exceto|ressalvad|observad", cabeca):
            return "", "", dia
        return certa((dia, prazo))
    pelo, artigo = alteracao["pelo"], alteracao["artigo"]
    so_para = artigos_citados(efeitos[-1]) if len(efeitos) > 1 else set()
    if so_para and pelo not in so_para:
        return certa(data_da_expressao(efeitos[0], publicada))

    certos: list[tuple[date | None, str]] = []
    duvidosos: list[tuple[date | None, str]] = []
    demais: list[tuple[date | None, str]] = []
    for item in itens:
        data = data_da_expressao(item, publicada)
        citados = artigos_citados(item)
        if re.search(r"demais\s+(?:dispositivos|artigos)", item):
            demais.append(data)
        elif re.search(r"\bpartes? (?:em )?que|alteraç(?:ão|ões) promovid", item):
            # O inciso nomeia o artigo da lei alterada; sem nome, pode ser qualquer um dos que ela muda.
            if artigo in citados or (pelo in citados and not citados - {pelo}):
                duvidosos.append(data)
        elif pelo in citados:
            (duvidosos if em_parte(item, pelo) else certos).append(data)
        elif not citados:
            duvidosos.append(data)  # "Capítulo IV", "Seções I e II": só lendo a lei
    da_cabeca = data_da_expressao(efeitos[-1], publicada)
    resto = demais or [da_cabeca if da_cabeca[0] else data_da_expressao(cabeca, publicada)]
    if len(certos) == 1 and not duvidosos:
        return certa(certos[0])
    if not certos and not duvidosos:
        return certa(resto[0])
    datas = [d for d, _ in [*certos, *duvidosos, *resto] if d]
    return "", "", max(datas, default=None)


def data_da_publicacao(texto: str) -> date | None:
    achado = re.search(r"publicad[oa] no D\.?O\.?U\.?\s*(?:de)?\s*(\d{1,2})\s*[º°o]?\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})", texto)
    return date(int(achado.group(3)), int(achado.group(2)), int(achado.group(1))) if achado else None


def ler_lei(bruto: str, norma: str = "") -> dict[str, Any]:
    linhas = paragrafos(bruto)
    artigos = partes(linhas)
    publicada = data_da_publicacao(" ".join(linhas))
    clausula = clausula_de_vigencia(artigos)
    if not clausula and artigos and "emvigor" not in re.sub(r"\s", "", " ".join(linhas)).lower():
        clausula = SEM_CLAUSULA
    mudancas = []
    for alteracao in alteracoes(artigos):
        dia, prazo, limite = vigencia(clausula, publicada, alteracao)
        mudancas.append({**alteracao, "vale_desde": DATA_DECIDIDA.get(norma, dia), "prazo": prazo,
                         "limite": limite.isoformat() if limite else ""})
    return {"publicada_em": publicada.isoformat() if publicada else "", "clausula": clausula, "alteracoes": mudancas}


def acervo() -> dict[str, dict[str, Any]]:
    """Cada diploma da base pelo nome que a lei alteradora usa: "Lei 13.105", "CF", "ADCT"."""
    diplomas = {}
    for caminho in sorted(resumos.DADOS.glob("lei_*.json")):
        diploma = json.loads(caminho.read_text(encoding="utf-8"))
        nome = diploma["_meta"]["lei"].split("/")[0].strip()
        if nome.startswith("ADCT"):
            nome = "ADCT"
        elif nome.startswith("Constituição"):
            nome = "CF"
        diplomas[nome] = diploma
    return diplomas


def lista_do_senado(ano: int) -> list[tuple[str, str]]:
    """As normas do ano: ("LEI-15479-2026", "Lei 15.479/2026")."""
    normas = []
    for tipo, especie in ESPECIES.items():
        pedido = urllib.request.Request(
            LISTA.format(tipo=tipo, ano=ano),
            headers={"Accept": "application/json", "User-Agent": "advocacia-aberta"},
        )
        with urllib.request.urlopen(pedido, timeout=60) as resposta:
            documentos = (json.load(resposta)["ListaDocumento"].get("documentos") or {}).get("documento") or []
        for item in documentos if isinstance(documentos, list) else [documentos]:
            achado = re.match(rf"{tipo}-(\d+)-(\d{{4}})", item["norma"])
            if achado:
                numero = f"{int(achado.group(1)):,}".replace(",", ".")
                normas.append((achado.group(0), f"{especie} {numero}/{achado.group(2)}"))
    return normas


def endereco(norma: str) -> str:
    nome, ano = norma.split("/")
    especie, numero = nome.rsplit(" ", 1)
    return resumos.endereco_da_lei(f"{especie} nº {numero}, de {ano}")


def decodificar(caminho: Path) -> str:
    bruto = caminho.read_bytes()
    try:
        return bruto.decode("utf-8")
    except UnicodeDecodeError:
        return bruto.decode("cp1252", "replace")


def ajustada_por(texto: str, norma: str) -> list[str]:
    """As leis que já mexeram neste texto novo depois de publicado, pelas anotações do Planalto."""
    leis = {
        f"{m.group(1)} {m.group(2)}/{m.group(3)}"
        for m in re.finditer(r"\((?:Redação dada|Incluíd[oa]|Acrescid[oa]) pela\s+(Lei Complementar|Lei|Medida Provisória|"
                             r"Emenda Constitucional)\s+nº\s*([\d.]+),\s+de\s+(\d{4})\)", texto)
    }
    return sorted(leis - {norma})


def do_acervo(
    norma: str, url: str, lida: dict[str, Any], diplomas: dict[str, dict[str, Any]], hoje: date
) -> list[dict[str, str]]:
    """As mudanças que atingem a base e que o texto compilado ainda não conta."""
    linhas: dict[tuple[str, ...], dict[str, str]] = {}
    for mudanca in lida["alteracoes"]:
        diploma = diplomas.get(mudanca["alvo"])
        if re.fullmatch(r"Art\.?\s*[\dº°o.\-A-Z]+\s*\(?VETADO\)?\.?", mudanca["texto"]):
            continue  # o veto não cria nem muda artigo
        if not diploma or not por_vir(mudanca, norma, diploma, hoje):
            continue
        if mudanca["tipo"] == "revogacao" and mudanca["artigo"] not in diploma["artigos"]:
            continue
        chave = (diploma["_meta"]["codigo"], mudanca["artigo"], mudanca["tipo"], mudanca["texto"])
        linhas.setdefault(chave, {
            "codigo": chave[0], "artigo": mudanca["artigo"], "tipo": mudanca["tipo"], "norma": norma, "url": url,
            "publicada_em": lida["publicada_em"], "prazo": mudanca["prazo"], "vale_desde": mudanca["vale_desde"],
            "limite": mudanca["limite"], "ajustada_por": ajustada_por(mudanca["texto"], norma), "clausula": lida["clausula"], "texto": mudanca["texto"],
        })
    return list(linhas.values())


def por_vir(mudanca: dict[str, str], norma: str, diploma: dict[str, Any], hoje: date) -> bool:
    """Fica até valer. Depois, só enquanto o texto compilado não trouxer a lei, por até dois meses."""
    data = mudanca["vale_desde"] or mudanca["limite"]
    if data > hoje.isoformat():
        return True
    if not data or data < (hoje - timedelta(days=CONSOLIDACAO)).isoformat():
        return False
    artigo = diploma["artigos"].get(mudanca["artigo"])
    especie, numero = norma.split("/")[0].rsplit(" ", 1)
    return not (artigo and re.search(rf"{especie}\s+n?[º°o.]*\s*{re.escape(numero)}(?!\d)", artigo["texto"]))


def ler(chave: str, norma: str, diplomas: dict[str, dict[str, Any]], pasta: Path, hoje: date) -> list[dict[str, str]]:
    url = endereco(norma)
    arquivo = pasta / f"{chave}.htm"
    auto.base.baixar(url, arquivo)
    lida = ler_lei(decodificar(arquivo), norma)
    if not lida["publicada_em"] and not norma.startswith("Medida"):
        raise RuntimeError(SEM_DATA_NA_PAGINA)
    return do_acervo(norma, url, lida, diplomas, hoje)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tudo", action="store_true", help="lê de novo todas as leis deste ano e do anterior")
    parser.add_argument("--publicar", action="store_true")
    parser.add_argument("--relato", type=Path, help="grava aqui as leis que não foram lidas")
    args = parser.parse_args()

    hoje = datetime.now(timezone(timedelta(hours=-3))).date()
    anterior = json.loads(SAIDA.read_text(encoding="utf-8")) if SAIDA.exists() else {"_meta": {}, "alteracoes": []}
    # A lei que ainda vai valer é lida de novo a cada rodada: ela pode ser retificada antes disso.
    esperando = {m["norma"] for m in anterior["alteracoes"]}
    ja_lidas = set() if args.tudo else set(anterior["_meta"].get("lidas", []))
    normas = dict(n for ano in (hoje.year - 1, hoje.year) for n in lista_do_senado(ano))
    faltam = {chave: norma for chave, norma in normas.items() if chave not in ja_lidas or norma in esperando}
    lidas = set(ja_lidas)
    diplomas = acervo()
    por_codigo = {d["_meta"]["codigo"]: d for d in diplomas.values()}

    novas: list[dict[str, str]] = []
    falhas: dict[str, str] = {}
    with tempfile.TemporaryDirectory() as pasta, ThreadPoolExecutor(6) as fila:
        rodando = {c: fila.submit(ler, c, n, diplomas, Path(pasta), hoje) for c, n in faltam.items()}
        for chave, tarefa in rodando.items():
            try:
                novas += tarefa.result()
                lidas.add(chave)
            except Exception as erro:  # a página que falhou volta na próxima rodada
                falhas[faltam[chave]] = (str(erro).strip().splitlines() or [type(erro).__name__])[-1][:200]

    relidas = {norma for norma in faltam.values() if norma not in falhas}
    mantidas = [
        m for m in anterior["alteracoes"]
        if m["norma"] not in relidas and m["codigo"] in por_codigo and por_vir(m, m["norma"], por_codigo[m["codigo"]], hoje)
    ]
    mudancas = sorted([*mantidas, *novas], key=lambda m: (m["codigo"], m["artigo"], m["vale_desde"] or "9", m["norma"]))
    ids = sorted(lidas & set(normas)) or sorted(lidas)
    for norma, motivo in falhas.items():
        print(f"não li {norma}: {motivo}", file=sys.stderr)
    if args.relato:
        # Lei do dia cuja página ainda não traz a data é espera normal, não falha.
        args.relato.write_text(json.dumps({"falhas": {
            norma: motivo for norma, motivo in falhas.items() if motivo != SEM_DATA_NA_PAGINA
        }}, ensure_ascii=False), encoding="utf-8")
    if mudancas == anterior["alteracoes"] and ids == anterior["_meta"].get("lidas"):
        print("nenhuma lei nova")
        return 0
    SAIDA.write_text(json.dumps({
        "_meta": {"significado": SIGNIFICADO, "gerado_em": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                  "fonte": "Senado Federal (lista das normas) e Planalto (texto publicado)", "lidas": ids},
        "alteracoes": mudancas,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    auto.rodar(str(auto.MANUTENCAO / "gerar_catalogo.py"), "--escrever")
    print(f"{len(relidas)} leis lidas; {len(mudancas)} mudanças de artigo ainda por valer ou por consolidar")
    if args.publicar:
        nomes = sorted(normas[c] for c in lidas - ja_lidas if c in normas)
        auto.publicar("leis publicadas: " + (", ".join(nomes[:3]) or "o que mudou nas leis que ainda vão valer")
                      + (f" e mais {len(nomes) - 3}" if len(nomes) > 3 else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
