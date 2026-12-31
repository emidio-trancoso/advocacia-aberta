#!/usr/bin/env python3
"""Coleta, transforma, valida e compara snapshots da base jurídica.

O comando nunca altera os dados publicados durante ``executar``, ``coletar`` ou
``transformar``. A cópia para o diretório consumido pelo motor exige a ação
``promover`` e a confirmação literal ``PROMOVER``.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime, parsedate_to_datetime
import hashlib
from html import unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Iterable, Iterator
from urllib.parse import quote, urljoin, urlparse
import zipfile
from xml.etree.ElementTree import iterparse


# Páginas antigas do Planalto acumulam milhares de tags inline sem fechamento
# (ex.: Decreto-Lei 1.001/1969, árvore com profundidade ~1.700); os percursos
# recursivos da árvore precisam de limite maior que o padrão do interpretador.
sys.setrecursionlimit(50000)

ROOT = Path(__file__).resolve().parents[2]
MANIFESTO_PADRAO = ROOT / "base-juridica" / "fontes.json"
AREA_PADRAO = ROOT / ".atualizacao-base-juridica"
VERIFICACOES_PADRAO = ROOT / "base-juridica" / "verificacoes.json"
USER_AGENT = (
    "Mozilla/5.0 (compatible; Advocacia-Aberta/1.0; "
    "+https://github.com/emidio-a11y/advocacia-aberta)"
)
ADAPTADORES = {
    "planalto_html_v1",
    "sumulas_stj_html_v1",
    "sumulas_stf_html_v1",
    "jt_stj_html_v1",
    "temas_stj_csv_v1",
    "temas_rg_stf_html_v1",
    "informativo_stf_xlsx_v1",
    "espelhos_stj_ckan_v1",
}
HOSTS_OFICIAIS = {
    "www.planalto.gov.br",
    "planalto.gov.br",
    "processo.stj.jus.br",
    "scon.stj.jus.br",
    "www.stj.jus.br",
    "ww2.stj.jus.br",
    "dadosabertos.web.stj.jus.br",
    "portal.stf.jus.br",
    "jurisprudencia.stf.jus.br",
    "www.stf.jus.br",
}
LIMITE_MUDANCA_PERCENTUAL_PADRAO = 25
LIMITE_MUDANCA_MINIMO_PADRAO = 20
TIPOS_CONTEUDO_ESPERADOS = {
    ".html": {"text/html", "application/xhtml+xml"},
    ".csv": {"text/csv", "application/csv", "application/octet-stream"},
    ".json": {"application/json", "text/json", "application/octet-stream"},
}


def agora_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def hoje() -> str:
    """Dia corrente em UTC.

    Não usar em `gerado_em`: uma data pura não diz a hora, então quem exibe não
    consegue converter para o fuso do leitor — um snapshot gerado às 23h de 29/07
    em Brasília fica gravado como 30/07 e aparece assim para sempre. Os metadados
    publicados usam `agora_utc()`, que preserva o instante.
    """
    return datetime.now(timezone.utc).date().isoformat()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as arquivo:
        for bloco in iter(lambda: arquivo.read(1024 * 1024), b""):
            digest.update(bloco)
    return digest.hexdigest()


def carregar_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as arquivo:
        valor = json.load(arquivo)
    if not isinstance(valor, dict):
        raise ValueError(f"{path}: a raiz do JSON precisa ser um objeto")
    return valor


def salvar_json(path: Path, valor: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporario = path.with_suffix(path.suffix + ".tmp")
    temporario.write_text(
        json.dumps(valor, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    temporario.replace(path)


def texto_normalizado(valor: str) -> str:
    return re.sub(r"\s+", " ", unescape(valor).replace("\u200b", "")).strip()


def corrigir_mojibake(valor: str) -> str:
    """Recupera texto UTF-8 que foi reinterpretado como cp1252 e reencodado.

    A exporta\u00e7\u00e3o de temas de repercuss\u00e3o geral do STF entrega c\u00e9lulas com
    mojibake ("N\u00c3\u00a3o h\u00c3\u00a1" no lugar de "N\u00e3o h\u00e1") ao lado de c\u00e9lulas j\u00e1 corretas
    ("Tr\u00e2nsito em Julgado"), \u00e0s vezes na mesma linha. A volta cp1252\u2192utf-8 \u00e9
    autovalidante: s\u00f3 altera a string quando os bytes cp1252 formam UTF-8
    v\u00e1lido \u2014 condi\u00e7\u00e3o que o mojibake satisfaz e que uma letra acentuada isolada
    (UTF-8 genu\u00edno) n\u00e3o satisfaz \u2014, ent\u00e3o o texto correto passa intacto.
    """
    try:
        return valor.encode("cp1252").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return valor


def decodificar_html(path: Path) -> str:
    bruto = path.read_bytes()
    if bruto.startswith((b"\xff\xfe", b"\xfe\xff")):
        # O Planalto publica algumas páginas em UTF-16 com BOM (ex.: Lei
        # 11.340/2006); o BOM prevalece sobre o charset declarado no HTML.
        # Um byte solto ao final (fora do fluxo de pares UTF-16) é descartado.
        return bruto[: len(bruto) - (len(bruto) % 2)].decode("utf-16")
    inicio = bruto[:4096].decode("ascii", errors="ignore")
    charset = re.search(r"charset\s*=\s*[\"']?([\w-]+)", inicio, re.IGNORECASE)
    candidatos = [charset.group(1)] if charset else []
    candidatos.extend(["utf-8-sig", "cp1252", "latin-1"])
    for encoding in candidatos:
        try:
            return bruto.decode(encoding)
        except (LookupError, UnicodeDecodeError):
            continue
    return bruto.decode("utf-8", errors="replace")


@dataclass
class Elemento:
    tag: str
    atributos: dict[str, str] = field(default_factory=dict)
    pai: Elemento | None = None
    filhos: list[Elemento | str] = field(default_factory=list)

    @property
    def classes(self) -> set[str]:
        return set(self.atributos.get("class", "").split())


class ArvoreHTML(HTMLParser):
    VAZIOS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
    BLOCOS = {"blockquote", "body", "div", "documento", "html", "li", "ol", "p", "table", "tbody", "td", "th", "tr", "ul"}
    INLINE = {"a", "b", "del", "em", "font", "i", "s", "small", "span", "strike", "strong", "sub", "sup", "u"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.raiz = Elemento("documento")
        self.pilha = [self.raiz]

    def handle_starttag(
        self, tag: str, attrs: list[tuple[str, str | None]]
    ) -> None:
        if tag.lower() == "p":
            # Um novo <p> fecha implicitamente o <p> anterior não fechado,
            # como no HTML5; o Planalto publica parágrafos sem </p>.
            for indice in range(len(self.pilha) - 1, 0, -1):
                if self.pilha[indice].tag == "p":
                    del self.pilha[indice:]
                    break
                if self.pilha[indice].tag in self.BLOCOS:
                    break
        elemento = Elemento(
            tag.lower(), {chave: valor or "" for chave, valor in attrs}, self.pilha[-1]
        )
        self.pilha[-1].filhos.append(elemento)
        if tag.lower() not in self.VAZIOS:
            self.pilha.append(elemento)

    def handle_startendtag(
        self, tag: str, attrs: list[tuple[str, str | None]]
    ) -> None:
        self.handle_starttag(tag, attrs)
        if tag.lower() not in self.VAZIOS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        for indice in range(len(self.pilha) - 1, 0, -1):
            if self.pilha[indice].tag == tag:
                del self.pilha[indice:]
                return
            if tag in self.INLINE and self.pilha[indice].tag in self.BLOCOS:
                # Fechamento órfão de tag inline (comum no HTML do Planalto)
                # não pode derrubar o bloco que contém o texto.
                return

    def handle_data(self, data: str) -> None:
        if data:
            self.pilha[-1].filhos.append(data)


def analisar_html(conteudo: str) -> Elemento:
    parser = ArvoreHTML()
    parser.feed(conteudo)
    return parser.raiz


def percorrer(no: Elemento) -> Iterator[Elemento]:
    yield no
    for filho in no.filhos:
        if isinstance(filho, Elemento):
            yield from percorrer(filho)


def buscar(
    no: Elemento, *, tag: str | None = None, classe: str | None = None
) -> Iterator[Elemento]:
    for item in percorrer(no):
        if tag is not None and item.tag != tag:
            continue
        if classe is not None and classe not in item.classes:
            continue
        yield item


def primeiro(
    no: Elemento, *, tag: str | None = None, classe: str | None = None
) -> Elemento | None:
    return next(buscar(no, tag=tag, classe=classe), None)


def texto_elemento(no: Elemento, preservar_linhas: bool = False) -> str:
    partes: list[str] = []

    def visitar(item: Elemento | str) -> None:
        if isinstance(item, str):
            partes.append(item)
            return
        if item.tag in {"script", "style", "noscript"}:
            return
        if item.tag == "br":
            partes.append("\n")
            return
        for filho in item.filhos:
            visitar(filho)
        if item.tag in {"p", "div", "li", "tr", "h1", "h2", "h3", "h4"}:
            partes.append("\n")

    visitar(no)
    texto = unescape("".join(partes)).replace("\xa0", " ").replace("\u200b", "")
    if not preservar_linhas:
        return texto_normalizado(texto)
    linhas = [texto_normalizado(linha) for linha in texto.splitlines()]
    return "\n".join(linha for linha in linhas if linha)


def tem_ancestral_riscado(no: Elemento) -> bool:
    atual: Elemento | None = no
    while atual is not None:
        estilo = atual.atributos.get("style", "").lower()
        if atual.tag in {"s", "strike", "del"} or "line-through" in estilo:
            return True
        atual = atual.pai
    return False


def paragrafo_riscado(no: Elemento) -> bool:
    """Parágrafo que a página exibe inteiramente riscado (redação anterior).

    O Planalto marca a redação anterior de duas formas: riscando um ancestral
    do parágrafo (``<p style="text-decoration: line-through">``) ou, com muito
    mais frequência, abrindo o ``<strike>`` dentro do próprio ``<p>``, depois da
    âncora (``<p><font><a name="art26§2"></a><strike>§ 2º ...</strike>``, Lei
    9.514). A segunda forma escapava à checagem por ancestrais, e a redação
    revogada entrava no artigo como texto comum, antes da vigente (BASE-050).

    Vale riscado quando **todo** o texto visível do parágrafo está dentro de
    uma marca de riscado. Parágrafo parcialmente riscado — texto riscado seguido
    de "(Revogado pela Lei ...)" ou "(Vide ADIN ...)" fora da marca — não conta:
    a anotação é informação da fonte sobre aquele dispositivo e fica preservada
    junto dele.
    """
    if tem_ancestral_riscado(no):
        return True
    total = riscados = 0

    def visitar(item: Elemento | str, dentro: bool) -> None:
        nonlocal total, riscados
        if isinstance(item, str):
            if item.replace("\xa0", " ").strip():
                total += 1
                riscados += dentro
            return
        if item.tag in {"script", "style", "noscript"}:
            return
        estilo = item.atributos.get("style", "").lower()
        dentro = dentro or item.tag in {"s", "strike", "del"} or "line-through" in estilo
        for filho in item.filhos:
            visitar(filho, dentro)

    visitar(no, False)
    return total > 0 and riscados == total


def ler_cabecalhos(path: Path) -> dict[str, str]:
    texto = path.read_text(encoding="latin-1", errors="replace")
    blocos = re.split(r"\r?\n\r?\n", texto.strip())
    ultimo = next((bloco for bloco in reversed(blocos) if bloco.startswith("HTTP/")), "")
    resultado: dict[str, str] = {}
    for linha in ultimo.splitlines()[1:]:
        if ":" in linha:
            chave, valor = linha.split(":", 1)
            resultado[chave.lower().strip()] = valor.strip()
    return resultado


def validar_url_oficial(url: str) -> None:
    try:
        partes = urlparse(url)
        porta = partes.port
    except ValueError as erro:
        raise ValueError(f"URL de coleta inválida: {url}") from erro
    host = (partes.hostname or "").lower()
    if (
        partes.scheme.lower() != "https"
        or host not in HOSTS_OFICIAIS
        or porta not in (None, 443)
        or partes.username is not None
        or partes.password is not None
    ):
        raise ValueError(f"URL de coleta fora dos domínios oficiais: {url}")


def validar_tipo_conteudo(destino: Path, content_type: str | None) -> None:
    esperados = TIPOS_CONTEUDO_ESPERADOS.get(destino.suffix.lower())
    if not esperados:
        return
    recebido = (content_type or "").split(";", 1)[0].strip().lower()
    if recebido not in esperados:
        raise RuntimeError(
            f"tipo de conteúdo inesperado para {destino.name}: "
            f"{content_type or 'ausente'}"
        )


def executar_curl(comando: list[str]) -> subprocess.CompletedProcess[str]:
    """Executa o ``curl`` preservando o motivo real da falha. Sem isto, o
    ``CalledProcessError`` vira apenas ``exit status 60`` no relatório — o
    monitor diria que uma fonte falhou sem dizer que foi problema de
    certificado (STF) ou bloqueio 403 (WAF do STJ), que é o que orienta a ação."""
    try:
        return subprocess.run(comando, check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError as erro:
        linhas = [l for l in (erro.stderr or "").strip().splitlines() if l.strip()]
        motivo = linhas[-1] if linhas else f"curl encerrou com código {erro.returncode}"
        raise RuntimeError(f"curl ({erro.returncode}): {motivo}") from erro


def baixar(url: str, destino: Path) -> dict[str, Any]:
    validar_url_oficial(url)
    destino.parent.mkdir(parents=True, exist_ok=True)
    temporario = destino.with_suffix(destino.suffix + ".part")
    cabecalhos_path = destino.with_suffix(destino.suffix + ".headers")
    comando = [
        "curl",
        "--location",
        "--fail",
        "--silent",
        "--show-error",
        "--compressed",
        "--retry",
        "3",
        "--retry-all-errors",
        "--connect-timeout",
        "20",
        "--max-time",
        "180",
        "--user-agent",
        USER_AGENT,
        "--dump-header",
        str(cabecalhos_path),
        "--write-out",
        "%{url_effective}",
        "--output",
        str(temporario),
        url,
    ]
    resultado = executar_curl(comando)
    url_efetiva = resultado.stdout.strip() or url
    try:
        validar_url_oficial(url_efetiva)
    except ValueError:
        temporario.unlink(missing_ok=True)
        cabecalhos_path.unlink(missing_ok=True)
        raise
    if not temporario.exists() or temporario.stat().st_size == 0:
        raise RuntimeError(f"download vazio: {url}")
    cabecalhos = ler_cabecalhos(cabecalhos_path)
    try:
        validar_tipo_conteudo(destino, cabecalhos.get("content-type"))
    except RuntimeError:
        temporario.unlink(missing_ok=True)
        cabecalhos_path.unlink(missing_ok=True)
        raise
    temporario.replace(destino)
    return {
        "url": url,
        "url_efetiva": url_efetiva,
        "arquivo": str(destino),
        "coletado_em": agora_utc(),
        "bytes": destino.stat().st_size,
        "sha256": sha256(destino),
        "etag": cabecalhos.get("etag"),
        "last_modified": cabecalhos.get("last-modified"),
        "content_type": cabecalhos.get("content-type"),
    }


def manifesto(path: Path = MANIFESTO_PADRAO) -> dict[str, Any]:
    dados = carregar_json(path)
    if dados.get("schema_version") != 1:
        raise ValueError("versão desconhecida do manifesto de fontes")
    politica = dados.get("politica_promocao")
    if not isinstance(politica, dict):
        raise ValueError("política de promoção ausente no manifesto")
    percentual = politica.get("limite_mudanca_percentual")
    minimo = politica.get("limite_mudanca_minimo")
    if (
        not isinstance(percentual, int)
        or isinstance(percentual, bool)
        or not 1 <= percentual <= 100
        or not isinstance(minimo, int)
        or isinstance(minimo, bool)
        or minimo < 1
    ):
        raise ValueError("limites inválidos na política de promoção")
    return dados


def ids_selecionados(dados: dict[str, Any], selecao: str) -> list[str]:
    conjuntos = dados["conjuntos"]
    if selecao == "todos":
        return [chave for chave, valor in conjuntos.items() if valor.get("adaptador")]
    ids = [item.strip() for item in selecao.split(",") if item.strip()]
    invalidos = sorted(set(ids) - set(conjuntos))
    if invalidos:
        raise ValueError("conjuntos desconhecidos: " + ", ".join(invalidos))
    derivados = [item for item in ids if not conjuntos[item].get("adaptador")]
    if derivados:
        raise ValueError(
            "conjuntos sem adaptador neste pipeline: " + ", ".join(derivados)
        )
    return ids


def caminho_execucao(area: Path, execucao: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9._-]+", execucao):
        raise ValueError("o identificador da execução aceita letras, números, ponto, _ e -")
    return area.resolve() / execucao


def carregar_recibo(execucao_dir: Path, versao: str) -> dict[str, Any]:
    path = execucao_dir / "execucao.json"
    if path.exists():
        return carregar_json(path)
    return {
        "pipeline_version": versao,
        "iniciada_em": agora_utc(),
        "conjuntos": {},
    }


def extrair_catalogo_stf(conteudo: str, vinculante: bool) -> list[dict[str, Any]]:
    base = "26" if vinculante else "30"
    padrao = re.compile(
        rf'<div class="sumula-item">\s*<a[^>]+href="([^"]*base={base}(?:&|&amp;)sumula=(\d+)[^"]*)"[^>]*>(.*?)</a>',
        re.IGNORECASE | re.DOTALL,
    )
    itens: list[dict[str, Any]] = []
    for href, identificador, corpo in padrao.findall(conteudo):
        rotulo = texto_normalizado(re.sub(r"<[^>]+>", " ", corpo))
        numero_match = re.search(r"(\d+)", rotulo)
        if not numero_match:
            continue
        itens.append(
            {
                "numero": int(numero_match.group(1)),
                "identificador": identificador,
                "href": unescape(href),
                "status": status_do_rotulo_stf(rotulo, vinculante),
            }
        )
    return sorted(itens, key=lambda item: item["numero"])


def status_do_rotulo_stf(rotulo: str, vinculante: bool) -> str:
    for marcador, estado in (
        ("cancelada", "cancelada"),
        ("revogada", "cancelada"),
        ("superada", "superada"),
        ("alterada", "alterada"),
        ("suspensa", "suspensa"),
    ):
        if marcador in rotulo.lower():
            return estado
    return "aprovada" if vinculante else "ativa"


def extrair_catalogo_stf_em_texto(conteudo: str, vinculante: bool) -> list[dict[str, Any]]:
    """O mesmo índice, copiado como texto da página aberta: "Súmula 2 (cancelada)", uma ou várias por linha."""
    tipo = r"Súmula\s+Vinculante" if vinculante else r"Súmula"
    achados = re.findall(rf"{tipo}\s+(\d+)\b((?:(?!Súmula)[\s\S]){{0,40}})", conteudo, re.IGNORECASE)
    por_numero = {int(n): {"numero": int(n), "status": status_do_rotulo_stf(resto, vinculante)} for n, resto in achados}
    return [por_numero[n] for n in sorted(por_numero)]


def coletar_conjunto(
    conjunto_id: str,
    config: dict[str, Any],
    execucao_dir: Path,
    recibo: dict[str, Any],
) -> None:
    bruto = execucao_dir / "bruto" / conjunto_id
    downloads: list[dict[str, Any]] = []
    for fonte in config.get("fontes", []):
        destino = bruto / fonte["arquivo_bruto"]
        downloads.append(baixar(fonte["url"], destino))

    adaptador = config["adaptador"]
    if adaptador == "sumulas_stf_html_v1":
        fonte = config["fontes"][0]
        catalogo = decodificar_html(bruto / fonte["arquivo_bruto"])
        itens = extrair_catalogo_stf(catalogo, bool(config.get("vinculante")))
        if not itens:
            raise RuntimeError(f"{conjunto_id}: catálogo do STF não contém súmulas")
        for item in itens:
            url = urljoin(fonte["url"], item["href"])
            downloads.append(baixar(url, bruto / "detalhes" / f"{item['numero']}.html"))

    if adaptador == "jt_stj_html_v1":
        fonte = config["fontes"][0]
        indice = decodificar_html(bruto / fonte["arquivo_bruto"])
        for numero in range(1, ultima_edicao_do_indice(indice) + 1):
            downloads.append(baixar(url_da_edicao(numero), bruto / "edicoes" / f"{numero}.html"))

    if adaptador == "espelhos_stj_ckan_v1":
        # Cada fonte é o package_show CKAN de um órgão; dele saem os JSONs
        # mensais (AAAAMMDD.json) a baixar. Os ZIP históricos (pré-2022) ficam
        # de fora por decisão de escopo, registrada no BACKLOG.
        for fonte in config["fontes"]:
            orgao = fonte["id"]
            pacote = carregar_json(bruto / fonte["arquivo_bruto"])
            recursos = (pacote.get("result") or {}).get("resources") or []
            mensais = [
                recurso
                for recurso in recursos
                if (recurso.get("format") or "").upper() == "JSON"
                and re.fullmatch(r"\d{8}\.json", str(recurso.get("name") or ""))
            ]
            if not mensais:
                raise RuntimeError(
                    f"{conjunto_id}: órgão {orgao} sem JSONs mensais reconhecíveis"
                )
            for recurso in mensais:
                downloads.append(
                    baixar(recurso["url"], bruto / orgao / recurso["name"])
                )

    recibo["conjuntos"][conjunto_id] = {
        "coleta_concluida_em": agora_utc(),
        "downloads": downloads,
    }
    salvar_json(execucao_dir / "execucao.json", recibo)


VALIDADE_DO_DEPOSITO_HORAS = 48
# Adaptadores cuja coleta abre uma página por registro, além do arquivo da fonte.
# As teses do STJ abrem uma página por edição, e o depósito traz todas (`paginas_de_edicao`).
ADAPTADORES_COM_PAGINAS = {"sumulas_stf_html_v1", "espelhos_stj_ckan_v1"}
# Começo de arquivo que cada extensão tem de ter: página de erro salva com o nome
# certo não passa por planilha nem por exportação.
ASSINATURAS_DE_DEPOSITO = {
    ".xlsx": (b"PK\x03\x04",),
    ".xls": (b"<", b"\xef\xbb\xbf<", b"\xd0\xcf\x11\xe0"),
    ".html": (b"<", b"\xef\xbb\xbf<"),
}


def ultima_edicao_do_indice(indice: str) -> int:
    numeros = [int(valor) for valor in re.findall(r"(?:numeroSumula|value)[^>]*>?(\d+)", indice)]
    numeros.extend(int(valor) for valor in re.findall(r"doc\.jsp\?livre=['%27]*(\d+)", indice))
    if not numeros:
        raise RuntimeError("não foi possível determinar a edição mais recente do STJ")
    return max(numeros)


def url_da_edicao(numero: int) -> str:
    return f"https://processo.stj.jus.br/SCON/jt/doc.jsp?livre=%27{numero}%27.tit."


def paginas_de_edicao(conjunto_id: str, indice: Path) -> list[dict[str, Any]]:
    """As páginas que o depósito das teses tem de trazer: uma por edição que o índice anuncia."""
    if not indice.is_file():
        raise RuntimeError(f"{conjunto_id}: {indice.name} não está no depósito")
    ultima = ultima_edicao_do_indice(decodificar_html(indice))
    return [
        {
            "id": f"edicao-{numero}",
            "url": url_da_edicao(numero),
            "arquivo_bruto": f"edicao-{numero}.html",
            "destino": f"edicoes/{numero}.html",
        }
        for numero in range(1, ultima + 1)
    ]


def conferir_deposito(
    conjunto_id: str,
    config: dict[str, Any],
    deposito: Path,
    agora: datetime | None = None,
) -> tuple[datetime, str, list[tuple[dict[str, Any], Path, int, str]]]:
    """Confere o que outra máquina baixou da fonte oficial antes de qualquer uso.

    Devolve a hora do download, como ele foi feito e, por fonte, o arquivo com o
    tamanho e o SHA-256 conferidos. Recusa: manifesto de outro conjunto, data
    ilegível, sem fuso, no futuro ou vencida; arquivo a mais ou a menos; endereço
    que não é o da fonte; tamanho ou SHA-256 diferentes do declarado; e arquivo que
    não começa como a sua extensão (página de erro salva com o nome certo).

    O SHA-256 prova que o arquivo não mudou no caminho, não que veio do tribunal:
    essa confiança é de quem baixou, e fica declarada em `como`.
    """
    origem = deposito / conjunto_id
    caminho_manifesto = origem / "manifesto.json"
    if not caminho_manifesto.exists():
        raise RuntimeError(f"{conjunto_id}: não há manifesto em {origem}")
    declarado = carregar_json(caminho_manifesto)
    if not isinstance(declarado, dict):
        raise RuntimeError(f"{conjunto_id}: o manifesto não é um objeto")
    if declarado.get("conjunto") != conjunto_id:
        raise RuntimeError(f"{conjunto_id}: o manifesto é de {declarado.get('conjunto')!r}")
    try:
        baixado_em = datetime.fromisoformat(str(declarado["baixado_em"]).replace("Z", "+00:00"))
    except (KeyError, ValueError) as erro:
        raise RuntimeError(f"{conjunto_id}: manifesto sem data de download legível") from erro
    if baixado_em.tzinfo is None:
        raise RuntimeError(f"{conjunto_id}: a data de download precisa dizer o fuso")
    agora = agora or datetime.now(timezone.utc)
    idade = agora - baixado_em
    if idade.total_seconds() < -3600:
        raise RuntimeError(f"{conjunto_id}: data de download no futuro ({declarado['baixado_em']})")
    if idade.total_seconds() > VALIDADE_DO_DEPOSITO_HORAS * 3600:
        raise RuntimeError(
            f"{conjunto_id}: depósito vencido, baixado em {declarado['baixado_em']} "
            f"(limite de {VALIDADE_DO_DEPOSITO_HORAS} horas)"
        )

    fontes = config.get("fontes", [])
    arquivos = declarado.get("arquivos")
    if not isinstance(arquivos, list) or not all(isinstance(item, dict) for item in arquivos):
        raise RuntimeError(f"{conjunto_id}: o manifesto não traz a lista de arquivos")
    declarados = {str(item.get("nome")): item for item in arquivos}
    if config.get("adaptador") == "jt_stj_html_v1":
        fontes = [*fontes, *paginas_de_edicao(conjunto_id, origem / fontes[0]["arquivo_bruto"])]
    if config.get("adaptador") == "sumulas_stf_html_v1" and set(declarados) == {"catalogo.txt"}:
        # O navegador de quem deposita pode não salvar a página: o texto dela basta para o sinal.
        fontes = [{**fontes[0], "arquivo_bruto": "catalogo.txt"}]
    esperados = {fonte["arquivo_bruto"] for fonte in fontes}
    if set(declarados) != esperados:
        raise RuntimeError(
            f"{conjunto_id}: o depósito traz {sorted(declarados)} e a fonte pede {sorted(esperados)}"
        )
    conferidos: list[tuple[dict[str, Any], Path, int, str]] = []
    for fonte in fontes:
        nome = fonte["arquivo_bruto"]
        item = declarados[nome]
        validar_url_oficial(fonte["url"])
        # A página de edição tem endereço próprio, que sai do número dela; o manifesto declara o do índice.
        declarada = fonte["url"] if "destino" in fonte else declarado.get("url_oficial")
        if item.get("url_oficial", declarada) != fonte["url"]:
            raise RuntimeError(f"{conjunto_id}: {nome} não declara o endereço oficial da fonte")
        arquivo = origem / nome
        if not arquivo.is_file():
            raise RuntimeError(f"{conjunto_id}: {nome} não está no depósito")
        tamanho = arquivo.stat().st_size
        resumo = sha256(arquivo)
        if tamanho == 0 or tamanho != item.get("bytes") or resumo != item.get("sha256"):
            raise RuntimeError(f"{conjunto_id}: {nome} difere do que o manifesto declara")
        assinaturas = ASSINATURAS_DE_DEPOSITO.get(arquivo.suffix.lower())
        with arquivo.open("rb") as aberto:
            inicio = aberto.read(64).lstrip()
        if assinaturas and not inicio.startswith(assinaturas):
            raise RuntimeError(f"{conjunto_id}: {nome} não começa como um arquivo {arquivo.suffix}")
        conferidos.append((fonte, arquivo, tamanho, resumo))
    return baixado_em.astimezone(timezone.utc), str(declarado.get("como") or "não declarado"), conferidos


def importar_deposito(
    conjunto_id: str,
    config: dict[str, Any],
    deposito: Path,
    execucao_dir: Path,
    recibo: dict[str, Any],
    agora: datetime | None = None,
) -> None:
    """Põe em `bruto/` o arquivo que outra máquina baixou da fonte oficial.

    O STF recusa o coletor e oferece os mesmos arquivos para download no navegador
    (`BASE-057`). O depósito passa por `conferir_deposito` antes de virar bruto, e
    o que entra segue por transformar, validar, comparar e promover como qualquer
    coleta. Depósito vencido é recusado, para que arquivo antigo não conte como
    conferência de hoje.
    """
    if config.get("adaptador") in ADAPTADORES_COM_PAGINAS:
        raise RuntimeError(
            f"{conjunto_id}: a coleta deste conjunto abre uma página por registro e "
            "não entra por depósito"
        )
    agora = agora or datetime.now(timezone.utc)
    baixado_em, como, conferidos = conferir_deposito(conjunto_id, config, deposito, agora)
    quando = baixado_em.isoformat(timespec="seconds")
    bruto = execucao_dir / "bruto" / conjunto_id
    downloads: list[dict[str, Any]] = []
    for fonte, arquivo, tamanho, resumo in conferidos:
        destino = bruto / fonte.get("destino", fonte["arquivo_bruto"])
        destino.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(arquivo, destino)
        downloads.append(
            {
                "url": fonte["url"],
                "url_efetiva": fonte["url"],
                "arquivo": str(destino),
                "coletado_em": quando,
                "bytes": tamanho,
                "sha256": resumo,
                "etag": None,
                "last_modified": None,
                "content_type": None,
                "deposito": {"como": como, "importado_em": agora.isoformat(timespec="seconds")},
            }
        )
    recibo["conjuntos"][conjunto_id] = {"coleta_concluida_em": quando, "downloads": downloads}
    salvar_json(execucao_dir / "execucao.json", recibo)


def sinal_do_deposito(
    conjunto_id: str,
    config: dict[str, Any],
    deposito: Path,
    publicados: Path,
    agora: datetime | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """O sinal das súmulas do STF, lido do catálogo que outra máquina baixou.

    As súmulas pedem uma página por verbete, e raspar centenas delas pelo navegador
    não é opção (ver ATUALIZACAO.md). O catálogo é uma página só: comparado com a
    base, diz se entrou verbete ou mudou a situação de algum. É conferência fraca —
    não vê alteração de enunciado — e é registrada como sinal, nunca como recoleta.
    """
    if config.get("adaptador") != "sumulas_stf_html_v1":
        raise RuntimeError(f"{conjunto_id}: não há sinal por depósito para este conjunto")
    baixado_em, _, conferidos = conferir_deposito(conjunto_id, config, deposito, agora)
    return baixado_em.isoformat(timespec="seconds"), sinal_do_catalogo_stf(config, publicados, conferidos[0][1])


def fonte_por_destino(config: dict[str, Any], destino: str) -> dict[str, Any]:
    for fonte in config.get("fontes", []):
        if fonte.get("destino") == destino:
            return fonte
    raise KeyError(destino)


ARTIGO = re.compile(
    # Páginas antigas do Planalto trazem defeitos tipográficos no rótulo:
    # "Art 4º" sem ponto (Lei 6.001) e "Art . 16." com espaço antes do ponto
    # (Lei 6.880), ou "Art. . 198" com dois pontos (CLT). O ponto é opcional e
    # pode vir espaçado; "Artigo"/"Arts."
    # continuam fora porque a letra seguinte interrompe o casamento. O
    # ordinal pode vir antes do sufixo ("Art. 1º-A", Lei 10.671) ou não
    # existir ("Art. 121-B", Código Penal).
    # O Código Eleitoral traz ainda "At. 248" e "Ar. 337"; aí o ponto é exigido.
    # O sufixo pode vir sem hífen, em maiúscula ("Art. 22A.", Lei 8.212;
    # "Art. 6ºA.", Lei 8.080), e ser duplo ("Art. 359-M-A", Código Penal).
    r"^(?:Art(?:\s*\.){0,2}|A[rt]\s*\.)\s*(\d+(?:\.\d{3})*)[ºo°]?"
    r"(?:(?:-|(?=(?-i:[A-Z])))([A-Z](?:-[A-Z])?))?[ºo°]?(?:\s|\.|$)",
    re.IGNORECASE,
)

# Em lei compilada, o Planalto assinala a redação vigente de um artigo repetido
# com "(Redação dada pela Lei nº ...)". É esse rótulo — e não a mera posição —
# que distingue uma nova redação de um rótulo repetido por defeito tipográfico
# (ex.: "Art. 5 7. (VETADO)" na LGPD, que é o art. 57 e seria lido como o 5º).
REDACAO_VIGENTE = re.compile(r"\(\s*Reda[çc][ãa]o\s+dada", re.IGNORECASE)


def numero_artigo(match: re.Match[str]) -> str:
    numero = match.group(1).replace(".", "")
    return numero + ("-" + match.group(2).upper() if match.group(2) else "")


def chave_artigo(valor: str) -> tuple[int, str]:
    base, _, sufixo = valor.partition("-")
    return int(base), sufixo


def fragmento_texto(texto: str) -> str:
    trecho = re.sub(r"^\d+\)\s*", "", texto_normalizado(texto))
    palavras = trecho.split()
    # `quote` deixa o hífen passar, mas em `#:~:text=` ele é sinal reservado: cru, o navegador
    # ignora o trecho e abre a página no topo.
    return quote(" ".join(palavras[:22]), safe="").replace("-", "%2D")


def rotulo_inicial_em_link(no: Elemento) -> bool:
    """Verifica se o primeiro texto do parágrafo está dentro de um ``<a href>``.

    Quando uma lei insere dispositivos em outro diploma, a página compilada do
    Planalto apresenta o texto inserido com o rótulo "Art. N" apontando para a
    página do diploma alterado (ex.: "Art. 337-E" na Lei 14.133 liga a
    Del2848.htm, o Código Penal). O dispositivo pertence ao diploma alterado e
    não deve virar artigo da lei que o insere. Artigos próprios usam âncora
    ``<a name=...>``, sem ``href``.
    """

    def primeiro_dono_de_texto(item: Elemento) -> Elemento | None:
        if item.tag in {"script", "style", "noscript"}:
            return None
        for filho in item.filhos:
            if isinstance(filho, str):
                if texto_normalizado(filho):
                    return item
            else:
                dono = primeiro_dono_de_texto(filho)
                if dono is not None:
                    return dono
        return None

    dono = primeiro_dono_de_texto(no)
    atual: Elemento | None = dono
    while atual is not None and atual is not no.pai:
        if atual.tag == "a" and atual.atributos.get("href"):
            return True
        atual = atual.pai
    return False


ESTRUTURA_RE = re.compile(r"^((?:SUB)?T[ÍI]TULO|CAP[ÍI]TULO|SEC?ÇÃO|PARTE|LIVRO)\b", re.I)
# Parte e livro nem sempre usam algarismo romano: "PARTE GERAL", "PARTE
# SEGUNDA", "LIVRO COMPLEMENTAR", "LIVRO PRIMEIRO" (BASE-059).
ORDINAL_DIVISAO = (
    r"GERAL|ESPECIAL|COMPLEMENTAR|PRIMEIR[OA]|SEGUND[OA]|TERCEIR[OA]|QUART[OA]|QUINT[OA]"
)


def limpar_nome_divisao(texto: str) -> str:
    """Remove remissões entre parênteses coladas ao nome e normaliza espaços.

    O Planalto costuma anexar a remissão ao nome ("DA LAJE (Incluído pela Lei
    ...)") ou deixá-la sozinha na linha do marcador cujo nome foi revogado
    ("(Revogado pela Lei ...)"). Nenhuma das duas é nome — ambas viram texto
    limpo ("DA LAJE") ou vazio, respectivamente. Também some com os rótulos de
    anotação que costumam seguir a remissão ("(Incluída ...) Vigência" ->
    "") e com a remissão sem parêntese de fechamento, que a página às vezes
    deixa aberta ("(Redação dada pelo Decreto-lei nº 1.535, de 13.4.1977"). O
    "Vigência" só é removido quando segue a remissão, para preservar nomes reais
    que contêm a palavra ("Da Vigência da Patente", "Vigência da Legislação
    Tributária").
    """
    remissao = r"Reda[çc][ãa]o|Inclu[ií]d|Vide|Revogad|Vig[êe]ncia|Produ[çc][ãa]o|Regulamento|Renumerad"
    anotacao = r"Vig[êe]ncia|Vide|Produ[çc][ãa]o de efeitos?|Regulamento"
    texto = re.sub(
        rf"\s*\([^)]*\)(?:\s+(?:{anotacao}))*", " ", texto, flags=re.I
    )
    texto = re.sub(rf"\s*\((?:{remissao})[^)]*$", "", texto, flags=re.I)
    return texto_normalizado(texto)


def nome_da_divisao(rotulo: str, paragrafos: list[Elemento], indice: int) -> str:
    """Nome real da divisão estrutural (BASE-018).

    Quando a página escreve o nome na própria linha do marcador
    ("CAPÍTULO II - DA COBRANÇA"), devolve o que sobra depois do rótulo, sem a
    remissão entre parênteses que às vezes o acompanha. Quando separa rótulo e
    nome em parágrafos distintos ("TÍTULO I" seguido de "Dos Princípios
    Fundamentais"), procura o nome nos parágrafos seguintes, pulando linhas
    vazias e remissões "(Vide ...)". Sem nome identificável, devolve a própria
    linha do marcador, como antes.
    """
    resto = re.sub(
        # O sufixo dos marcadores incluídos por lei posterior ("SEÇÃO II-A",
        # "TÍTULO I-A") entra junto do rótulo, para não sobrar como nome.
        r"^(?:(?:SUB)?T[ÍI]TULO|CAP[ÍI]TULO|SEC?ÇÃO|LIVRO|PARTE)\s+"
        rf"(?:{ORDINAL_DIVISAO}|ÚNIC[OA]|[IVXLCDM]+)"
        r"(?:-[A-Z](?=\s|$|\(|\.))?[\s\-–—.:]*",
        "",
        rotulo,
        count=1,
        flags=re.I,
    ).strip()
    # A remissão pode vir colada ao nome ("DA LAJE (Incluído ...)") ou ser tudo
    # o que sobra ("(Revogado ...)"). Depois de limpá-la, sobra vazia ou curta
    # demais leva à busca no parágrafo seguinte, onde fica o nome real.
    resto = limpar_nome_divisao(resto)
    if resto and len(resto) > 1:
        return resto
    for posicao in range(indice + 1, min(indice + 4, len(paragrafos))):
        texto = limpar_nome_divisao(texto_elemento(paragrafos[posicao]))
        if not texto:
            continue
        if ARTIGO.match(texto) or ESTRUTURA_RE.match(texto) or len(texto) > 120:
            break
        # Nome partido em dois parágrafos: a segunda linha começa em minúscula
        # ("Do Tribunal Superior do Trabalho, dos Tribunais Regionais" / "do
        # Trabalho e dos Juízes do Trabalho", na Constituição). Rubrica de
        # artigo e novo marcador começam em maiúscula e ficam de fora.
        if posicao + 1 < len(paragrafos):
            continuacao = limpar_nome_divisao(texto_elemento(paragrafos[posicao + 1]))
            if (
                continuacao
                and continuacao[0].islower()
                and len(continuacao) <= 120
                # "eção I": marcador de seção com a inicial perdida na fonte.
                and not re.match(r"^\S+\s+[IVXLCDM]+$", continuacao)
                and not ARTIGO.match(continuacao)
            ):
                texto = f"{texto} {continuacao}"
        return texto
    # Sem nome identificável (ex.: divisão revogada, cujo nome a lei posterior
    # substituiu pela remissão): devolve o rótulo limpo, sem a remissão.
    return limpar_nome_divisao(rotulo) or rotulo


CAMPOS_DA_HIERARQUIA = (
    ("part", "parte"),
    ("book", "livro"),
    ("title", "titulo"),
    ("subtitle", "subtitulo"),
    ("chapter", "capitulo"),
    ("section", "secao"),
)


def hierarquia_do_retido(
    antiga: dict[str, Any] | None,
    anterior: dict[str, Any] | None,
    seguinte: dict[str, Any] | None,
) -> dict[str, Any]:
    """Hierarquia de um artigo retido, no contrato atual.

    Artigo retido é o que a página não devolve mais como dispositivo (em geral
    revogado em bloco, "Arts. 187 a 191"), preservado da base anterior. Ele
    ficava com a hierarquia na forma antiga, em outro esquema e com os nomes
    grafados de outro jeito — no site, quebrava o capítulo em dois.

    O lugar dele na lei vem dos vizinhos lidos da fonte: entre dois artigos da
    mesma divisão, está nessa divisão. Na fronteira entre duas, fica com a do
    vizinho cujos números de título, capítulo e seção conferem com os que ele
    já trazia. Sem vizinho que confira, mantém os próprios valores, só
    convertidos para as chaves atuais — não se atribui divisão por palpite.
    """
    antiga = antiga or {}

    def valor(campo: str, legado: str, sufixo: str = "") -> Any:
        atual = antiga.get(campo + sufixo)
        return atual if atual is not None else antiga.get(legado + sufixo)

    propria = {}
    for campo, legado in CAMPOS_DA_HIERARQUIA:
        propria[campo] = valor(campo, legado)
        propria[f"{campo}_name"] = valor(campo, legado, "_name")

    def confere(vizinho: dict[str, Any] | None) -> bool:
        if vizinho is None:
            return False
        dele = vizinho["hierarchy"]
        return all(
            str(propria[campo] or "").upper() == str(dele.get(campo) or "").upper()
            for campo in ("title", "chapter", "section")
        )

    hierarquia_anterior = anterior["hierarchy"] if anterior else None
    hierarquia_seguinte = seguinte["hierarchy"] if seguinte else None
    if hierarquia_anterior is not None and hierarquia_anterior == hierarquia_seguinte:
        return dict(hierarquia_anterior)
    if confere(anterior):
        return dict(hierarquia_anterior)
    if confere(seguinte):
        return dict(hierarquia_seguinte)
    return propria


def transformar_legislacao(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    saidas: list[Path] = []
    for fonte in config["fontes"]:
        destino = fonte["destino"]
        atual = carregar_json(publicados / destino)
        arvore = analisar_html(decodificar_html(bruto / fonte["arquivo_bruto"]))
        # Parte das páginas escreve o marcador de divisão em cabeçalho
        # (<h1>TÍTULO I</h1>) em vez de parágrafo: a Lei de Registros Públicos
        # ficava sem nenhum título no registro (BASE-059). Cabeçalho dentro de
        # parágrafo já tem o texto contado no parágrafo e fica de fora.
        cabecalhos = {"h1", "h2", "h3", "h4", "h5", "h6"}

        def dentro_de_paragrafo(no: Elemento) -> bool:
            pai = no.pai
            while pai is not None:
                if pai.tag == "p" or pai.tag in cabecalhos:
                    return True
                pai = pai.pai
            return False

        # Só entra o cabeçalho que é marcador de divisão, e o seguinte quando o
        # marcador veio sem nome na mesma linha. Os demais cabeçalhos da página
        # ("VETO", "ANEXO", rótulos de tabela) continuam fora: não são texto de
        # dispositivo.
        paragrafos = []
        espera_nome = False
        for no in percorrer(arvore):
            if any(isinstance(filho, Elemento) and filho.tag == "p" for filho in no.filhos):
                continue
            if no.tag == "p":
                paragrafos.append(no)
                espera_nome = False
            elif no.tag in cabecalhos and not dentro_de_paragrafo(no):
                texto_cabecalho = texto_normalizado(texto_elemento(no))
                marcador = ESTRUTURA_RE.match(texto_cabecalho)
                if marcador:
                    paragrafos.append(no)
                    espera_nome = len(texto_cabecalho.split()) <= 2
                elif espera_nome and texto_cabecalho:
                    paragrafos.append(no)
                    espera_nome = texto_cabecalho.startswith("(")
        codigo = fonte["codigo"]
        marcadores_adct = [
            indice
            for indice, no in enumerate(paragrafos)
            if texto_normalizado(texto_elemento(no)).upper()
            == "ATO DAS DISPOSIÇÕES CONSTITUCIONAIS TRANSITÓRIAS"
        ]
        if codigo in {"CF", "ADCT"} and marcadores_adct:
            marcador_adct = marcadores_adct[-1]
            paragrafos = (
                paragrafos[:marcador_adct]
                if codigo == "CF"
                else paragrafos[marcador_adct + 1 :]
            )
        # Descarte explícito e revisado por número: usado quando a página
        # exibe dispositivo de outra norma sem nenhum marcador estrutural
        # (ex.: o art. 59-A da Lei 9.504 reproduzido na página da Lei 13.165
        # após a derrubada do veto). A decisão fica no manifesto de fontes.
        descartar = set(fonte.get("descartar_artigos", []))
        inicio_apos = fonte.get("inicio_apos")
        if inicio_apos:
            alvo = texto_normalizado(inicio_apos).upper()
            posicoes = [
                indice
                for indice, no in enumerate(paragrafos)
                if texto_normalizado(texto_elemento(no)).upper() == alvo
            ]
            if not posicoes:
                raise ValueError(
                    f"{codigo}: marcador de início não encontrado: {inicio_apos}"
                )
            paragrafos = paragrafos[posicoes[-1] + 1 :]
        # Espelho do inicio_apos: encerra a extração antes da primeira
        # ocorrência exata do parágrafo-marcador. Usado quando a página anexa,
        # depois do corpo da norma, um trecho com numeração própria de artigos
        # (ex.: o Título Único da administração da justiça comercial na página
        # do Código Comercial de 1850, com arts. 1º a 30 que colidem com o
        # corpo do Código).
        fim_antes = fonte.get("fim_antes")
        if fim_antes:
            alvo = texto_normalizado(fim_antes).upper()
            posicoes = [
                indice
                for indice, no in enumerate(paragrafos)
                if texto_normalizado(texto_elemento(no)).upper() == alvo
            ]
            if not posicoes:
                raise ValueError(
                    f"{codigo}: marcador de fim não encontrado: {fim_antes}"
                )
            paragrafos = paragrafos[: posicoes[0]]
        titulo = capitulo = secao = None
        titulo_nome = capitulo_nome = secao_nome = None
        parte = livro = subtitulo = None
        parte_nome = livro_nome = subtitulo_nome = None
        indice_livro_sem_nome = -2
        ocorrencias: dict[str, tuple[bool, dict[str, Any]]] = {}

        for indice, paragrafo in enumerate(paragrafos):
            texto = texto_elemento(paragrafo, preservar_linhas=True)
            simples = texto_normalizado(texto)
            # As formas sem acento (TITULO, CAPITULO) e a grafia antiga SECÇÃO
            # aparecem em páginas com a ortografia da época (ex.: o Decreto
            # 2.044/1908 usa "TITULO I", "CAPITULO XII" e "SECÇÃO I").
            # O sufixo de letra das divisões incluídas por lei posterior faz
            # parte do número: "CAPÍTULO VI-A" é o capítulo VI-A, não o VI. Sem
            # ele, dois capítulos diferentes saíam com o mesmo número (no CDC, a
            # proteção contratual e o superendividamento eram ambos "VI").
            sufixo = r"(?:-[A-Z](?=\s|$|\(|\.))?"
            match_titulo = re.match(
                rf"^T[ÍI]TULO\s+((?:[IVXLCDM]+|ÚNICO){sufixo})(?![\w])", simples, re.I
            )
            match_capitulo = re.match(
                rf"^CAP[ÍI]TULO\s+((?:[IVXLCDM]+|ÚNICO){sufixo})(?![\w])", simples, re.I
            )
            match_secao = re.match(
                rf"^SEC?ÇÃO\s+((?:[IVXLCDM]+|ÚNICA){sufixo})(?![\w])", simples, re.I
            )
            # Divisões acima e abaixo do título (BASE-059). Sem elas, códigos
            # que reiniciam a numeração a cada livro ou subtítulo deixavam
            # capítulos diferentes com o mesmo título e o mesmo número: no
            # Código Civil, "Da Sociedade em Comum" e "Da Sociedade Simples"
            # eram ambos o Capítulo I do Título II. Só linha curta é marcador:
            # frase de dispositivo que comece por "Parte" não reinicia nada.
            curto = len(simples) <= 120
            match_parte = curto and re.match(
                rf"^PARTE\s+((?:{ORDINAL_DIVISAO}|ÚNICA|[IVXLCDM]+))(?![\w])", simples, re.I
            )
            match_livro = curto and re.match(
                rf"^LIVRO\s+((?:{ORDINAL_DIVISAO}|ÚNICO|[IVXLCDM]+){sufixo})(?![\w])",
                simples,
                re.I,
            )
            match_subtitulo = curto and re.match(
                rf"^SUBT[ÍI]TULO\s+((?:[IVXLCDM]+|ÚNICO){sufixo})(?![\w])", simples, re.I
            )
            # Marcador seguido de linha pontilhada é citação da estrutura de
            # outra lei ("LIVRO III" + "......" numa cláusula de alteração).
            seguinte_simples = (
                texto_normalizado(texto_elemento(paragrafos[indice + 1]))
                if indice + 1 < len(paragrafos)
                else ""
            )
            if (match_parte or match_livro or match_subtitulo) and re.match(
                r"^\.{3,}", seguinte_simples
            ):
                continue
            if match_parte and indice_livro_sem_nome == indice - 1:
                # "LIVRO II" e, na linha seguinte, "PARTE ESPECIAL" (Estatuto da
                # Pessoa com Deficiência): a parte é o nome do livro, e o livro
                # continua valendo — sem isto ele era apagado pela parte.
                parte = match_parte.group(1)
                parte_nome = simples[: match_parte.end()].strip()
                livro_nome = parte_nome
                continue
            if match_parte:
                parte = match_parte.group(1)
                livro = livro_nome = titulo = titulo_nome = None
                subtitulo = subtitulo_nome = None
                capitulo = capitulo_nome = secao = secao_nome = None
                # O Código Penal escreve "PARTE GERAL" e "TÍTULO I ..." no mesmo
                # parágrafo: a parte fica sem nome próprio e o resto é o título.
                resto_parte = simples[match_parte.end() :].lstrip(" -–—.:")
                titulo_junto = re.match(
                    rf"^T[ÍI]TULO\s+((?:[IVXLCDM]+|ÚNICO){sufixo})(?![\w])", resto_parte, re.I
                )
                if titulo_junto:
                    parte_nome = simples[: match_parte.end()].strip()
                    titulo = titulo_junto.group(1)
                    titulo_nome = nome_da_divisao(resto_parte, paragrafos, indice)
                else:
                    parte_nome = nome_da_divisao(simples, paragrafos, indice)
                continue
            if match_livro:
                livro = match_livro.group(1)
                livro_nome = nome_da_divisao(simples, paragrafos, indice)
                if not simples[match_livro.end() :].strip(" -–—.:"):
                    indice_livro_sem_nome = indice
                titulo = titulo_nome = subtitulo = subtitulo_nome = None
                capitulo = capitulo_nome = secao = secao_nome = None
                continue
            if match_subtitulo:
                subtitulo = match_subtitulo.group(1)
                subtitulo_nome = nome_da_divisao(simples, paragrafos, indice)
                capitulo = capitulo_nome = secao = secao_nome = None
                continue
            if match_titulo:
                titulo = match_titulo.group(1)
                titulo_nome = nome_da_divisao(simples, paragrafos, indice)
                subtitulo = subtitulo_nome = None
                capitulo = capitulo_nome = secao = secao_nome = None
                continue
            if match_capitulo:
                capitulo = match_capitulo.group(1)
                capitulo_nome = nome_da_divisao(simples, paragrafos, indice)
                secao = secao_nome = None
                continue
            if match_secao:
                secao = match_secao.group(1)
                secao_nome = nome_da_divisao(simples, paragrafos, indice)
                continue

            artigo_match = ARTIGO.match(simples)
            if not artigo_match:
                continue
            resto = simples[artigo_match.end() :].strip()
            if re.match(r"^\.{3,}", resto):
                # Redação pontilhada ("Art. 155. ....."): citação parcial de
                # dispositivo de outra norma alterada; não é artigo desta lei.
                continue
            ativo = not paragrafo_riscado(paragrafo)
            if (
                ativo
                and rotulo_inicial_em_link(paragrafo)
                and not re.match(r"^\(?\s*VETADO", resto, re.IGNORECASE)
            ):
                # Dispositivo citado de outra norma (rótulo com href): não é
                # artigo desta lei. Parágrafos riscados ficam de fora da regra
                # para não perder artigos revogados retidos, e artigos vetados
                # da própria lei (rótulo ligado à mensagem de veto) são
                # preservados.
                continue
            numero = numero_artigo(artigo_match)
            if numero in descartar:
                continue
            blocos = [simples]
            for seguinte in paragrafos[indice + 1 :]:
                proximo = texto_normalizado(texto_elemento(seguinte, preservar_linhas=True))
                if ARTIGO.match(proximo):
                    break
                if re.match(r"^((?:SUB)?T[ÍI]TULO|CAP[ÍI]TULO|SEC?ÇÃO)\s+", proximo, re.I):
                    break
                if len(proximo) <= 120 and re.match(
                    rf"^(?:PARTE\s+(?:{ORDINAL_DIVISAO}|ÚNICA|[IVXLCDM]+)"
                    rf"|LIVRO\s+(?:{ORDINAL_DIVISAO}|ÚNICO|[IVXLCDM]+))(?![\w])",
                    proximo,
                    re.I,
                ):
                    break
                if ativo and paragrafo_riscado(seguinte):
                    # Redação anterior, riscada na fonte, de um dispositivo que
                    # tem a vigente logo abaixo: fica de fora, para o artigo
                    # trazer uma única redação por dispositivo (BASE-050). Um
                    # artigo inteiro riscado (revogado, sem substituto) segue
                    # retido com os seus parágrafos, como antes.
                    continue
                if proximo and not proximo.lower().startswith(("voltar", "presidência da república")):
                    blocos.append(proximo)
            texto_artigo = "\n\n".join(blocos)
            antigo = atual.get("artigos", {}).get(numero, {})
            url = antigo.get("url") or (
                fonte["url"] + "#:~:text=" + fragmento_texto(simples)
            )
            registro = {
                "numero": numero,
                "texto": texto_artigo,
                "url": url,
                "keywords": antigo.get("keywords", []),
                "hierarchy": {
                    "part": parte,
                    "part_name": parte_nome,
                    "book": livro,
                    "book_name": livro_nome,
                    "title": titulo,
                    "title_name": titulo_nome,
                    "subtitle": subtitulo,
                    "subtitle_name": subtitulo_nome,
                    "chapter": capitulo,
                    "chapter_name": capitulo_nome,
                    "section": secao,
                    "section_name": secao_nome,
                },
            }
            anterior = ocorrencias.get(numero)
            # Em lei compilada o Planalto mostra a redação anterior e, logo abaixo,
            # a vigente. Quando a anterior não vem riscada, as duas ocorrências são
            # "ativas" e ficar com a primeira devolvia o texto revogado, truncado no
            # `break` da ocorrência seguinte — o art. 24 do Estatuto da OAB perdia
            # assim os §§ 1º a 7º.
            #
            # A vigente só substitui a registrada sob duas condições, porque posição
            # sozinha engana: precisa trazer o rótulo "(Redação dada ...)" e não
            # encolher o artigo. Sem o rótulo, um defeito tipográfico venceria
            # ("Art. 5 7. (VETADO)" na LGPD apagaria o art. 5º); sem a comparação de
            # tamanho, um caput reeditado engoliria os incisos presos ao parágrafo
            # anterior (art. 37 do Estatuto da Terra) ou um "(VETADO)" posterior
            # apagaria o texto real (art. 68-C da Lei do Petróleo).
            substitui_riscada = ativo and anterior is not None and not anterior[0]
            nova_redacao = (
                ativo
                and anterior is not None
                and anterior[0]
                and bool(REDACAO_VIGENTE.search(simples))
                and len(registro["texto"]) >= len(anterior[1]["texto"])
            )
            if anterior is None or substitui_riscada or nova_redacao:
                ocorrencias[numero] = (ativo, registro)

        artigos_extraidos = {
            numero: registro
            for numero, (_, registro) in sorted(
                ocorrencias.items(), key=lambda item: chave_artigo(item[0])
            )
        }
        if not artigos_extraidos:
            raise ValueError(f"{codigo}: nenhum artigo reconhecido no HTML do Planalto")
        antigos = atual.get("artigos", {})
        retidos = sorted(set(antigos) - set(artigos_extraidos), key=chave_artigo)
        artigos = {
            numero: (
                artigos_extraidos[numero]
                if numero in artigos_extraidos
                else antigos[numero]
            )
            for numero in sorted(
                set(artigos_extraidos) | set(antigos), key=chave_artigo
            )
        }
        numeros = list(artigos)
        for indice, numero in enumerate(numeros):
            if numero in artigos_extraidos:
                continue
            anterior_lido = next(
                (artigos[n] for n in reversed(numeros[:indice]) if n in artigos_extraidos), None
            )
            seguinte_lido = next(
                (artigos[n] for n in numeros[indice + 1 :] if n in artigos_extraidos), None
            )
            artigos[numero] = {
                **artigos[numero],
                "hierarchy": hierarquia_do_retido(
                    artigos[numero].get("hierarchy"), anterior_lido, seguinte_lido
                ),
            }
        for indice, numero in enumerate(numeros):
            artigos[numero]["prev"] = numeros[indice - 1] if indice else None
            artigos[numero]["next"] = numeros[indice + 1] if indice + 1 < len(numeros) else None
        meta = dict(atual.get("_meta", {}))
        meta.update(
            {
                "codigo": codigo,
                "url_base": fonte["url"],
                "total_artigos": len(artigos),
                "version": "2.0",
                "gerado_em": agora_utc(),
                "transformacao": "planalto_html_v1",
                "registros_retidos_sem_correspondencia": retidos,
            }
        )
        objeto: dict[str, Any] = {"_meta": meta, "artigos": artigos}
        indices = atual.get("indexes")
        if indices:
            objeto["indexes"] = indices
        saida = candidatos / destino
        salvar_json(saida, objeto)
        saidas.append(saida)
    return saidas


def transformar_sumulas_stj(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    arvore = analisar_html(decodificar_html(bruto / "catalogo.html"))
    sumulas: dict[str, Any] = {}
    for bloco in buscar(arvore, classe="gridSumula"):
        numero_no = primeiro(bloco, classe="numeroSumula")
        enunciado_no = primeiro(bloco, classe="clsVerbete")
        bloco_verbete = primeiro(bloco, classe="blocoVerbete")
        if numero_no is None or bloco_verbete is None:
            continue
        numero = int(texto_elemento(numero_no))
        ramo_no = primeiro(bloco, classe="ramoSumula")
        ramo = texto_elemento(ramo_no) if ramo_no else ""
        area, separador, tema = ramo.partition(" - ")
        status_no = primeiro(bloco, classe="clsINDE")
        rotulo_status = texto_elemento(status_no).upper() if status_no else ""
        status = "ativa"
        for marcador, estado in (
            ("CANCEL", "cancelada"),
            ("REVOG", "cancelada"),
            ("SUPERAD", "superada"),
            ("SUSPEN", "suspensa"),
            ("ALTERAD", "alterada"),
        ):
            if marcador in rotulo_status:
                status = estado
                break
        if status == "ativa" and (
            (enunciado_no is not None and tem_ancestral_riscado(enunciado_no))
            or tem_ancestral_riscado(bloco_verbete)
        ):
            status = "inativa"
        texto_bloco = texto_elemento(bloco_verbete)
        if ramo and texto_bloco.startswith(ramo):
            texto_bloco = texto_bloco[len(ramo) :].strip()
        comentario_no = primeiro(bloco_verbete, classe="clsCOM")
        if comentario_no:
            texto_bloco = texto_bloco.replace(texto_elemento(comentario_no), "").strip()
        citacao = re.search(
            r"\s*\((?:SÚMULA\s+\d+,\s*)?"
            r"(CORTE ESPECIAL|[A-ZÁÉÍÓÚÇ ]+SEÇÃO|[A-ZÁÉÍÓÚÇ ]+TURMA),"
            r"([^)]*)\)",
            texto_bloco,
            re.IGNORECASE,
        )
        data_citacao = (
            re.search(r"\d{1,2}/\d{1,2}/\d{4}", citacao.group(2))
            if citacao
            else None
        )
        enunciado = (
            texto_elemento(enunciado_no)
            if enunciado_no is not None
            else texto_bloco[: citacao.start()].strip() if citacao else texto_bloco
        )
        orgao_no = primeiro(bloco, classe="clsOrgaoJulgador")
        datas = [texto_elemento(no) for no in buscar(bloco, classe="clsData")]
        sumulas[str(numero)] = {
            "numero": numero,
            "enunciado": enunciado,
            "status": status,
            "area": area or "Não classificado",
            "tema": tema if separador else "",
            "orgao": (
                texto_elemento(orgao_no)
                if orgao_no
                else citacao.group(1).upper() if citacao else ""
            ),
            "data": (
                datas[0]
                if datas
                else data_citacao.group(0) if data_citacao else ""
            ),
            "url": f"https://scon.stj.jus.br/SCON/sumstj/toc.jsp?livre=%27{numero}%27.num.&O=JT",
        }
    if not sumulas:
        raise ValueError("nenhuma súmula reconhecida no catálogo do STJ")
    status = Counter(item["status"] for item in sumulas.values())
    objeto = {
        "_meta": {
            "version": "2.0",
            "tipo": "sumulas",
            "tribunal": "STJ",
            "total": len(sumulas),
            "ativas": status["ativa"],
            "canceladas": status["cancelada"],
            "gerado_em": agora_utc(),
            "descricao": "Súmulas STJ extraídas do catálogo oficial",
            "transformacao": "sumulas_stj_html_v1",
        },
        "sumulas": sumulas,
    }
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


def enunciado_detalhe_stf(path: Path) -> tuple[str, str, str]:
    conteudo = decodificar_html(path)
    arvore = analisar_html(conteudo)
    titulos = list(buscar(arvore, classe="titulo"))
    titulo_principal = next(
        (no for no in titulos if texto_elemento(no).lower().startswith("súmula")), None
    )
    if titulo_principal is None or titulo_principal.pai is None:
        raise ValueError(f"{path}: título da súmula não encontrado")
    irmaos = titulo_principal.pai.filhos
    posicao = irmaos.index(titulo_principal)
    enunciado = ""
    for item in irmaos[posicao + 1 :]:
        if isinstance(item, Elemento) and "parCOM" in item.classes:
            enunciado = texto_elemento(item)
            break
    pagina = texto_elemento(arvore)
    data_match = re.search(
        r"Data de (?:aprovação|publicação) do enunciado:.*?"
        r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})",
        pagina,
        re.IGNORECASE,
    )
    data = (
        f"{int(data_match.group(1)):02d}/{int(data_match.group(2)):02d}/{data_match.group(3)}"
        if data_match
        else ""
    )
    url_match = re.search(
        r"Para informações adicionais,.*?href=[\"']"
        r"(https?://jurisprudencia\.stf\.jus\.br/pages/search/seq-sumula\d+/false)",
        conteudo,
        re.IGNORECASE | re.DOTALL,
    )
    url = unescape(url_match.group(1)) if url_match else ""
    return enunciado, data, url


# A página oficial de cada súmula do STF publica, em seções próprias, os
# precedentes que a originaram e os temas de repercussão geral ligados a ela.
# É o único lugar em que esse vínculo é afirmado pela fonte: cruzar súmula e
# julgado por semelhança de texto produziria uma relação que ninguém assinou.
#
# Citação padronizada ao fim de cada precedente:
#   [ADC 12, rel. min. Ayres Britto, P, j. 20-8-2008, DJE 237 de 18-12-2008.]
#   [ARE 914.045 RG, rel. min. Edson Fachin, P, j. 15-10-2015, DJE 232 de
#    19-11-2015, Tema 856.]
CITACAO_PRECEDENTE_STF = re.compile(
    # "Tese definida no", sufixos de classe (QO-RG, ED, AgR), relator para o
    # acórdão e órgão ausente são variações que aparecem no acervo real; a
    # citação sem data de julgamento não é precedente e fica de fora.
    r"^(?:Tese\s+definida\s+n[oa]\s+)?"
    r"(?P<processo>[A-Z][A-Za-zÀ-ú]{1,6}\s*[\d.]+"
    r"(?:[\s-]+(?:QO|RG|ED|AgR|MC|EI|AgR-RG|QO-RG|ED-RG))*)"
    r",\s*(?:voto\s+d[oa]\s+)?(?:rel|red)\.[^,]{0,30}?[Mm]in\.\s*(?P<relator>[^,]+?)"
    r"(?:,\s*(?:voto\s+d[oa]|red\.\s*p/\s*(?:o\s+)?ac\.)\s*[Mm]in\.[^,]+)?"
    r"(?:,\s*(?P<orgao>(?!j\.)[^,]{1,25}?))?"
    r",\s*j\.\s*(?P<julgamento>\d{1,2}-\d{1,2}-\d{4})"
    r"(?:,\s*(?P<publicacao>DJE?[^,\]]*))?"
    r"(?:,\s*(?:e\s*)?Tema\s*(?P<tema>\d+))?"
)

SECOES_PRECEDENTES_STF = re.compile(
    r"precedentes?\s+representativos?|teses?\s+de\s+repercuss[ãa]o\s+geral",
    re.IGNORECASE,
)


def secoes_detalhe_stf(arvore: Elemento) -> list[tuple[str, list[Elemento]]]:
    """Divide a página da súmula em (título da seção, blocos daquela seção)."""
    secoes: list[tuple[str, list[Elemento]]] = []
    for titulo in buscar(arvore, classe="titulo"):
        pai = titulo.pai
        if pai is None:
            continue
        irmaos = [filho for filho in pai.filhos if isinstance(filho, Elemento)]
        blocos: list[Elemento] = []
        for item in irmaos[irmaos.index(titulo) + 1 :]:
            if "titulo" in item.classes:
                break
            blocos.append(item)
        secoes.append((texto_elemento(titulo).strip(), blocos))
    return secoes


def links_por_rotulo(bloco: Elemento) -> dict[str, str]:
    mapa: dict[str, str] = {}
    for ancora in buscar(bloco, tag="a"):
        href = ancora.atributos.get("href", "")
        rotulo = texto_normalizado(texto_elemento(ancora))
        if href and rotulo and rotulo not in mapa:
            mapa[rotulo] = unescape(href)
    return mapa


def precedentes_detalhe_stf(path: Path) -> list[dict[str, Any]]:
    """Precedentes representativos declarados pelo STF na página da súmula."""
    arvore = analisar_html(decodificar_html(path))
    precedentes: list[dict[str, Any]] = []
    vistos: set[str] = set()
    for titulo, blocos in secoes_detalhe_stf(arvore):
        if not SECOES_PRECEDENTES_STF.search(titulo):
            continue
        for bloco in blocos:
            links = links_por_rotulo(bloco)
            for trecho in re.findall(
                r"\[([^\[\]]{20,400})\]", texto_elemento(bloco)
            ):
                casamento = CITACAO_PRECEDENTE_STF.search(trecho.strip())
                if not casamento:
                    continue
                processo = texto_normalizado(casamento.group("processo"))
                if processo in vistos:
                    continue
                vistos.add(processo)
                registro: dict[str, Any] = {
                    "processo": processo,
                    "relator": casamento.group("relator").strip(),
                    "orgao": (casamento.group("orgao") or "").strip(),
                    "julgamento": data_br_de_traco(casamento.group("julgamento")),
                    "publicacao": (casamento.group("publicacao") or "").strip(" ."),
                    "url": url_de_inteiro_teor(links.get(processo, "")),
                    "consulta": consulta_acordao_stf(processo),
                }
                if casamento.group("tema"):
                    registro["temaRG"] = int(casamento.group("tema"))
                precedentes.append(registro)
    return precedentes


def consulta_acordao_stf(processo: str) -> str:
    """Consulta do acórdão por classe e número na jurisprudência do STF.

    O link que o STF publica na página da súmula aponta para o paginador, que
    monta o documento no navegador e responde 202 a cliente automatizado. A
    consulta por classe e número — mesmo padrão já usado nos temas de
    repercussão geral — dá ao leitor uma segunda porta, conferível.
    """
    limpo = re.sub(r"\s+(?:QO|RG|ED|AgR|MC|EI|AgR-RG|QO-RG|ED-RG)\b", "", processo)
    partes = limpo.replace(".", "").split()
    if len(partes) < 2:
        return ""
    classe, numero = partes[0], partes[1]
    alvo = quote(f"{classe} {numero}")
    return (
        "https://jurisprudencia.stf.jus.br/pages/search?base=acordaos"
        "&sinonimo=true&plural=true&page=1&pageSize=10&sort=_score&sortBy=desc"
        f"&isAdvance=true&classeNumeroIncidente={alvo}"
    )


# O STF desativou o portal antigo servido em www.stf.jus.br/portal/: as páginas
# de inteiro teor e de listagem de jurisprudência que ele publicava respondem
# 404 hoje (conferido em 01/08/2026, BASE-046). A página da súmula continua
# citando esses endereços nos precedentes, e promovê-los a link de fonte entrega
# ao leitor uma porta que não abre — o defeito que o BASE-028 corrigiu no STJ.
# Sem inteiro teor, resta a consulta por classe e número, que abre.
ROTA_STF_DESATIVADA = re.compile(r"^https?://www\.stf\.jus\.br/portal/", re.IGNORECASE)


def url_de_inteiro_teor(url: str) -> str:
    """Link do inteiro teor do precedente, vazio quando a rota foi desativada."""
    endereco = url_https(url)
    return "" if ROTA_STF_DESATIVADA.match(endereco) else endereco


def data_br_de_traco(valor: str) -> str:
    dia, mes, ano = valor.split("-")
    return f"{int(dia):02d}/{int(mes):02d}/{ano}"


def url_https(url: str) -> str:
    return url.replace("http://", "https://", 1) if url.startswith("http://") else url


def transformar_sumulas_stf(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    vinculante = bool(config.get("vinculante"))
    catalogo = decodificar_html(bruto / "catalogo.html")
    itens = extrair_catalogo_stf(catalogo, vinculante)
    atual = carregar_json(publicados / config["destino"])
    sumulas: dict[str, Any] = {}
    for item in itens:
        numero = item["numero"]
        enunciado, data, url = enunciado_detalhe_stf(
            bruto / "detalhes" / f"{numero}.html"
        )
        anterior = atual.get("sumulas", {}).get(str(numero), {})
        registro = {
            "numero": numero,
            "enunciado": enunciado,
            "status": item["status"],
        }
        if vinculante:
            registro["ramo"] = anterior.get("ramo", "Não classificado")
        else:
            registro["area"] = anterior.get("area", "Não classificado")
        registro["data"] = anterior.get("data", "") or data
        registro["url"] = (url or anterior.get("url", "")).replace(
            "http://jurisprudencia.stf.jus.br/",
            "https://jurisprudencia.stf.jus.br/",
        )
        # Precedentes representativos e temas de repercussão geral ligados à
        # súmula, como o próprio STF os declara na página do enunciado.
        precedentes = precedentes_detalhe_stf(bruto / "detalhes" / f"{numero}.html")
        if precedentes:
            registro["precedentes"] = precedentes
        elif anterior.get("precedentes"):
            # Sem seção na página capturada, preserva o que já estava publicado
            # em vez de apagar em silêncio.
            registro["precedentes"] = anterior["precedentes"]
        sumulas[str(numero)] = registro
    if not sumulas:
        raise ValueError("nenhuma súmula reconhecida no catálogo do STF")
    contagem = Counter(item["status"] for item in sumulas.values())
    meta: dict[str, Any] = {
        "version": "2.0",
        "tipo": "Súmulas Vinculantes" if vinculante else "sumulas",
        "tribunal": "STF",
        "total": len(sumulas),
        "gerado_em": agora_utc(),
        "descricao": "Súmulas extraídas do catálogo oficial do STF",
        "transformacao": "sumulas_stf_html_v1",
    }
    for chave in ("ativa", "aprovada", "cancelada", "alterada", "superada", "suspensa"):
        if contagem[chave] or chave in {"ativa", "aprovada", "cancelada"}:
            meta[chave + "s"] = contagem[chave]
    saida = candidatos / config["destino"]
    salvar_json(saida, {"_meta": meta, "sumulas": sumulas})
    return [saida]


def data_iso(texto: str) -> str:
    match = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", texto)
    if not match:
        return ""
    return f"{match.group(3)}-{int(match.group(2)):02d}-{int(match.group(1)):02d}"


def transformar_jt(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    atual = carregar_json(publicados / config["destino"])
    anteriores = atual.get("teses", {})
    teses: dict[str, Any] = {}
    for path in sorted((bruto / "edicoes").glob("*.html"), key=lambda item: int(item.stem)):
        edicao = int(path.stem)
        arvore = analisar_html(decodificar_html(path))
        materia_no = primeiro(arvore, classe="clsMateriaJT")
        titulo_no = primeiro(arvore, classe="clsTituloJT")
        cabecalho = primeiro(arvore, classe="gridEdicaoJT")
        if titulo_no is None and cabecalho is not None:
            titulo_no = primeiro(cabecalho, classe="clsVerbete")
        if titulo_no is None:
            continue
        titulo_completo = texto_elemento(titulo_no)
        titulo = titulo_completo.split(":", 1)[-1].strip()
        ramos_anteriores = [
            item.get("ramo_direito")
            for item in anteriores.values()
            if item.get("edicao") == edicao and item.get("ramo_direito")
        ]
        ramo = (
            texto_elemento(materia_no).title()
            if materia_no
            else ramos_anteriores[0] if ramos_anteriores else "Não classificado"
        )
        pagina = texto_elemento(arvore)
        publicacao_match = re.search(
            r"Edição disponibilizada em:\s*(\d{1,2}/\d{1,2}/\d{4})",
            pagina,
            re.IGNORECASE,
        )
        publicacao = data_iso(publicacao_match.group(1)) if publicacao_match else ""
        if not publicacao and cabecalho is not None:
            datas_cabecalho = [texto_elemento(no) for no in buscar(cabecalho, classe="clsData")]
            if datas_cabecalho:
                publicacao = data_iso(datas_cabecalho[-1])
        for bloco in buscar(arvore, classe="clsTemasJT"):
            if "redacaoAtual" not in bloco.classes:
                continue
            tese_no = primeiro(bloco, classe="clsSubmitPesquisaTema")
            if tese_no is None:
                continue
            bruto_tese = texto_elemento(tese_no)
            numero_match = re.match(r"(\d+)\)\s*(.*)", bruto_tese, re.DOTALL)
            if not numero_match:
                continue
            numero = int(numero_match.group(1))
            enunciado = texto_normalizado(numero_match.group(2))
            identificador = f"JT_{edicao:03d}_T{numero:02d}"
            anterior = anteriores.get(identificador, {})
            julgados_no = primeiro(bloco, classe="clsJulgadosJT")
            qtd_julgados = (
                len(list(buscar(julgados_no, tag="a")))
                if julgados_no
                else int(anterior.get("qtd_julgados", 0))
            )
            teses[identificador] = {
                "id": identificador,
                "edicao": edicao,
                "edicao_titulo": titulo,
                "tese_numero": numero,
                "ramo_direito": ramo,
                "enunciado": enunciado,
                "rito_especial": bool(anterior.get("rito_especial", False)),
                "data_publicacao": publicacao or anterior.get("data_publicacao", ""),
                "url": (
                    "https://scon.stj.jus.br/SCON/GetPDFSelecaoJT?selecao_edicao="
                    f"{edicao}#:~:text={fragmento_texto(enunciado)}"
                ),
                "qtd_julgados": qtd_julgados,
            }
    if not teses:
        raise ValueError("nenhuma tese reconhecida nas páginas do STJ")
    edicoes_extraidas = {int(item["edicao"]) for item in teses.values()}
    edicoes_retidas: set[int] = set()
    for identificador, anterior in anteriores.items():
        try:
            edicao_anterior = int(anterior.get("edicao") or 0)
        except (TypeError, ValueError):
            continue
        if edicao_anterior and edicao_anterior not in edicoes_extraidas:
            # A página oficial não devolveu a edição nesta coleta; preserva os
            # registros publicados em vez de presumir que a edição desapareceu.
            teses.setdefault(identificador, anterior)
            edicoes_retidas.add(edicao_anterior)
    ramos = Counter(item["ramo_direito"] for item in teses.values())
    objeto = {
        "_meta": {
            "version": "2.0.0",
            "tipo": "jurisprudencia_em_teses",
            "tribunal": "STJ",
            "total_edicoes": len({int(item["edicao"]) for item in teses.values()}),
            "total_teses": len(teses),
            "ramos_direito": dict(sorted(ramos.items())),
            "gerado_em": agora_utc(),
            "descricao": "Jurisprudência em Teses extraída das páginas oficiais do STJ",
            "transformacao": "jt_stj_html_v1",
            "edicoes_retidas_sem_correspondencia": sorted(edicoes_retidas),
        },
        "teses": teses,
    }
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


def limpar_csv(valor: str | None) -> str:
    return texto_normalizado(valor or "")


def data_br(valor: str | None) -> str:
    texto = limpar_csv(valor)
    match = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", texto)
    return f"{match.group(3)}/{match.group(2)}/{match.group(1)}" if match else texto


def ler_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as arquivo:
        return list(csv.DictReader(arquivo))


NS_XLSX = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def coluna_para_indice(referencia: str) -> int:
    """Converte a parte de coluna de uma referência A1 ('C', 'AA') em índice 0-based."""
    letras = re.match(r"[A-Z]+", referencia.upper())
    indice = 0
    for letra in (letras.group(0) if letras else "A"):
        indice = indice * 26 + (ord(letra) - 64)
    return indice - 1


def serial_excel_para_data(valor: str) -> str:
    """Converte o serial de data do Excel (sistema 1900) em DD/MM/AAAA.

    O epoch efetivo é 1899-12-30 por causa do bug do ano bissexto de 1900 no
    Excel; datas do Informativo (todas posteriores a 1995) não são afetadas
    pelo intervalo defeituoso. Texto não numérico é devolvido normalizado.
    """
    try:
        numero = float(valor)
    except (TypeError, ValueError):
        return texto_normalizado(valor)
    data = datetime(1899, 12, 30) + timedelta(days=int(numero))
    return data.strftime("%d/%m/%Y")


def ler_xlsx(path: Path, planilha: str = "xl/worksheets/sheet1.xml") -> Iterator[dict[int, str]]:
    """Percorre as linhas da planilha por streaming, sem dependências externas.

    XLSX é um zip de XML. A planilha do Informativo STF não usa a tabela de
    strings compartilhadas: as células de texto trazem ``inlineStr`` e as
    numéricas trazem ``<v>``. Cada linha vira ``{índice de coluna: texto}``.
    """
    with zipfile.ZipFile(path) as arquivo_zip, arquivo_zip.open(planilha) as fluxo:
        linha: dict[int, str] = {}
        for _evento, elemento in iterparse(fluxo, events=("end",)):
            if elemento.tag == NS_XLSX + "row":
                yield linha
                linha = {}
                elemento.clear()
            elif elemento.tag == NS_XLSX + "c":
                indice = coluna_para_indice(elemento.get("r", "A1"))
                if elemento.get("t") == "inlineStr":
                    linha[indice] = "".join(
                        no.text or "" for no in elemento.iter(NS_XLSX + "t")
                    )
                else:
                    no = elemento.find(NS_XLSX + "v")
                    linha[indice] = (no.text or "") if no is not None else ""


def transformar_temas(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    linhas_csv = ler_csv(bruto / "temas.csv")
    temas_csv = [item for item in linhas_csv if item["tipoPrecedente"] == "Tema"]
    # A fonte publica linhas com tipoPrecedente VAZIO (BASE-054): temas com
    # acórdão recém-publicado e, desde out/2026, os precedentes de relevância da
    # questão de direito federal, que seguem a numeração dos temas. Descartá-las
    # tiraria da base precedente vigente na fonte. Entram quando trazem número de
    # tema que nenhuma linha tipada "Tema" ocupa; a lacuna fica declarada no
    # registro (tipoAusenteNaFonte) e em _meta.semTipoNaFonte. Linha de outro
    # tipo (Controvérsia, IAC, PUIL, SIRDR) segue fora.
    numeros_tipados = {limpar_csv(item["numeroPrecedente"]) for item in temas_csv}
    sem_tipo: dict[str, str] = {}
    for item in linhas_csv:
        numero_bruto = limpar_csv(item["numeroPrecedente"])
        if (
            limpar_csv(item["tipoPrecedente"])
            or not numero_bruto.isdigit()
            or numero_bruto in numeros_tipados
            or numero_bruto in sem_tipo
        ):
            continue
        sem_tipo[numero_bruto] = item["sequencialPrecedente"]
        temas_csv.append(item)
    sequenciais_sem_tipo = set(sem_tipo.values())
    processos_por_sequencial: dict[str, list[dict[str, str]]] = defaultdict(list)
    for processo in ler_csv(bruto / "processos.csv"):
        if processo["tipoPrecedente"] == "Tema" or (
            not limpar_csv(processo["tipoPrecedente"])
            and processo["sequencialPrecedente"] in sequenciais_sem_tipo
        ):
            processos_por_sequencial[processo["sequencialPrecedente"]].append(processo)
    atual = carregar_json(publicados / config["destino"])
    anteriores = atual.get("temas", {})
    orgaos = {
        "CE": "Corte Especial",
        "S1": "Primeira Seção",
        "S2": "Segunda Seção",
        "S3": "Terceira Seção",
    }
    temas: dict[str, Any] = {}
    tipo_conhecido: list[str] = []
    for linha in temas_csv:
        numero_texto = limpar_csv(linha["numeroPrecedente"])
        if not numero_texto.isdigit():
            continue
        numero = int(numero_texto)
        chave = str(numero)
        processos = processos_por_sequencial.get(linha["sequencialPrecedente"], [])
        processo = next((item for item in processos if item.get("leadingCase") == "S"), None)
        processo = processo or (processos[0] if processos else {})
        processo_nome = limpar_csv(processo.get("Processo"))
        uf = limpar_csv(processo.get("origemUF"))
        if processo_nome and uf and not processo_nome.endswith("/" + uf):
            processo_nome += "/" + uf
        assuntos = []
        for assunto in limpar_csv(linha.get("Assuntos")).split(","):
            nome = re.sub(r"^\s*\d+\s*-\s*", "", assunto).strip()
            if nome:
                assuntos.append(nome)
        anterior = anteriores.get(chave, {})
        numero_registro = limpar_csv(processo.get("numeroRegistro"))
        numero_processo = re.sub(r"\D", "", limpar_csv(processo.get("Processo")))
        # A busca do STJ guarda noutra aba (E) os temas de relevância, que são os que vêm sem tipo na
        # planilha; na aba dos repetitivos (T) eles abrem com "0 documentos encontrados".
        aba = "T" if limpar_csv(linha["tipoPrecedente"]) else "E"
        links: dict[str, str] = {
            "paginaTema": (
                "https://processo.stj.jus.br/repetitivos/temas_repetitivos/pesquisa.jsp"
                f"?novaConsulta=true&tipo_pesquisa={aba}&cod_tema_inicial={numero}&cod_tema_final={numero}"
            )
        }
        if numero_processo:
            links["scon"] = (
                "https://scon.stj.jus.br/SCON/pesquisar.jsp?b=ACOR&livre=%40num%3D%22"
                + numero_processo
                + "%22&O=JT"
            )
        if numero_registro:
            links["consultaProcessual"] = (
                "https://processo.stj.jus.br/processo/pesquisa/"
                "?aplicacao=processos.ea&tipoPesquisa=tipoPesquisaNumeroRegistro&termo="
                + numero_registro
            )
        registro: dict[str, Any] = {
            "numero": numero,
            "situacao": limpar_csv(linha.get("situacao")),
            "ramo": assuntos[0] if assuntos else "",
            "assuntos": assuntos,
            "questao": limpar_csv(linha.get("questaoSubmetidaAJulgamento")),
            "teseFirmada": limpar_csv(linha.get("teseFirmada")),
            "orgaoJulgador": orgaos.get(
                limpar_csv(linha.get("orgaoJulgador")),
                limpar_csv(linha.get("orgaoJulgador")),
            ),
            "processo": processo_nome,
            "relator": limpar_csv(processo.get("ministroRelator")),
            "dataAfetacao": data_br(linha.get("dataPrimeiraAfetacao")),
            "dataJulgamento": data_br(linha.get("dataJulgamento")),
            "links": links,
        }
        if anterior.get("keywordsLLM"):
            registro["keywordsLLM"] = anterior["keywordsLLM"]
        if chave in sem_tipo and not limpar_csv(linha["tipoPrecedente"]):
            if anterior and not anterior.get("tipoAusenteNaFonte"):
                # Já publicado a partir de linha tipada "Tema": o tipo é
                # conhecido de snapshot oficial anterior; só o _meta registra
                # que a fonte deixou de informá-lo.
                tipo_conhecido.append(chave)
            else:
                registro["tipoAusenteNaFonte"] = True
        temas[chave] = registro
    if not temas:
        raise ValueError("nenhum Tema reconhecido nos CSVs do STJ")
    temas = dict(sorted(temas.items(), key=lambda par: int(par[0])))
    numeros_sem_tipo = sorted((chave for chave in temas if temas[chave].get("tipoAusenteNaFonte")), key=int)
    metadados_path = bruto / "metadados.json"
    metadados_sha = sha256(metadados_path) if metadados_path.exists() else None
    objeto = {
        "_meta": {
            "version": "2.0",
            "generatedAt": agora_utc(),
            "totalTemas": len(temas),
            "source": {
                "provenanceStatus": "reproducible_pipeline",
                "dataset": "Precedentes qualificados — Portal de Dados Abertos do STJ",
                "officialPublicReference": {
                    "catalog": config["fontes"][0]["url"],
                    "packageId": config["package_id"],
                    "joinKey": config["join_key"],
                    "resources": {
                        "temas": {
                            "id": config["fontes"][1]["resource_id"],
                            "url": config["fontes"][1]["url"],
                        },
                        "processos": {
                            "id": config["fontes"][2]["resource_id"],
                            "url": config["fontes"][2]["url"],
                        },
                    },
                },
                "method": (
                    "Junção determinística de Temas.csv e Processos.csv por "
                    f"{config['join_key']}; seleção preferencial do leading case."
                ),
                "metadata_sha256": metadados_sha,
                "collectedAt": agora_utc(),
            },
            "transformacao": "temas_stj_csv_v1",
            "semQuestaoNaFonte": sorted(
                (chave for chave, item in temas.items() if not item["questao"]), key=int
            ),
            "semTipoNaFonte": {
                "temas": numeros_sem_tipo,
                "tipoConhecidoDeSnapshotAnterior": sorted(tipo_conhecido, key=int),
                "motivo": (
                    "linha do Temas.csv com a coluna tipoPrecedente vazia; incluída "
                    "por trazer número de tema não ocupado por linha tipada. Em "
                    "'temas', a natureza do precedente (repetitivo ou relevância "
                    "da questão federal) não é informada pela fonte: leia o campo "
                    "situacao e confira a página oficial. Em "
                    "'tipoConhecidoDeSnapshotAnterior', o registro já fora "
                    "publicado a partir de linha tipada 'Tema' (BASE-054)."
                ),
            },
        },
        "temas": temas,
    }
    for bloco in ("keywords", "terms"):
        # Índices derivados legados consumidos pelo motor; preservados como os
        # da legislação até terem geração reproduzível (BASE-019).
        if atual.get(bloco):
            objeto[bloco] = atual[bloco]
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


COLUNAS_TEMAS_RG = (
    "Tema",
    "Leading Case",
    "Relator",
    "Título",
    "Descrição",
    "Assuntos",
    "Manifestação",
    "Acórdão",
    "Plenário Virtual",
    "Há Repercussão",
    "Data do Julgamento",
    "Situação do Tema",
    "Tese",
    "Data da Tese",
    "Observação",
)


def celula_texto_rg(no: Elemento) -> str:
    return corrigir_mojibake(texto_elemento(no))


def celula_link_rg(no: Elemento) -> str:
    ancora = primeiro(no, tag="a")
    if ancora is None:
        return ""
    href = unescape(ancora.atributos.get("href", "")).strip().replace(" ", "%20")
    host = (urlparse(href).hostname or "").lower()
    return href if host in HOSTS_OFICIAIS else ""


def linhas_tabela_rg(arvore: Elemento) -> list[list[Elemento]]:
    """Devolve as linhas de dados (uma lista de células ``<td>`` por linha).

    O cabeçalho usa ``<th>`` e não gera célula ``<td>``, então é descartado
    naturalmente; a ordem das colunas é conferida contra ``COLUNAS_TEMAS_RG``.
    """
    cabecalhos = [
        texto_elemento(th)
        for tr in buscar(arvore, tag="tr")
        for th in buscar(tr, tag="th")
    ]
    if cabecalhos and cabecalhos[: len(COLUNAS_TEMAS_RG)] != list(COLUNAS_TEMAS_RG):
        raise ValueError(
            "cabeçalho da tabela de repercussão geral divergente do esperado: "
            f"{cabecalhos}"
        )
    linhas: list[list[Elemento]] = []
    for tr in buscar(arvore, tag="tr"):
        celulas = list(buscar(tr, tag="td"))
        if celulas:
            linhas.append(celulas)
    return linhas


def transformar_temas_rg(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    fonte = config["fontes"][0]
    arvore = analisar_html(decodificar_html(bruto / fonte["arquivo_bruto"]))
    linhas = linhas_tabela_rg(arvore)
    if not linhas:
        raise ValueError("nenhum tema reconhecido na exportação de repercussão geral")
    temas: dict[str, Any] = {}
    for celulas in linhas:
        if len(celulas) != len(COLUNAS_TEMAS_RG):
            raise ValueError(
                f"linha com {len(celulas)} colunas; esperado {len(COLUNAS_TEMAS_RG)}"
            )
        numero_texto = celula_texto_rg(celulas[0]).strip()
        if not numero_texto.isdigit():
            continue
        numero = int(numero_texto)
        chave = str(numero)
        links: dict[str, str] = {
            "paginaTema": (
                "https://portal.stf.jus.br/jurisprudenciaRepercussao/"
                f"verTeseTema.asp?numTema={numero}"
            )
        }
        # As colunas Manifestação (6), Acórdão (7) e Plenário Virtual (8) são
        # células-link cujo texto visível é só um rótulo ("Manifestação",
        # "Acórdão"); o valor útil é o href.
        manifestacao = celula_link_rg(celulas[6])
        if manifestacao:
            links["manifestacao"] = manifestacao
        acordao = celula_link_rg(celulas[7])
        if acordao:
            links["acordao"] = acordao
        detalhamento = celula_link_rg(celulas[8])
        if detalhamento:
            links["detalhamento"] = detalhamento
        temas[chave] = {
            "numero": numero,
            "leadingCase": celula_texto_rg(celulas[1]),
            "relator": celula_texto_rg(celulas[2]),
            "titulo": celula_texto_rg(celulas[3]),
            "descricao": celula_texto_rg(celulas[4]),
            "repercussao": celula_texto_rg(celulas[9]),
            "situacao": celula_texto_rg(celulas[11]),
            "dataJulgamento": celula_texto_rg(celulas[10]),
            "tese": celula_texto_rg(celulas[12]),
            "dataTese": celula_texto_rg(celulas[13]),
            "observacao": celula_texto_rg(celulas[14]).strip(),
            "links": links,
        }
    if not temas:
        raise ValueError("nenhum tema reconhecido na exportação de repercussão geral")
    # BASE-048: tema recém-reconhecido pode vir com o título vazio na própria
    # exportação (observado em 21/08 e 14/09/2026, sempre "Em julgamento").
    # Sem título não há o que buscar nem o que exibir, e aceitar o registro
    # afrouxaria a regra de campo obrigatório para os demais. Em vez de recusar
    # o conjunto inteiro, o tema fica de fora da coleção e é declarado em
    # `_meta`: a lacuna é da fonte, aparece na cobertura e o monitor avisa
    # quando o STF preencher o título.
    excluidos = [
        {
            "numero": item["numero"],
            "leadingCase": item["leadingCase"],
            "relator": item["relator"],
            "situacao": item["situacao"],
            "repercussao": item["repercussao"],
            "motivo": "titulo vazio na exportacao oficial",
            "paginaTema": item["links"]["paginaTema"],
        }
        for chave, item in temas.items()
        if not item["titulo"].strip()
    ]
    temas = {
        chave: temas[chave]
        for chave in sorted(temas, key=lambda valor: int(valor))
        if temas[chave]["titulo"].strip()
    }
    if not temas:
        raise ValueError("todos os temas da exportação estão sem título")
    situacoes = Counter(item["situacao"] for item in temas.values())
    com_tese = sum(1 for item in temas.values() if item["tese"].strip())
    objeto = {
        "_meta": {
            "version": "1.0",
            "tipo": "temas_repercussao_geral",
            "tribunal": "STF",
            "totalTemas": len(temas),
            "totalTemasNaFonte": len(temas) + len(excluidos),
            "excluidosPorLacunaDaFonte": excluidos,
            "temasComTese": com_tese,
            "generatedAt": agora_utc(),
            "situacoes": dict(sorted(situacoes.items())),
            "descricao": "Temas de Repercussão Geral do STF extraídos da exportação oficial",
            "source": {
                "provenanceStatus": "reproducible_pipeline",
                "dataset": "Temas de Repercussão Geral — Portal do STF",
                "officialPublicReference": {
                    "export": fonte["url"],
                    "temaUrlTemplate": (
                        "https://portal.stf.jus.br/jurisprudenciaRepercussao/"
                        "verTeseTema.asp?numTema={numero}"
                    ),
                },
                "method": (
                    "Tabela HTML (application/vnd.ms-excel) do exportarDados.asp "
                    "parseada com a biblioteca padrão; mojibake corrigido por "
                    "célula (cp1252→utf-8)."
                ),
                "collectedAt": agora_utc(),
                "limitacoes": (
                    "A coluna 'Assuntos' do export duplica 'Descrição', então a "
                    "taxonomia de assuntos não é fornecida por esta rota. O flag "
                    "de suspensão nacional (art. 1.035, §5º, CPC) não existe nas "
                    "rotas estáticas — só na base Qlik do STF. Tema que a "
                    "exportação traz sem título fica fora da coleção e é listado "
                    "em excluidosPorLacunaDaFonte (BASE-048)."
                ),
            },
            "transformacao": "temas_rg_stf_html_v1",
        },
        "temas": temas,
    }
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


COLUNAS_INFORMATIVO = (
    "Informativo",
    "Classe Processo",
    "Número Processo",
    "Incidente Julgamento",
    "UF",
    "Observação",
    "Data Julgamento",
    "Relator",
    "Redator Acórdão",
    "Órgão Julgador",
    "Tipo Julgamento",
    "Situação Julgamento",
    "Título",
    "Tese Julgado",
    "Resumo",
    "Notícia",
    "Ramo Direito",
    "Matéria",
    "Repercussão Geral",
    "Tema RG",
    "Legislação",
    "ODS ONU 2030",
    "Covid-19",
    "Notícia completa",
)


def transformar_informativo(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    fonte = config["fontes"][0]
    caminho = bruto / fonte["arquivo_bruto"]
    linhas = ler_xlsx(caminho)
    cabecalho = next(linhas, {})
    nomes = [
        texto_normalizado(cabecalho.get(indice, ""))
        for indice in range(len(COLUNAS_INFORMATIVO))
    ]
    if nomes != list(COLUNAS_INFORMATIVO):
        raise ValueError(
            f"cabeçalho da planilha do Informativo divergente do esperado: {nomes}"
        )

    registros: dict[str, Any] = {}
    sequencial_por_edicao: dict[int, int] = defaultdict(int)
    for linha in linhas:
        def campo(indice: int) -> str:
            return texto_normalizado(linha.get(indice, ""))

        edicao_bruta = campo(0)
        if not edicao_bruta:
            continue
        try:
            edicao = int(float(edicao_bruta))
        except ValueError:
            continue
        sequencial_por_edicao[edicao] += 1
        sequencial = sequencial_por_edicao[edicao]
        identificador = f"INF_{edicao:04d}_{sequencial:03d}"
        data_bruta = linha.get(6, "")
        registros[identificador] = {
            "id": identificador,
            "edicao": edicao,
            "sequencial": sequencial,
            "classeProcesso": campo(1),
            "numeroProcesso": campo(2),
            "dataJulgamento": serial_excel_para_data(data_bruta) if data_bruta else "",
            "relator": campo(7),
            "orgaoJulgador": campo(9),
            "situacao": campo(11),
            "titulo": campo(12),
            "teseJulgado": campo(13),
            "resumo": campo(14),
            "ramoDireito": campo(16),
            "materia": campo(17),
            "repercussaoGeral": campo(18),
            "temaRG": campo(19),
            "legislacao": campo(20),
            "links": {
                "edicao": (
                    "https://www.stf.jus.br/arquivo/informativo/documento/"
                    f"informativo{edicao}.htm"
                )
            },
        }
    if not registros:
        raise ValueError("nenhum julgado reconhecido na planilha do Informativo STF")

    headers_path = caminho.with_suffix(caminho.suffix + ".headers")
    cabecalhos = ler_cabecalhos(headers_path) if headers_path.exists() else {}
    ramos = Counter(
        item["ramoDireito"] for item in registros.values() if item["ramoDireito"]
    )
    edicoes = {item["edicao"] for item in registros.values()}
    com_tese = sum(1 for item in registros.values() if item["teseJulgado"])
    objeto = {
        "_meta": {
            "version": "1.0",
            "tipo": "informativo",
            "tribunal": "STF",
            "totalRegistros": len(registros),
            "totalEdicoes": len(edicoes),
            "julgadosComTese": com_tese,
            "generatedAt": agora_utc(),
            "ramosDireito": dict(sorted(ramos.items())),
            "descricao": "Informativo STF — julgados resumidos, extraídos da planilha oficial",
            "source": {
                "provenanceStatus": "reproducible_pipeline",
                "dataset": "Informativo STF — planilha Dados_InformativosSTF.xlsx",
                "officialPublicReference": {
                    "planilha": fonte["url"],
                    "edicaoUrlTemplate": (
                        "https://www.stf.jus.br/arquivo/informativo/documento/"
                        "informativo{numero}.htm"
                    ),
                },
                "license": (
                    "Permite-se a reprodução desta publicação, no todo ou em "
                    "parte, sem alteração do conteúdo, desde que citada a fonte."
                ),
                "lastModified": cabecalhos.get("last-modified"),
                "method": (
                    "Planilha XLSX (zip+XML, inline strings) lida por streaming "
                    "com a biblioteca padrão; datas convertidas do serial do "
                    "Excel."
                ),
                "collectedAt": agora_utc(),
                "escopo": (
                    "Campos curados por julgado (título, tese, resumo, matéria, "
                    "ramo, legislação e rastreabilidade). As colunas de notícia "
                    "integral foram omitidas para manter a base local enxuta; o "
                    "texto completo fica no link oficial da edição."
                ),
            },
            "transformacao": "informativo_stf_xlsx_v1",
        },
        "informativos": registros,
    }
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


def ler_json_lista(path: Path) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8") as arquivo:
        valor = json.load(arquivo)
    if not isinstance(valor, list):
        raise ValueError(f"{path}: esperado um vetor de espelhos")
    return valor


def data_publicacao_espelho(valor: Any) -> str:
    texto = limpar_csv(valor if isinstance(valor, str) else "")
    match = re.search(r"(\d{2}/\d{2}/\d{4})", texto)
    return match.group(1) if match else texto


def referencias_espelho(valor: Any) -> list[str]:
    if not isinstance(valor, list):
        return []
    return [limpar_csv(item) for item in valor if isinstance(item, str) and limpar_csv(item)]


def transformar_espelhos(
    config: dict[str, Any], bruto: Path, publicados: Path, candidatos: Path
) -> list[Path]:
    espelhos: dict[str, Any] = {}
    pacotes: dict[str, Any] = {}
    # A fonte publica meses sem lançamentos como um JSON de placeholder às vezes
    # malformado (um "}" a mais); esses arquivos não têm registro real e são
    # ignorados, mas registrados para não truncar cobertura em silêncio.
    ignorados: list[str] = []
    for fonte in config["fontes"]:
        orgao = fonte["id"]
        pacote = carregar_json(bruto / fonte["arquivo_bruto"]).get("result") or {}
        pacotes[orgao] = {
            "id": pacote.get("id"),
            "metadata_modified": pacote.get("metadata_modified"),
        }
        dir_orgao = bruto / orgao
        mensais = sorted(
            arquivo
            for arquivo in dir_orgao.glob("*.json")
            if re.fullmatch(r"\d{8}\.json", arquivo.name)
        )
        for arquivo in mensais:
            try:
                registros_mes = ler_json_lista(arquivo)
            except (ValueError, json.JSONDecodeError):
                ignorados.append(f"{orgao}/{arquivo.name}")
                continue
            for registro in registros_mes:
                identificador = limpar_csv(registro.get("id"))
                if not identificador:
                    continue
                numero_registro = re.sub(
                    r"\D", "", limpar_csv(registro.get("numeroRegistro"))
                )
                links: dict[str, str] = {}
                if numero_registro:
                    # Consulta processual oficial por número de registro. O domínio
                    # atual é processo.stj.jus.br (o ww2 é legado); aplicacao=processos.ea
                    # abre a ficha do processo, de onde se acessa o inteiro teor.
                    links["consultaProcessual"] = (
                        "https://processo.stj.jus.br/processo/pesquisa/"
                        "?aplicacao=processos.ea"
                        "&tipoPesquisa=tipoPesquisaNumeroRegistro&termo="
                        + numero_registro
                    )
                # Sem link de jurisprudência do SCON: o identificador do dataset CKAN
                # não é o @cod do documento no SCON, então o link antigo caía em busca
                # vazia. O número de registro na consulta processual é a fonte que abre.
                # Espelhos re-publicados em meses posteriores sobrescrevem o
                # registro anterior de mesmo id (merge incremental).
                espelhos[identificador] = {
                    "id": identificador,
                    "orgao": limpar_csv(registro.get("nomeOrgaoJulgador")),
                    "classe": limpar_csv(registro.get("siglaClasse")),
                    "descricaoClasse": limpar_csv(registro.get("descricaoClasse")),
                    "numeroProcesso": limpar_csv(registro.get("numeroProcesso")),
                    "numeroRegistro": limpar_csv(registro.get("numeroRegistro")),
                    "relator": limpar_csv(registro.get("ministroRelator")),
                    "dataPublicacao": data_publicacao_espelho(
                        registro.get("dataPublicacao")
                    ),
                    "ementa": limpar_csv(registro.get("ementa")),
                    "teseJuridica": limpar_csv(registro.get("teseJuridica")),
                    "tema": limpar_csv(registro.get("tema")),
                    "jurisprudenciaCitada": limpar_csv(
                        registro.get("jurisprudenciaCitada")
                    ),
                    "referenciasLegislativas": referencias_espelho(
                        registro.get("referenciasLegislativas")
                    ),
                    "links": links,
                }
    if not espelhos:
        raise ValueError("nenhum espelho reconhecido nos JSONs mensais do STJ")
    orgaos = Counter(item["orgao"] for item in espelhos.values())
    com_tese = sum(1 for item in espelhos.values() if item["teseJuridica"])
    objeto = {
        "_meta": {
            "version": "1.0",
            "tipo": "espelhos_de_acordaos",
            "tribunal": "STJ",
            "totalEspelhos": len(espelhos),
            "espelhosComTese": com_tese,
            "orgaos": dict(sorted(orgaos.items())),
            "generatedAt": agora_utc(),
            "descricao": "Espelhos de acórdãos do STJ — campos curados, sem ementa",
            "source": {
                "provenanceStatus": "reproducible_pipeline",
                "dataset": "Espelhos de acórdãos — Portal de Dados Abertos do STJ",
                "officialPublicReference": {
                    "catalog": "https://dadosabertos.web.stj.jus.br/",
                    "packages": pacotes,
                },
                "method": (
                    "Merge incremental dos JSONs mensais (AAAAMMDD.json) dos "
                    "órgãos uniformizadores por id; campos curados por acórdão."
                ),
                "escopo": (
                    "Órgãos que uniformizam a jurisprudência do STJ — Corte "
                    "Especial e 1ª, 2ª e 3ª Seções; as 6 Turmas ficam fora por "
                    "decisão de escopo (volume). Campos curados por acórdão "
                    "(ementa, classe, relator, órgão, data, tese, tema, "
                    "referências legislativas e jurisprudência citada) + links. "
                    "O inteiro teor e o histórico pré-2022 (recursos ZIP) ficam "
                    "no link oficial, não capturados por escopo."
                ),
                "arquivosMensaisIgnorados": sorted(ignorados),
                "collectedAt": agora_utc(),
            },
            "transformacao": "espelhos_stj_ckan_v1",
        },
        "espelhos": espelhos,
    }
    saida = candidatos / config["destino"]
    salvar_json(saida, objeto)
    return [saida]


TRANSFORMADORES = {
    "planalto_html_v1": transformar_legislacao,
    "sumulas_stj_html_v1": transformar_sumulas_stj,
    "sumulas_stf_html_v1": transformar_sumulas_stf,
    "jt_stj_html_v1": transformar_jt,
    "temas_stj_csv_v1": transformar_temas,
    "espelhos_stj_ckan_v1": transformar_espelhos,
    "temas_rg_stf_html_v1": transformar_temas_rg,
    "informativo_stf_xlsx_v1": transformar_informativo,
}


def transformar_conjunto(
    conjunto_id: str,
    config: dict[str, Any],
    execucao_dir: Path,
    publicados: Path,
    recibo: dict[str, Any],
) -> list[Path]:
    adaptador = config["adaptador"]
    if adaptador not in TRANSFORMADORES:
        raise ValueError(f"adaptador não implementado: {adaptador}")
    bruto = execucao_dir / "bruto" / conjunto_id
    candidatos = execucao_dir / "candidatos"
    saidas = TRANSFORMADORES[adaptador](config, bruto, publicados, candidatos)
    conjunto = recibo["conjuntos"].setdefault(conjunto_id, {})
    conjunto["transformacao_concluida_em"] = agora_utc()
    conjunto["adaptador"] = adaptador
    conjunto["candidatos"] = [
        {
            "arquivo": path.name,
            "bytes": path.stat().st_size,
            "sha256": sha256(path),
        }
        for path in saidas
    ]
    salvar_json(execucao_dir / "execucao.json", recibo)
    return saidas


def caminhos_absolutos(valor: Any, prefixo: str = "") -> list[str]:
    achados: list[str] = []
    if isinstance(valor, dict):
        for chave, item in valor.items():
            atual = f"{prefixo}.{chave}" if prefixo else chave
            achados.extend(caminhos_absolutos(item, atual))
    elif isinstance(valor, list):
        for indice, item in enumerate(valor):
            achados.extend(caminhos_absolutos(item, f"{prefixo}[{indice}]"))
    elif isinstance(valor, str) and valor.startswith("/"):
        achados.append(f"{prefixo}={valor}")
    return achados


def validar_objeto(config: dict[str, Any], objeto: dict[str, Any], nome: str) -> list[str]:
    erros: list[str] = []
    meta = objeto.get("_meta")
    chave = config.get("chave_colecao")
    registros = objeto.get(chave) if chave else None
    if not isinstance(meta, dict):
        erros.append(f"{nome}: _meta ausente ou inválido")
        meta = {}
    if not isinstance(registros, dict) or not registros:
        return erros + [f"{nome}: coleção {chave!r} ausente ou vazia"]
    if caminhos_absolutos(meta):
        erros.append(f"{nome}: metadados contêm caminho absoluto local")

    familia = config["familia"]
    obrigatorios = {
        "legislacao": ("numero", "texto", "url"),
        "sumulas": ("numero", "enunciado", "status", "url"),
        "jurisprudencia_em_teses": ("id", "edicao", "enunciado", "url"),
        "precedentes_qualificados": ("numero", "questao", "links"),
        "precedentes_rg_stf": ("numero", "titulo", "situacao", "links"),
        "informativo": ("id", "edicao", "materia", "links"),
        "espelhos_stj": ("id", "orgao", "links"),
    }[familia]
    for identificador, registro in registros.items():
        if not isinstance(registro, dict):
            erros.append(f"{nome}:{identificador}: registro não é objeto")
            continue
        ausentes = [campo for campo in obrigatorios if registro.get(campo) in (None, "", {})]
        if (
            familia == "precedentes_qualificados"
            and "questao" in ausentes
            and registro.get("teseFirmada")
        ):
            # A fonte publica precedente com tese firmada e sem a questão
            # submetida (reafirmação de jurisprudência e tese negativa, BASE-054):
            # a lacuna é dela, e a tese basta para identificar o registro. O que
            # vem sem questão E sem tese continua recusado.
            ausentes.remove("questao")
        if ausentes:
            erros.append(
                f"{nome}:{identificador}: campos vazios: {', '.join(ausentes)}"
            )
        urls: list[str] = []
        if isinstance(registro.get("url"), str):
            urls.append(registro["url"])
        if isinstance(registro.get("links"), dict):
            urls.extend(str(url) for url in registro["links"].values())
        for url in urls:
            host_match = re.match(r"https://([^/]+)", url)
            if not host_match or host_match.group(1).lower() not in HOSTS_OFICIAIS:
                erros.append(f"{nome}:{identificador}: URL não oficial ou inválida: {url}")

    quantidade = len(registros)
    esperado = None
    if familia == "legislacao":
        esperado = meta.get("total_artigos")
    elif familia == "sumulas":
        esperado = meta.get("total")
    elif familia == "jurisprudencia_em_teses":
        esperado = meta.get("total_teses")
        edicoes = len({item.get("edicao") for item in registros.values()})
        if meta.get("total_edicoes") != edicoes:
            erros.append(
                f"{nome}: total_edicoes={meta.get('total_edicoes')} mas há {edicoes}"
            )
    elif familia == "precedentes_qualificados":
        esperado = meta.get("totalTemas")
    elif familia == "precedentes_rg_stf":
        esperado = meta.get("totalTemas")
    elif familia == "informativo":
        esperado = meta.get("totalRegistros")
    elif familia == "espelhos_stj":
        esperado = meta.get("totalEspelhos")
    if esperado != quantidade:
        erros.append(f"{nome}: metadado informa {esperado}, coleção contém {quantidade}")
    return erros


def arquivos_do_conjunto(config: dict[str, Any]) -> list[str]:
    if config.get("destino"):
        return [config["destino"]]
    return [fonte["destino"] for fonte in config.get("fontes", []) if fonte.get("destino")]


def validar_conjuntos(
    dados: dict[str, Any], ids: Iterable[str], execucao_dir: Path
) -> dict[str, list[str]]:
    resultado: dict[str, list[str]] = {}
    candidatos = execucao_dir / "candidatos"
    for conjunto_id in ids:
        config = dados["conjuntos"][conjunto_id]
        erros: list[str] = []
        for nome in arquivos_do_conjunto(config):
            path = candidatos / nome
            if not path.exists():
                erros.append(f"{nome}: candidato não existe")
                continue
            try:
                objeto = carregar_json(path)
            except (OSError, ValueError, json.JSONDecodeError) as erro:
                erros.append(f"{nome}: JSON inválido: {erro}")
                continue
            erros.extend(validar_objeto(config, objeto, nome))
        resultado[conjunto_id] = erros
    salvar_json(execucao_dir / "relatorios" / "validacao.json", resultado)
    return resultado


def hash_registro(valor: Any) -> str:
    bruto = json.dumps(valor, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(bruto.encode()).hexdigest()


def comparar_arquivo(
    publicado: Path, candidato: Path, chave_colecao: str
) -> dict[str, Any]:
    anterior = carregar_json(publicado)
    novo = carregar_json(candidato)
    antigos = anterior.get(chave_colecao, {})
    novos = novo.get(chave_colecao, {})
    ids_antigos = set(antigos)
    ids_novos = set(novos)
    alterados = sorted(
        identificador
        for identificador in ids_antigos & ids_novos
        if hash_registro(antigos[identificador]) != hash_registro(novos[identificador])
    )
    return {
        "arquivo": candidato.name,
        "sha256_anterior": sha256(publicado),
        "sha256_candidato": sha256(candidato),
        "registros_anteriores": len(antigos),
        "registros_candidatos": len(novos),
        "adicionados": sorted(ids_novos - ids_antigos),
        "removidos": sorted(ids_antigos - ids_novos),
        "alterados": alterados,
        "metadados_alterados": hash_registro(anterior.get("_meta"))
        != hash_registro(novo.get("_meta")),
    }


def comparar_conjuntos(
    dados: dict[str, Any], ids: Iterable[str], execucao_dir: Path, publicados: Path
) -> dict[str, Any]:
    relatorio: dict[str, Any] = {"gerado_em": agora_utc(), "conjuntos": {}}
    for conjunto_id in ids:
        config = dados["conjuntos"][conjunto_id]
        itens = []
        for nome in arquivos_do_conjunto(config):
            itens.append(
                comparar_arquivo(
                    publicados / nome,
                    execucao_dir / "candidatos" / nome,
                    config["chave_colecao"],
                )
            )
        relatorio["conjuntos"][conjunto_id] = itens
    salvar_json(execucao_dir / "relatorios" / "diferencas.json", relatorio)
    linhas = ["# Diferenças da atualização", "", f"Gerado em: {relatorio['gerado_em']}", ""]
    for conjunto_id, itens in relatorio["conjuntos"].items():
        linhas.extend([f"## {conjunto_id}", ""])
        for item in itens:
            linhas.extend(
                [
                    f"- `{item['arquivo']}`: {item['registros_anteriores']} → {item['registros_candidatos']} registros",
                    f"  - adicionados: {len(item['adicionados'])}",
                    f"  - removidos: {len(item['removidos'])}",
                    f"  - alterados: {len(item['alterados'])}",
                ]
            )
        linhas.append("")
    relatorio_md = execucao_dir / "relatorios" / "diferencas.md"
    relatorio_md.parent.mkdir(parents=True, exist_ok=True)
    relatorio_md.write_text("\n".join(linhas) + "\n", encoding="utf-8")
    return relatorio


def remocoes_do_relatorio(relatorio: dict[str, Any]) -> list[str]:
    return [
        f"{conjunto_id}/{item['arquivo']}: {len(item['removidos'])}"
        for conjunto_id, itens in relatorio["conjuntos"].items()
        for item in itens
        if item["removidos"]
    ]


def mudancas_volumosas_do_relatorio(
    relatorio: dict[str, Any], percentual: int, minimo: int
) -> list[str]:
    achados: list[str] = []
    for conjunto_id, itens in relatorio["conjuntos"].items():
        for item in itens:
            anteriores = item["registros_anteriores"]
            mudancas = sum(
                len(item[chave])
                for chave in ("adicionados", "removidos", "alterados")
            )
            limite_percentual = (
                anteriores * percentual + 99
            ) // 100
            limite = max(minimo, limite_percentual)
            if mudancas > limite:
                achados.append(
                    f"{conjunto_id}/{item['arquivo']}: {mudancas} mudanças "
                    f"(limite {limite}; base {anteriores})"
                )
    return achados


def promover(
    dados: dict[str, Any],
    ids: Iterable[str],
    execucao_dir: Path,
    publicados: Path,
    confirmacao: str,
    aceitar_remocoes: bool = False,
    aceitar_mudanca_volumosa: bool = False,
) -> None:
    if confirmacao != "PROMOVER":
        raise ValueError("promoção recusada: use --confirmar PROMOVER")
    if (execucao_dir / "promocao.json").exists():
        raise ValueError("promoção recusada: esta execução já foi promovida")
    validacao = validar_conjuntos(dados, ids, execucao_dir)
    erros = [erro for conjunto in validacao.values() for erro in conjunto]
    if erros:
        raise ValueError("promoção recusada; validação falhou:\n- " + "\n- ".join(erros))
    relatorio = comparar_conjuntos(dados, ids, execucao_dir, publicados)
    remocoes = remocoes_do_relatorio(relatorio)
    if remocoes and not aceitar_remocoes:
        raise ValueError(
            "promoção recusada; há remoções no relatório:\n- "
            + "\n- ".join(remocoes)
            + "\nRevise os IDs e, somente se forem intencionais, use --aceitar-remocoes."
        )
    politica = dados.get("politica_promocao", {})
    percentual = int(
        politica.get(
            "limite_mudanca_percentual", LIMITE_MUDANCA_PERCENTUAL_PADRAO
        )
    )
    minimo = int(
        politica.get("limite_mudanca_minimo", LIMITE_MUDANCA_MINIMO_PADRAO)
    )
    volumosas = mudancas_volumosas_do_relatorio(relatorio, percentual, minimo)
    if volumosas and not aceitar_mudanca_volumosa:
        raise ValueError(
            "promoção recusada; há mudança volumosa no relatório:\n- "
            + "\n- ".join(volumosas)
            + "\nRevise as diferenças e, somente se forem intencionais, use "
            "--aceitar-mudanca-volumosa."
        )
    backup = execucao_dir / "backup"
    promovidos: list[dict[str, str]] = []
    for conjunto_id in ids:
        config = dados["conjuntos"][conjunto_id]
        for nome in arquivos_do_conjunto(config):
            origem = execucao_dir / "candidatos" / nome
            destino = publicados / nome
            backup.mkdir(parents=True, exist_ok=True)
            shutil.copy2(destino, backup / nome)
            shutil.copy2(origem, destino)
            promovidos.append(
                {"arquivo": nome, "sha256": sha256(destino), "promovido_em": agora_utc()}
            )
    salvar_json(execucao_dir / "promocao.json", {"arquivos": promovidos})


def sondar_url(url: str, desde: str | None = None) -> dict[str, Any]:
    """GET condicional que descarta o corpo; devolve código HTTP e cabeçalhos.

    Com ``desde`` (data ISO), envia ``If-Modified-Since``: servidores que
    suportam o cabeçalho respondem 304 sem corpo quando nada mudou.
    """
    validar_url_oficial(url)
    with tempfile.TemporaryDirectory() as temp:
        corpo = Path(temp) / "corpo"
        cabecalhos_path = Path(temp) / "cabecalhos"
        comando = [
            "curl",
            "--location",
            "--fail",
            "--silent",
            "--show-error",
            "--compressed",
            "--retry",
            "2",
            "--retry-all-errors",
            "--connect-timeout",
            "20",
            "--max-time",
            "120",
            "--user-agent",
            USER_AGENT,
            "--dump-header",
            str(cabecalhos_path),
            "--write-out",
            "%{http_code}\t%{url_effective}",
            "--output",
            str(corpo),
        ]
        if desde:
            comando.extend(["--time-cond", data_http(desde) or desde])
        comando.append(url)
        resultado = executar_curl(comando)
        codigo_texto, _, url_efetiva = resultado.stdout.strip().partition("\t")
        validar_url_oficial(url_efetiva or url)
        cabecalhos = ler_cabecalhos(cabecalhos_path)
    return {
        "http": int(codigo_texto or 0),
        "url": url,
        "url_efetiva": url_efetiva or url,
        "etag": cabecalhos.get("etag"),
        "last_modified": cabecalhos.get("last-modified"),
    }


def instante_utc(valor: str) -> datetime | None:
    texto = valor.strip()
    if not texto:
        return None
    if texto.endswith("Z"):
        texto = texto[:-1] + "+00:00"
    try:
        instante = datetime.fromisoformat(texto)
    except ValueError:
        return None
    if instante.tzinfo is None:
        instante = instante.replace(tzinfo=timezone.utc)
    return instante.astimezone(timezone.utc)


def para_instante(valor: str) -> datetime | None:
    """Interpreta uma data ISO (``2026-07-19``) **ou** HTTP/RFC 1123
    (``Sun, 19 Jul 2026 00:00:00 GMT``) e devolve um instante em UTC."""
    instante = instante_utc(valor)
    if instante is not None:
        return instante
    try:
        instante = parsedate_to_datetime(valor)
    except (TypeError, ValueError):
        return None
    if instante is None:
        return None
    if instante.tzinfo is None:
        instante = instante.replace(tzinfo=timezone.utc)
    return instante.astimezone(timezone.utc)


def data_http(valor: str | None) -> str | None:
    """Normaliza ``valor`` para uma data HTTP que o ``curl`` reconhece no
    ``--time-cond``. O curl 8.x descarta silenciosamente uma data ISO nua
    (``2026-07-19``) e emite um GET incondicional; convertê-la para
    ``Sun, 19 Jul 2026 00:00:00 GMT`` faz o ``If-Modified-Since`` ser enviado."""
    if not valor:
        return None
    instante = para_instante(valor)
    if instante is None:
        return valor
    return format_datetime(instante, usegmt=True)


def fonte_nao_e_mais_nova(last_modified: str | None, referencia: str) -> bool:
    """``True`` quando o ``Last-Modified`` da fonte é anterior ou igual à
    ``referencia`` (o snapshot já incorporou esse conteúdo). Conservador:
    devolve ``False`` — trate como possível mudança — se qualquer data não
    puder ser interpretada."""
    if not last_modified or not referencia:
        return False
    fonte = para_instante(last_modified)
    base = para_instante(referencia)
    if fonte is None or base is None:
        return False
    return fonte <= base


def monitorar_legislacao(
    config: dict[str, Any], publicados: Path
) -> list[dict[str, Any]]:
    itens: list[dict[str, Any]] = []
    for fonte in config.get("fontes", []):
        codigo = fonte.get("codigo") or fonte.get("destino") or fonte["url"]
        caminho = publicados / fonte["destino"]
        if not caminho.exists():
            itens.append(
                {
                    "alvo": codigo,
                    "situacao": "indeterminado",
                    "detalhe": f"{fonte['destino']} não existe no diretório publicado",
                }
            )
            continue
        publicado = carregar_json(caminho)
        meta = publicado.get("_meta")
        if not isinstance(meta, dict):
            meta = publicado
        gerado_em = str(meta.get("gerado_em") or "")
        try:
            sonda = sondar_url(fonte["url"], desde=gerado_em or None)
        except (RuntimeError, ValueError, subprocess.CalledProcessError) as erro:
            itens.append({"alvo": codigo, "situacao": "erro", "detalhe": str(erro)})
            continue
        if sonda["http"] == 304:
            situacao = "sem_mudanca"
            detalhe = f"fonte não modificada desde o snapshot de {gerado_em}"
        elif sonda["http"] == 200 and fonte_nao_e_mais_nova(
            sonda.get("last_modified"), gerado_em
        ):
            # O Planalto costuma ignorar o If-Modified-Since e responder 200 mesmo
            # sem alteração (republicação em massa muda o Last-Modified). Se o
            # Last-Modified é anterior ao snapshot, o candidato já o incorporou.
            situacao = "sem_mudanca"
            detalhe = (
                f"fonte modificada em {sonda.get('last_modified')}, anterior ao "
                f"snapshot de {gerado_em}; republicação sem alteração posterior à coleta"
            )
        elif sonda["http"] == 200:
            situacao = "mudou" if gerado_em else "indeterminado"
            detalhe = (
                "fonte modificada em "
                f"{sonda.get('last_modified') or 'data não informada'}; "
                f"snapshot local de {gerado_em or 'data desconhecida'}"
            )
        else:
            situacao = "indeterminado"
            detalhe = f"resposta HTTP {sonda['http']}"
        itens.append(
            {
                "alvo": codigo,
                "situacao": situacao,
                "detalhe": detalhe,
                "gerado_em": gerado_em,
                "last_modified": sonda.get("last_modified"),
            }
        )
    return itens


def contar_catalogo_sumulas_stj(caminho: Path) -> int:
    arvore = analisar_html(decodificar_html(caminho))
    total = 0
    for bloco in buscar(arvore, classe="gridSumula"):
        if primeiro(bloco, classe="numeroSumula") is None:
            continue
        if primeiro(bloco, classe="blocoVerbete") is None:
            continue
        total += 1
    return total


def monitorar_sumulas_stj(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = config["fontes"][0]
    catalogo = temp / "catalogo.html"
    baixar(fonte["url"], catalogo)
    total_fonte = contar_catalogo_sumulas_stj(catalogo)
    if not total_fonte:
        raise RuntimeError("catálogo do STJ não contém súmulas reconhecíveis")
    publicado = carregar_json(publicados / config["destino"])
    total_publicado = len(publicado.get(config.get("chave_colecao", "sumulas"), {}))
    if total_fonte != total_publicado:
        situacao = "mudou"
        detalhe = (
            f"catálogo oficial com {total_fonte} súmulas; "
            f"snapshot local com {total_publicado}"
        )
    else:
        situacao = "sem_mudanca"
        detalhe = (
            f"contagem igual ({total_fonte}); mudanças de estado sem alteração "
            "de contagem não são detectadas por este sinal"
        )
    return [{"alvo": "catalogo", "situacao": situacao, "detalhe": detalhe}]


ROTULOS_STATUS = {
    "ativa": "ativas",
    "aprovada": "aprovadas",
    "alterada": "alteradas",
    "cancelada": "canceladas",
    "superada": "superadas",
    "suspensa": "suspensas",
}


def monitorar_sumulas_stf(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = config["fontes"][0]
    catalogo = temp / "catalogo.html"
    baixar(fonte["url"], catalogo)
    return sinal_do_catalogo_stf(config, publicados, catalogo)


def sinal_do_catalogo_stf(
    config: dict[str, Any], publicados: Path, catalogo: Path
) -> list[dict[str, Any]]:
    """Compara o catálogo de súmulas do STF com a base, venha ele de onde vier."""
    vinculante = bool(config.get("vinculante"))
    if catalogo.suffix == ".txt":
        itens_catalogo = extrair_catalogo_stf_em_texto(catalogo.read_text(encoding="utf-8"), vinculante)
    else:
        itens_catalogo = extrair_catalogo_stf(decodificar_html(catalogo), vinculante)
    if not itens_catalogo:
        raise RuntimeError("catálogo do STF não contém súmulas reconhecíveis")
    contagem_fonte = Counter(item["status"] for item in itens_catalogo)
    registros = carregar_json(publicados / config["destino"]).get(
        config.get("chave_colecao", "sumulas"), {}
    )
    contagem_publicada = Counter(
        str(item.get("status", "")) for item in registros.values()
    )
    diferencas: list[str] = []
    if len(itens_catalogo) != len(registros):
        diferencas.append(
            f"total {len(itens_catalogo)} na fonte vs {len(registros)} no snapshot"
        )
    for status in sorted(set(contagem_fonte) | set(contagem_publicada)):
        if contagem_fonte[status] != contagem_publicada[status]:
            rotulo = ROTULOS_STATUS.get(status, status)
            diferencas.append(
                f"{rotulo}: {contagem_fonte[status]} na fonte vs "
                f"{contagem_publicada[status]} no snapshot"
            )
    # Verbete a verbete: quem entrou, quem saiu do catálogo e quem trocou de estado.
    # Uma cancelada e uma restabelecida na mesma semana deixam as contagens iguais.
    na_fonte = {str(item["numero"]): item["status"] for item in itens_catalogo}
    na_base = {str(chave): str(item.get("status", "")) for chave, item in registros.items()}
    verbetes = sorted(
        (n for n in set(na_fonte) | set(na_base) if na_fonte.get(n) != na_base.get(n)),
        key=lambda n: (not n.isdigit(), int(n) if n.isdigit() else 0, n),
    )
    if verbetes and not diferencas:
        diferencas.append("estado diferente em verbetes com contagens iguais")
    if diferencas:
        situacao = "mudou"
        detalhe = "; ".join(diferencas) + "; verbetes a conferir: " + ", ".join(verbetes[:40])
        if len(verbetes) > 40:
            detalhe += f" e mais {len(verbetes) - 40}"
    else:
        situacao = "sem_mudanca"
        detalhe = (
            f"estado igual verbete a verbete ({len(itens_catalogo)} súmulas); "
            "alterações de enunciado não são detectadas por este sinal"
        )
    return [
        {"alvo": "catalogo", "situacao": situacao, "detalhe": detalhe, "verbetes": verbetes}
    ]


def monitorar_jt(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = config["fontes"][0]
    indice_path = temp / "indice.html"
    baixar(fonte["url"], indice_path)
    indice = decodificar_html(indice_path)
    numeros = [
        int(valor)
        for valor in re.findall(r'class="numeroSumula">\s*(\d+)\s*<', indice)
    ]
    numeros.extend(
        int(valor) for valor in re.findall(r'data-edicao="(\d+)"', indice)
    )
    if not numeros:
        raise RuntimeError("não foi possível determinar a edição mais recente do STJ")
    edicao_fonte = max(numeros)
    teses = carregar_json(publicados / config["destino"]).get(
        config.get("chave_colecao", "teses"), {}
    )
    edicao_publicada = max(
        (int(item.get("edicao") or 0) for item in teses.values()), default=0
    )
    if edicao_fonte != edicao_publicada:
        situacao = "mudou"
        detalhe = (
            f"edição mais recente {edicao_fonte} na fonte; "
            f"snapshot local vai até a {edicao_publicada}"
        )
    else:
        situacao = "sem_mudanca"
        detalhe = (
            f"edição mais recente igual ({edicao_fonte}); revisões de edições "
            "antigas não são detectadas por este sinal"
        )
    return [{"alvo": "indice", "situacao": situacao, "detalhe": detalhe}]


def monitorar_temas(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = next(
        item for item in config["fontes"] if item.get("id") == "metadados"
    )
    metadados_path = temp / "metadados.json"
    baixar(fonte["url"], metadados_path)
    recursos = (carregar_json(metadados_path).get("result") or {}).get(
        "resources"
    ) or []
    meta = carregar_json(publicados / config["destino"]).get("_meta") or {}
    base = instante_utc(str(meta.get("generatedAt") or ""))
    mais_recente: datetime | None = None
    recurso_alvo = ""
    for recurso in recursos:
        instante = instante_utc(str(recurso.get("last_modified") or ""))
        if instante and (mais_recente is None or instante > mais_recente):
            mais_recente = instante
            recurso_alvo = str(recurso.get("name") or "")
    if base is None or mais_recente is None:
        situacao = "indeterminado"
        detalhe = "datas de referência ausentes no snapshot ou nos metadados CKAN"
    elif mais_recente > base:
        situacao = "mudou"
        detalhe = (
            f"recurso {recurso_alvo} atualizado em "
            f"{mais_recente.isoformat(timespec='seconds')}; snapshot local de "
            f"{base.isoformat(timespec='seconds')}"
        )
    else:
        situacao = "sem_mudanca"
        detalhe = (
            "nenhum recurso do dataset foi atualizado depois do snapshot local; "
            "reenvio de conteúdo idêntico ainda contaria como mudança"
        )
    return [{"alvo": "ckan", "situacao": situacao, "detalhe": detalhe}]


def monitorar_temas_rg(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = config["fontes"][0]
    export = temp / "repercussao_geral.xls"
    baixar(fonte["url"], export)
    arvore = analisar_html(decodificar_html(export))
    situacoes_fonte: Counter[str] = Counter()
    total_fonte = 0
    com_titulo_fonte: set[str] = set()
    for celulas in linhas_tabela_rg(arvore):
        if len(celulas) != len(COLUNAS_TEMAS_RG):
            continue
        numero_texto = celula_texto_rg(celulas[0]).strip()
        if not numero_texto.isdigit():
            continue
        total_fonte += 1
        situacoes_fonte[celula_texto_rg(celulas[11])] += 1
        if celula_texto_rg(celulas[3]).strip():
            com_titulo_fonte.add(str(int(numero_texto)))
    if not total_fonte:
        raise RuntimeError("exportação de repercussão geral sem temas reconhecíveis")
    publicado = carregar_json(publicados / config["destino"])
    registros = publicado.get(config.get("chave_colecao", "temas"), {})
    # Temas omitidos por lacuna da fonte (BASE-048) contam no total e nas
    # situações, senão o monitor sinalizaria mudança toda semana só por eles.
    omitidos = (publicado.get("_meta") or {}).get("excluidosPorLacunaDaFonte") or []
    situacoes_pub = Counter(str(item.get("situacao", "")) for item in registros.values())
    situacoes_pub.update(str(item.get("situacao", "")) for item in omitidos)
    total_pub = len(registros) + len(omitidos)
    diferencas: list[str] = []
    if total_fonte != total_pub:
        diferencas.append(
            f"total {total_fonte} na fonte vs {total_pub} no snapshot"
        )
    preenchidos = sorted(
        (str(item.get("numero")) for item in omitidos),
        key=int,
    )
    preenchidos = [n for n in preenchidos if n in com_titulo_fonte]
    if preenchidos:
        diferencas.append(
            "tema(s) omitido(s) por título vazio ganharam título na fonte: "
            + ", ".join(preenchidos)
        )
    for situacao in sorted(set(situacoes_fonte) | set(situacoes_pub)):
        if situacoes_fonte[situacao] != situacoes_pub[situacao]:
            diferencas.append(
                f"{situacao}: {situacoes_fonte[situacao]} na fonte vs "
                f"{situacoes_pub[situacao]} no snapshot"
            )
    if diferencas:
        situacao = "mudou"
        detalhe = "; ".join(diferencas)
    else:
        situacao = "sem_mudanca"
        detalhe = (
            f"total e situações iguais ({total_fonte} temas); alterações de tese "
            "sem mudança de situação não são detectadas por este sinal"
        )
    return [{"alvo": "exportacao", "situacao": situacao, "detalhe": detalhe}]


def monitorar_informativo(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    fonte = config["fontes"][0]
    meta = carregar_json(publicados / config["destino"]).get("_meta") or {}
    desde = str((meta.get("source") or {}).get("lastModified") or "")
    try:
        sonda = sondar_url(fonte["url"], desde=desde or None)
    except (RuntimeError, ValueError, subprocess.CalledProcessError) as erro:
        return [{"alvo": "planilha", "situacao": "erro", "detalhe": str(erro)}]
    if sonda["http"] == 304:
        situacao = "sem_mudanca"
        detalhe = (
            f"planilha não modificada desde {desde or 'data desconhecida'}; "
            "o Informativo pausa no recesso (jan/jul) e semana vazia não é erro"
        )
    elif sonda["http"] == 200 and fonte_nao_e_mais_nova(
        sonda.get("last_modified"), desde
    ):
        situacao = "sem_mudanca"
        detalhe = (
            f"planilha modificada em {sonda.get('last_modified')}, anterior ou igual "
            f"ao snapshot de {desde}; o Informativo pausa no recesso (jan/jul)"
        )
    elif sonda["http"] == 200:
        situacao = "mudou" if desde else "indeterminado"
        detalhe = (
            "planilha modificada em "
            f"{sonda.get('last_modified') or 'data não informada'}; "
            f"snapshot local de {desde or 'data desconhecida'}"
        )
    else:
        situacao = "indeterminado"
        detalhe = f"resposta HTTP {sonda['http']}"
    return [{"alvo": "planilha", "situacao": situacao, "detalhe": detalhe}]


def monitorar_espelhos(
    config: dict[str, Any], publicados: Path, temp: Path
) -> list[dict[str, Any]]:
    meta = carregar_json(publicados / config["destino"]).get("_meta") or {}
    pacotes = (
        (meta.get("source") or {}).get("officialPublicReference") or {}
    ).get("packages") or {}
    itens: list[dict[str, Any]] = []
    for fonte in config["fontes"]:
        orgao = fonte["id"]
        try:
            baixar(fonte["url"], temp / f"{orgao}.json")
            pacote = carregar_json(temp / f"{orgao}.json").get("result") or {}
        except (RuntimeError, ValueError, subprocess.CalledProcessError) as erro:
            itens.append({"alvo": orgao, "situacao": "erro", "detalhe": str(erro)})
            continue
        atual = instante_utc(str(pacote.get("metadata_modified") or ""))
        base = instante_utc(
            str((pacotes.get(orgao) or {}).get("metadata_modified") or "")
        )
        if atual is None or base is None:
            itens.append(
                {
                    "alvo": orgao,
                    "situacao": "indeterminado",
                    "detalhe": "datas de referência ausentes no snapshot ou no CKAN",
                }
            )
        elif atual > base:
            itens.append(
                {
                    "alvo": orgao,
                    "situacao": "mudou",
                    "detalhe": (
                        f"dataset atualizado em {atual.isoformat(timespec='seconds')}; "
                        f"snapshot de {base.isoformat(timespec='seconds')}"
                    ),
                }
            )
        else:
            itens.append(
                {
                    "alvo": orgao,
                    "situacao": "sem_mudanca",
                    "detalhe": (
                        "nenhuma atualização do dataset depois do snapshot; "
                        "reenvio idêntico ainda contaria como mudança"
                    ),
                }
            )
    return itens


MONITORES_POR_ADAPTADOR = {
    "sumulas_stj_html_v1": monitorar_sumulas_stj,
    "sumulas_stf_html_v1": monitorar_sumulas_stf,
    "jt_stj_html_v1": monitorar_jt,
    "temas_stj_csv_v1": monitorar_temas,
    "temas_rg_stf_html_v1": monitorar_temas_rg,
    "informativo_stf_xlsx_v1": monitorar_informativo,
    "espelhos_stj_ckan_v1": monitorar_espelhos,
}


def monitorar_conjuntos(
    dados: dict[str, Any], ids: Iterable[str], publicados: Path
) -> dict[str, Any]:
    resultado: dict[str, Any] = {
        "verificado_em": agora_utc(),
        "conjuntos": {},
        "mudancas": 0,
        "erros": 0,
    }
    for conjunto_id in ids:
        config = dados["conjuntos"][conjunto_id]
        adaptador = config.get("adaptador")
        try:
            if adaptador == "planalto_html_v1":
                itens = monitorar_legislacao(config, publicados)
            elif adaptador in MONITORES_POR_ADAPTADOR:
                with tempfile.TemporaryDirectory() as temp:
                    itens = MONITORES_POR_ADAPTADOR[adaptador](
                        config, publicados, Path(temp)
                    )
            else:
                itens = [
                    {
                        "alvo": conjunto_id,
                        "situacao": "indeterminado",
                        "detalhe": f"adaptador sem sinal de monitoramento: {adaptador}",
                    }
                ]
        except (
            OSError,
            RuntimeError,
            ValueError,
            KeyError,
            StopIteration,
            subprocess.CalledProcessError,
        ) as erro:
            itens = [
                {"alvo": conjunto_id, "situacao": "erro", "detalhe": str(erro)}
            ]
        resultado["conjuntos"][conjunto_id] = itens
        resultado["mudancas"] += sum(
            1 for item in itens if item["situacao"] == "mudou"
        )
        resultado["erros"] += sum(
            1 for item in itens if item["situacao"] == "erro"
        )
    resultado["mudancas_detectadas"] = resultado["mudancas"] > 0
    return resultado


def situacao_do_conjunto(itens: list[dict[str, Any]]) -> str:
    """Reduz os sinais das fontes de um conjunto a uma situação única.

    A ordem é deliberada: erro domina (não se afirma conferência sobre o que não
    respondeu), depois mudança, e só então ausência de mudança.
    """
    situacoes = {item["situacao"] for item in itens}
    for candidata in ("erro", "mudou", "indeterminado"):
        if candidata in situacoes:
            return candidata
    return "sem_mudanca" if situacoes == {"sem_mudanca"} else "indeterminado"


def resultado_da_comparacao(relatorio: dict[str, Any]) -> dict[str, Any]:
    """Converte o relatório de diferenças em resultado de verificação.

    A recoleta é a conferência forte: compara o conteúdo inteiro contra a fonte, e
    não um sinal indireto. Em 29/07/2026 foi ela que achou duas teses da
    Jurisprudência em Teses com enunciado substituído (uma com o sentido invertido)
    e 51 súmulas do STF sem precedentes — tudo que o sinal barato deu como
    "sem mudança", porque a edição mais recente do índice e as contagens por estado
    não se moveram.
    """
    conjuntos: dict[str, list[dict[str, str]]] = {}
    for conjunto_id, itens in relatorio["conjuntos"].items():
        registros = []
        for item in itens:
            mudou = bool(
                item["adicionados"] or item["removidos"] or item["alterados"]
            )
            registros.append(
                {
                    "alvo": item["arquivo"],
                    "situacao": "mudou" if mudou else "sem_mudanca",
                    "detalhe": (
                        f"+{len(item['adicionados'])} "
                        f"-{len(item['removidos'])} "
                        f"~{len(item['alterados'])}"
                    ),
                }
            )
        conjuntos[conjunto_id] = registros
    return {"verificado_em": relatorio["gerado_em"], "conjuntos": conjuntos}


def registrar_verificacao(
    resultado: dict[str, Any], caminho: Path, metodo: str = "sinal"
) -> dict[str, Any]:
    """Grava em disco quando cada conjunto foi conferido contra a fonte oficial.

    Existe porque o snapshot só registra a última *mudança* promovida. Sem isto,
    uma família conferida hoje e inalterada desde junho aparece como se estivesse
    parada em junho — o dado está atualizado, mas a leitura sugere abandono.

    O merge é por conjunto, nunca substituição do arquivo: o monitor da nuvem pula
    as seis famílias que exigem rede aceita, e essas são conferidas de outro ponto.
    Se cada execução reescrevesse o registro inteiro, a última a rodar apagaria a
    conferência da outra.

    Erro de acesso não conta como conferência: preserva-se a data anterior e
    registra-se o erro à parte, para não afirmar frescor que não houve.

    `metodo` separa as duas forças de conferência, porque elas não valem o mesmo:
    "sinal" é o monitor barato (contagem, GET condicional, `last_modified`) e não vê
    alteração de enunciado; "recoleta" compara o conteúdo inteiro contra a fonte.
    Por isso `recoletado_em` é guardado à parte e nunca é sobrescrito por um sinal:
    um sinal de hoje não apaga o fato de que a conferência forte foi ontem.
    """
    anterior: dict[str, Any] = {}
    if caminho.exists():
        anterior = json.loads(caminho.read_text(encoding="utf-8"))
    conjuntos: dict[str, Any] = dict(anterior.get("conjuntos") or {})

    for conjunto_id, itens in resultado["conjuntos"].items():
        situacao = situacao_do_conjunto(itens)
        registro = dict(conjuntos.get(conjunto_id) or {})
        registro["situacao"] = situacao
        registro["fontes"] = len(itens)
        if situacao == "erro":
            registro["ultimo_erro_em"] = resultado["verificado_em"]
            registro.setdefault("conferido_em", None)
        else:
            registro["conferido_em"] = resultado["verificado_em"]
            registro["metodo"] = metodo
            if metodo == "recoleta":
                registro["recoletado_em"] = resultado["verificado_em"]
            registro.pop("ultimo_erro_em", None)
        conjuntos[conjunto_id] = registro

    saida = {
        "gerado_em": resultado["verificado_em"],
        "significado": (
            "conferido_em é a última verificação da fonte oficial que respondeu; "
            "não é a data da última mudança promovida (essa está em snapshots.json). "
            "Situação sem_mudanca com conferido_em recente significa fonte estável, "
            "não base parada. metodo=sinal é o monitor barato, que não detecta "
            "alteração de enunciado; metodo=recoleta compara o conteúdo inteiro "
            "contra a fonte, e recoletado_em guarda a última vez que isso foi feito."
        ),
        "conjuntos": dict(sorted(conjuntos.items())),
    }
    caminho.parent.mkdir(parents=True, exist_ok=True)
    caminho.write_text(
        json.dumps(saida, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return saida


def imprimir_monitoramento(resultado: dict[str, Any]) -> None:
    print(f"Verificação de fontes em {resultado['verificado_em']}")
    sem_mudanca = 0
    for conjunto_id, itens in resultado["conjuntos"].items():
        for item in itens:
            if item["situacao"] == "sem_mudanca":
                sem_mudanca += 1
                continue
            print(
                f"[{item['situacao']}] {conjunto_id}/{item['alvo']}: "
                f"{item['detalhe']}"
            )
    if sem_mudanca:
        print(
            f"[sem_mudanca] {sem_mudanca} fonte(s) sem alteração desde o "
            "snapshot (linhas omitidas; detalhe no --json)"
        )
    excluidos = resultado.get("excluidos") or []
    if excluidos:
        print(
            f"[excluido] {len(excluidos)} fonte(s) não verificadas aqui: "
            f"{', '.join(excluidos)} — cobertas por verificação própria "
            "(ver base-juridica/ATUALIZACAO.md)"
        )
    print(
        f"Total: {resultado['mudancas']} sinal(is) de mudança, "
        f"{resultado['erros']} erro(s). O sinal indica que vale preparar um "
        "candidato; a confirmação vem do relatório de diferenças."
    )


def imprimir_validacao(resultado: dict[str, list[str]]) -> bool:
    ok = True
    for conjunto, erros in resultado.items():
        if erros:
            ok = False
            print(f"{conjunto}: FALHOU")
            for erro in erros:
                print(f"  - {erro}")
        else:
            print(f"{conjunto}: OK")
    return ok


def parser_cli() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifesto", type=Path, default=MANIFESTO_PADRAO)
    parser.add_argument("--area", type=Path, default=AREA_PADRAO)
    sub = parser.add_subparsers(dest="acao", required=True)
    sub.add_parser("listar", help="lista conjuntos, adaptadores e destinos")
    for acao in ("coletar", "transformar", "validar", "comparar", "executar"):
        comando = sub.add_parser(acao)
        comando.add_argument("--execucao", required=True)
        comando.add_argument("--conjunto", default="todos")
        if acao in {"coletar", "executar"}:
            comando.add_argument(
                "--deposito",
                type=Path,
                help=(
                    "pasta com <conjunto>/manifesto.json e o arquivo baixado da fonte "
                    "oficial por outra máquina; substitui o download (BASE-057)"
                ),
            )
        if acao in {"comparar", "executar"}:
            comando.add_argument(
                "--registrar",
                action="store_true",
                help=(
                    "registra em base-juridica/verificacoes.json que estes "
                    "conjuntos foram conferidos por recoleta (conferência forte, "
                    "que enxerga alteração de enunciado)"
                ),
            )
    comando_monitorar = sub.add_parser(
        "monitorar",
        help="verifica sinais de mudança nas fontes sem preparar candidatos",
    )
    comando_monitorar.add_argument("--conjunto", default="todos")
    comando_monitorar.add_argument(
        "--excluir",
        default="",
        help=(
            "conjuntos a não verificar nesta execução, separados por vírgula; "
            "use para fontes inalcançáveis deste ponto de rede (o WAF do STJ "
            "recusa IP de nuvem) e cobertas por verificação própria"
        ),
    )
    comando_monitorar.add_argument("--json", action="store_true")
    comando_monitorar.add_argument(
        "--json-em",
        type=Path,
        default=None,
        help=(
            "grava o relatório JSON neste arquivo e mantém o texto no stdout; "
            "evita ter de monitorar duas vezes para obter os dois formatos, o que "
            "dobraria as requisições aos portais oficiais"
        ),
    )
    comando_monitorar.add_argument(
        "--registrar",
        action="store_true",
        help=(
            "grava em base-juridica/verificacoes.json quando cada conjunto foi "
            "conferido; merge por conjunto, então execuções de pontos de rede "
            "diferentes se somam em vez de se sobrescrever"
        ),
    )
    comando_promover = sub.add_parser("promover")
    comando_promover.add_argument("--execucao", required=True)
    comando_promover.add_argument("--conjunto", default="todos")
    comando_promover.add_argument("--confirmar", default="")
    comando_promover.add_argument("--aceitar-remocoes", action="store_true")
    comando_promover.add_argument(
        "--aceitar-mudanca-volumosa", action="store_true"
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = parser_cli().parse_args(argv)
    dados = manifesto(args.manifesto)
    conjuntos = dados["conjuntos"]
    if args.acao == "listar":
        for conjunto_id, config in conjuntos.items():
            adaptador = config.get("adaptador") or "pendente"
            destinos = ", ".join(arquivos_do_conjunto(config)) or ", ".join(config.get("destinos", []))
            print(f"{conjunto_id}: {adaptador} -> {destinos}")
        return 0

    ids = ids_selecionados(dados, args.conjunto)
    publicados = ROOT / dados["diretorio_publicado"]

    if args.acao == "monitorar":
        excluidos = {c.strip() for c in (args.excluir or "").split(",") if c.strip()}
        desconhecidos = sorted(excluidos - set(conjuntos))
        if desconhecidos:
            raise ValueError(
                f"--excluir com conjunto desconhecido: {', '.join(desconhecidos)}"
            )
        ids = [conjunto_id for conjunto_id in ids if conjunto_id not in excluidos]
        resultado = monitorar_conjuntos(dados, ids, publicados)
        resultado["excluidos"] = sorted(excluidos)
        if args.registrar:
            registrar_verificacao(resultado, VERIFICACOES_PADRAO)
            print(f"Registro de verificação atualizado: {VERIFICACOES_PADRAO}")
        if args.json_em:
            salvar_json(args.json_em, resultado)
        if args.json:
            print(json.dumps(resultado, ensure_ascii=False, indent=2))
        else:
            imprimir_monitoramento(resultado)
        return 0

    execucao_dir = caminho_execucao(args.area, args.execucao)
    execucao_dir.mkdir(parents=True, exist_ok=True)
    recibo = carregar_recibo(execucao_dir, dados["pipeline_version"])

    if args.acao in {"coletar", "executar"}:
        for conjunto_id in ids:
            if args.deposito:
                print(f"Importando {conjunto_id} do depósito...", flush=True)
                importar_deposito(
                    conjunto_id, conjuntos[conjunto_id], args.deposito, execucao_dir, recibo
                )
                continue
            print(f"Coletando {conjunto_id}...", flush=True)
            coletar_conjunto(conjunto_id, conjuntos[conjunto_id], execucao_dir, recibo)
    if args.acao in {"transformar", "executar"}:
        for conjunto_id in ids:
            print(f"Transformando {conjunto_id}...", flush=True)
            transformar_conjunto(
                conjunto_id, conjuntos[conjunto_id], execucao_dir, publicados, recibo
            )
    if args.acao in {"validar", "executar"}:
        resultado = validar_conjuntos(dados, ids, execucao_dir)
        if not imprimir_validacao(resultado):
            return 1
    if args.acao in {"comparar", "executar"}:
        relatorio = comparar_conjuntos(dados, ids, execucao_dir, publicados)
        for conjunto_id, itens in relatorio["conjuntos"].items():
            for item in itens:
                print(
                    f"{conjunto_id}/{item['arquivo']}: "
                    f"+{len(item['adicionados'])} -{len(item['removidos'])} "
                    f"~{len(item['alterados'])}"
                )
        if getattr(args, "registrar", False):
            registrar_verificacao(
                resultado_da_comparacao(relatorio),
                VERIFICACOES_PADRAO,
                metodo="recoleta",
            )
            print(f"Registro de verificação atualizado: {VERIFICACOES_PADRAO}")
    if args.acao == "promover":
        promover(
            dados,
            ids,
            execucao_dir,
            publicados,
            args.confirmar,
            args.aceitar_remocoes,
            args.aceitar_mudanca_volumosa,
        )
        print(f"Promoção concluída; backup em {execucao_dir / 'backup'}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as erro:
        print(f"erro: {erro}", file=sys.stderr)
        raise SystemExit(1)
