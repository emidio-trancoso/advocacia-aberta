#!/usr/bin/env python3
"""O pacote que outra máquina envia: conferência, recebimento e busca.

O pacote é um .tar.gz com `manifesto.json`, `manifesto.json.sig` e os arquivos que o
manifesto lista. A assinatura é a do ssh-keygen (`-Y sign -n deposito-advocacia-aberta`),
e as chaves públicas aceitas ficam em `implantacao/chaves-de-deposito`. Quem recebe e quem
processa fazem a mesma conferência: a máquina no meio do caminho não decide nada.

    python3 pacote_de_deposito.py servir --pasta /var/lib/deposito --porta 8090
    python3 pacote_de_deposito.py buscar --de https://mcp.advocaciaaberta.org/deposito --para <pasta>
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import threading
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from typing import Any

CHAVES = Path(__file__).resolve().parents[2] / "implantacao" / "chaves-de-deposito"
ASSUNTO = "deposito-advocacia-aberta"
CONJUNTOS = ("informativo_stf", "temas_rg_stf", "sumulas_stj", "sumulas_stf", "sumulas_vinculantes", "resumos")
LIMITE = 20 * 1024 * 1024
LIMITE_ABERTO = 48 * 1024 * 1024
NOME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")


class Recusado(ValueError):
    """O pacote não entra, e o motivo pode ser dito a quem enviou."""


def abrir(pacote: bytes) -> dict[str, bytes]:
    if len(pacote) > LIMITE:
        raise Recusado("pacote maior que 20 MB")
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(pacote)) as fluxo:
            aberto = fluxo.read(LIMITE_ABERTO + 1)
        if len(aberto) > LIMITE_ABERTO:
            raise Recusado("pacote maior que 48 MB depois de aberto")
        arquivos = {}
        with tarfile.open(fileobj=io.BytesIO(aberto), mode="r:") as tar:
            for membro in tar:
                nome = membro.name.removeprefix("./")
                if membro.isdir():
                    continue
                if not membro.isfile() or not NOME.fullmatch(nome) or nome in arquivos:
                    raise Recusado(f"nome ou tipo de arquivo não aceito: {membro.name[:80]!r}")
                arquivos[nome] = tar.extractfile(membro).read()
    except (OSError, EOFError, tarfile.TarError) as erro:
        raise Recusado("o corpo não é um .tar.gz legível") from erro
    return arquivos


def assinatura_confere(manifesto: bytes, assinatura: bytes, chaves: Path) -> bool:
    with tempfile.NamedTemporaryFile() as arquivo:
        arquivo.write(assinatura)
        arquivo.flush()
        return subprocess.run(
            ["ssh-keygen", "-Y", "verify", "-f", str(chaves), "-I", "muse", "-n", ASSUNTO, "-s", arquivo.name],
            input=manifesto, capture_output=True, timeout=20, check=False,
        ).returncode == 0


def conferir(pacote: bytes, conjunto: str, chaves: Path = CHAVES) -> tuple[dict[str, Any], dict[str, bytes]]:
    """Devolve o manifesto e os arquivos; `Recusado` diz por que o pacote não serve."""
    arquivos = abrir(pacote)
    bruto = arquivos.pop("manifesto.json", None)
    assinatura = arquivos.pop("manifesto.json.sig", None)
    if bruto is None or assinatura is None:
        raise Recusado("faltam manifesto.json ou manifesto.json.sig")
    if not assinatura_confere(bruto, assinatura, chaves):
        raise Recusado("a assinatura do manifesto não confere")
    try:
        manifesto = json.loads(bruto)
        listados = {a["nome"]: (a["bytes"], a["sha256"]) for a in manifesto["arquivos"]}
        baixado = datetime.fromisoformat(manifesto["baixado_em"].replace("Z", "+00:00"))
    except (ValueError, KeyError, TypeError, AttributeError) as erro:
        raise Recusado("manifesto.json fora do formato") from erro
    if baixado.tzinfo is None or baixado > datetime.now(timezone.utc) + timedelta(minutes=10):
        raise Recusado("baixado_em precisa ter fuso e não pode estar no futuro")
    if conjunto not in CONJUNTOS or manifesto.get("conjunto") != conjunto:
        raise Recusado("o conjunto do manifesto não é o do endereço")
    if listados != {n: (len(c), hashlib.sha256(c).hexdigest()) for n, c in arquivos.items()}:
        raise Recusado("nome, tamanho ou SHA-256 dos arquivos não bate com o manifesto")
    return {**manifesto, "baixado_em": baixado.isoformat()}, {"manifesto.json": bruto, **arquivos}


def guardar(pacote: bytes, conjunto: str, pasta: Path, chaves: Path = CHAVES) -> dict[str, Any]:
    manifesto, _ = conferir(pacote, conjunto, chaves)
    destino = pasta / f"{conjunto}.tar.gz"
    if destino.exists():
        try:
            anterior, _ = conferir(destino.read_bytes(), conjunto, chaves)
        except Recusado:
            # Assinado por uma chave que já foi trocada: o pacote novo toma o lugar.
            anterior = {"baixado_em": "1970-01-01T00:00:00+00:00"}
        if datetime.fromisoformat(manifesto["baixado_em"]) <= datetime.fromisoformat(anterior["baixado_em"]):
            raise Recusado("já há um pacote igual ou mais novo")
    parcial = destino.with_suffix(".parcial")
    parcial.write_bytes(pacote)
    os.replace(parcial, destino)
    return manifesto


class Servidor(ThreadingHTTPServer):
    def server_bind(self) -> None:
        # O servidor padrão consulta o DNS para saber o próprio nome, e aqui a rede é bloqueada: eram 30 s parado.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def atendente(pasta: Path, chaves: Path) -> type[BaseHTTPRequestHandler]:
    vez = threading.Lock()

    class Atendente(BaseHTTPRequestHandler):
        timeout = 60

        def responder(self, codigo: int, corpo: bytes, tipo: str = "application/json") -> None:
            self.send_response(codigo)
            self.send_header("Content-Type", tipo)
            self.send_header("Content-Length", str(len(corpo)))
            self.end_headers()
            self.wfile.write(corpo)

        def dizer(self, codigo: int, **campos: Any) -> None:
            self.responder(codigo, json.dumps(campos, ensure_ascii=False).encode() + b"\n")

        def conjunto(self) -> str | None:
            achado = re.fullmatch(r"/deposito/([a-z_]+)", self.path)
            return achado.group(1) if achado and achado.group(1) in CONJUNTOS else None

        def do_GET(self) -> None:
            conjunto = self.conjunto()
            caminho = pasta / f"{conjunto}.tar.gz"
            if conjunto is None or not caminho.exists():
                return self.dizer(404, erro="nada depositado aqui")
            self.responder(200, caminho.read_bytes(), "application/gzip")

        def do_POST(self) -> None:
            self.close_connection = True
            conjunto = self.conjunto()
            if conjunto is None:
                return self.dizer(404, erro=f"conjunto desconhecido; aceitos: {', '.join(CONJUNTOS)}")
            tamanho = self.headers.get("Content-Length") or ""
            if not tamanho.isdigit() or not 0 < int(tamanho) <= LIMITE:
                return self.dizer(413, erro="informe Content-Length de até 20 MB")
            pacote = self.rfile.read(int(tamanho))
            try:
                with vez:
                    manifesto = guardar(pacote, conjunto, pasta, chaves)
            except Recusado as erro:
                return self.dizer(422, erro=str(erro))
            self.dizer(201, recebido=conjunto, baixado_em=manifesto["baixado_em"], arquivos=manifesto["arquivos"])

    return Atendente


def buscar(de: str, para: Path, chaves: Path = CHAVES) -> tuple[list[str], dict[str, str]]:
    """Traz para `para/<conjunto>/` o que está depositado e diz o que não veio, e por quê."""
    trazidos: list[str] = []
    falhas: dict[str, str] = {}
    for conjunto in CONJUNTOS:
        try:
            with urllib.request.urlopen(f"{de}/{conjunto}", timeout=120) as resposta:
                _, arquivos = conferir(resposta.read(LIMITE + 1), conjunto, chaves)
        except (OSError, Recusado) as erro:
            if isinstance(erro, urllib.error.HTTPError) and erro.code == 404:
                print(f"{conjunto}: nada depositado")
            else:
                falhas[f"caixa de entrada, {conjunto}"] = str(erro)
                print(f"{conjunto}: não veio: {erro}", file=sys.stderr)
            continue
        (para / conjunto).mkdir(parents=True, exist_ok=True)
        for nome, conteudo in arquivos.items():
            (para / conjunto / nome).write_bytes(conteudo)
        trazidos.append(conjunto)
        print(f"{conjunto}: conferido")
    return trazidos, falhas


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    acoes = parser.add_subparsers(dest="acao", required=True)
    servir = acoes.add_parser("servir")
    servir.add_argument("--pasta", type=Path, required=True)
    servir.add_argument("--porta", type=int, default=8090)
    trazer = acoes.add_parser("buscar")
    trazer.add_argument("--de", required=True)
    trazer.add_argument("--para", type=Path, required=True)
    trazer.add_argument("--relato", type=Path)
    args = parser.parse_args()
    if args.acao == "buscar":
        _, falhas = buscar(args.de, args.para)
        if args.relato:
            args.relato.write_text(json.dumps({"promovidos": [], "falhas": falhas}, ensure_ascii=False), encoding="utf-8")
    else:
        Servidor(("127.0.0.1", args.porta), atendente(args.pasta, CHAVES)).serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
