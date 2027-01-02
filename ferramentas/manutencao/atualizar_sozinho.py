#!/usr/bin/env python3
"""Atualiza a base do começo ao fim, sem ninguém no meio.

Confere as fontes; recoleta os conjuntos em que há sinal novo; promove o que mudou,
inclusive remoção e mudança em massa; regenera índices, manifesto e novidades; e,
com --publicar, grava na main. Um conjunto que falha não segura os outros.

Decisão do mantenedor em 30/12/2026: de hora em hora, sem aprovação por mudança. Para
desfazer uma promoção: `git revert <commit>`.

    python3 ferramentas/manutencao/atualizar_sozinho.py                   # tudo
    python3 ferramentas/manutencao/atualizar_sozinho.py --conjunto sumulas_stj --publicar
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import atualizar_base_juridica as base  # noqa: E402
import novidades  # noqa: E402

ROOT = base.ROOT
MANUTENCAO = ROOT / "ferramentas" / "manutencao"
ESPERA = 60  # segundos antes de insistir com a fonte que não respondeu


def data_do_sinal(item: dict[str, Any]) -> datetime | None:
    """Quando a fonte diz ter mudado: Last-Modified ou a data ISO do detalhe."""
    if item.get("last_modified"):
        try:
            return parsedate_to_datetime(item["last_modified"])
        except (TypeError, ValueError):
            return None
    achado = re.search(r"atualizado em (\d{4}-\d\d-\d\dT[\d:]+(?:\+\d\d:\d\d)?)", item["detalhe"])
    return base.instante_utc(achado.group(1)) if achado else None


def precisa_recoletar(itens: list[dict[str, Any]], recoletado_em: str | None) -> bool:
    """Sinal já coberto por recoleta posterior não baixa tudo de novo a cada rodada."""
    visto = base.instante_utc(recoletado_em or "")
    for item in itens:
        if item["situacao"] != "mudou":
            continue
        quando = data_do_sinal(item)
        if visto is None or quando is None or quando > visto:
            return True
    return False


def conferir(dados: dict[str, Any], ids: list[str], publicados: Path) -> dict[str, Any]:
    """Pergunta às fontes o que mudou; quem não respondeu ganha uma segunda chance."""
    sinais = base.monitorar_conjuntos(dados, ids, publicados)
    mudos = [c for c in ids if base.situacao_do_conjunto(sinais["conjuntos"][c]) == "erro"]
    if mudos:
        time.sleep(ESPERA)
        de_novo = base.monitorar_conjuntos(dados, mudos, publicados)
        sinais["conjuntos"].update(de_novo["conjuntos"])
    return sinais


def vale_gravar(alvos: list[str], conferido_antes: str | None, agora: datetime) -> bool:
    """Conferência sem novidade entra no histórico uma vez por dia; a hora de cada rodada fica no ramo `estado`."""
    antes = base.instante_utc(conferido_antes or "")
    return bool(alvos) or antes is None or antes.date() != agora.date()


def rodar(*argumentos: str) -> None:
    subprocess.run([sys.executable, *argumentos], cwd=ROOT, check=True)


def atualizar(conjunto: str, execucao: str, dados: dict[str, Any], publicados: Path) -> bool:
    """Recoleta um conjunto e promove se o conteúdo mudou."""
    rodar(
        str(MANUTENCAO / "atualizar_base_juridica.py"), "executar",
        "--execucao", execucao, "--conjunto", conjunto, "--registrar",
    )
    pasta = base.caminho_execucao(base.AREA_PADRAO, execucao)
    relatorio = json.loads((pasta / "relatorios" / "diferencas.json").read_text(encoding="utf-8"))
    mudou = any(
        item["adicionados"] or item["removidos"] or item["alterados"]
        for item in relatorio["conjuntos"][conjunto]
    )
    if mudou:
        base.promover(
            dados, [conjunto], pasta, publicados, "PROMOVER",
            aceitar_remocoes=True, aceitar_mudanca_volumosa=True,
        )
    return mudou


def publicar(mensagem: str) -> None:
    def git(*args: str, **kw: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.run(["git", *args], cwd=ROOT, check=kw.pop("check", True), text=True, **kw)

    git("add", "base-juridica", "ferramentas/pesquisa/vade-mecum/data")
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        print("nada a gravar")
        return
    git("commit", "-q", "-m", mensagem)
    for _ in range(4):
        if git("push", "origin", "HEAD:main", check=False).returncode == 0:
            return
        # Outra máquina gravou no meio. Só o registro de conferência pode ser trocado pelo
        # nosso, que é o mais novo. Nos demais arquivos, ficar com um lado apagaria do
        # catálogo, das novidades ou dos dados o que a outra máquina acabou de gravar.
        if git("pull", "--rebase", "origin", "main", check=False).returncode == 0:
            continue
        em_conflito = git("diff", "--name-only", "--diff-filter=U", capture_output=True).stdout.split()
        if em_conflito != ["base-juridica/verificacoes.json"]:
            git("rebase", "--abort", check=False)
            raise RuntimeError(
                "outra máquina gravou os mesmos arquivos; a próxima rodada refaz: " + ", ".join(em_conflito)
            )
        git("checkout", "--theirs", "--", *em_conflito)
        git("add", "--", *em_conflito)
        git("-c", "core.editor=true", "rebase", "--continue")
    raise RuntimeError("não consegui gravar na main depois de quatro tentativas")


def classificar_areas() -> None:
    """Dá área às novidades. Se falhar, a base segue atualizada e a validação acusa o arquivo atrasado."""
    try:
        rodar(str(MANUTENCAO / "classificar_areas.py"), "--escrever")
    except subprocess.CalledProcessError as erro:
        print(f"as áreas das novidades ficaram como estavam: {erro}", file=sys.stderr)


def depois_de_promover(antes: Path, publicados: Path, agora: datetime) -> list[dict[str, Any]]:
    """Registra o antes e o depois e regrava tudo o que deriva dos arquivos publicados."""
    def ler(pasta: Path):
        return lambda nome: novidades.carregar(pasta / nome) if (antes / nome).exists() else None

    lotes = novidades.gerar_lotes(ler(antes), ler(publicados), agora.isoformat(timespec="seconds"))
    novidades.gravar(lotes)
    rodar(str(MANUTENCAO / "gerar_indices_derivados.py"), "--escrever")
    rodar(str(MANUTENCAO / "gerar_indice_vigencia.py"), "--escrever")
    rodar(str(MANUTENCAO / "gerar_snapshots.py"), "--escrever")
    rodar(str(MANUTENCAO / "gerar_catalogo.py"), "--escrever")
    classificar_areas()
    return lotes


ADAPTADORES_SO_COM_SINAL = {"sumulas_stf_html_v1"}


def depositos_novos(
    pasta: Path, ids: list[str], registro: dict[str, Any], campo: str = "recoletado_em"
) -> dict[str, str]:
    """Conjuntos com arquivo depositado depois da última conferência registrada.

    `campo` diz qual conferência conta: a recoleta, para arquivo que traz o conjunto
    inteiro, ou `conferido_em`, para o catálogo que só dá sinal.

    O depósito já processado fica na pasta até o próximo download: sem esta
    comparação, cada rodada o processaria de novo e renovaria a conferência com um
    arquivo que ninguém baixou outra vez.
    """
    novos: dict[str, str] = {}
    for conjunto in ids:
        caminho = pasta / conjunto / "manifesto.json"
        if not caminho.exists():
            continue
        baixado = str(json.loads(caminho.read_text(encoding="utf-8")).get("baixado_em") or "")
        quando = base.instante_utc(baixado)
        visto = base.instante_utc((registro.get(conjunto) or {}).get(campo) or "")
        if quando is not None and (visto is None or quando > visto):
            novos[conjunto] = quando.isoformat(timespec="seconds")
    return novos


SEM_DEPOSITO = timedelta(days=3)


def depositos_parados(ids: list[str], registro: dict[str, Any], agora: datetime) -> dict[str, str]:
    """Conjuntos que a outra máquina deixou de mandar. Ela manda todo dia; sem isto, a parada
    dela não apareceria: o último pacote segue na caixa e a rodada sai sem falha."""
    parados: dict[str, str] = {}
    for conjunto in ids:
        visto = base.instante_utc((registro.get(conjunto) or {}).get("conferido_em") or "")
        if visto is None or agora - visto > SEM_DEPOSITO:
            desde = visto.isoformat(timespec="minutes") if visto else "nunca"
            parados[conjunto] = f"sem arquivo novo na caixa há mais de {SEM_DEPOSITO.days} dias; o último é de: {desde}"
    return parados


def atualizar_do_deposito(
    conjunto: str, execucao: str, dados: dict[str, Any], publicados: Path, pasta: Path, baixado_em: str
) -> bool:
    """Processa o arquivo que outra máquina baixou e promove se o conteúdo mudou.

    A conferência é registrada na hora do download, não na da rodada. Remoção não
    é aceita por este caminho: um arquivo antigo depositado com data nova apagaria
    da base o que entrou depois dele.
    """
    rodar(
        str(MANUTENCAO / "atualizar_base_juridica.py"), "executar",
        "--execucao", execucao, "--conjunto", conjunto, "--deposito", str(pasta),
    )
    pasta_execucao = base.caminho_execucao(base.AREA_PADRAO, execucao)
    relatorio = json.loads((pasta_execucao / "relatorios" / "diferencas.json").read_text(encoding="utf-8"))
    itens = relatorio["conjuntos"][conjunto]
    mudou = any(item["adicionados"] or item["removidos"] or item["alterados"] for item in itens)
    if mudou:
        base.promover(
            dados, [conjunto], pasta_execucao, publicados, "PROMOVER",
            aceitar_remocoes=False, aceitar_mudanca_volumosa=True,
        )
    resultado = base.resultado_da_comparacao(relatorio)
    resultado["verificado_em"] = baixado_em
    registrar_no_download(resultado, metodo="recoleta")
    return mudou


def registrar_no_download(resultado: dict[str, Any], metodo: str) -> None:
    """Registra a conferência na hora do download, sem a data do registro andar para trás."""
    gerado_antes = json.loads(base.VERIFICACOES_PADRAO.read_text(encoding="utf-8")).get("gerado_em") or ""
    registrado = base.registrar_verificacao(resultado, base.VERIFICACOES_PADRAO, metodo=metodo)
    if gerado_antes > registrado.get("gerado_em", ""):
        registrado["gerado_em"] = gerado_antes
        base.salvar_json(base.VERIFICACOES_PADRAO, registrado)


def sinal_do_deposito(
    conjunto: str, dados: dict[str, Any], publicados: Path, pasta: Path
) -> dict[str, Any]:
    """Lê o catálogo depositado das súmulas do STF e registra o sinal.

    Não promove nada e não conta como recoleta: o catálogo não traz enunciado. O que
    ele aponta — verbete novo ou com estado trocado — sai no relato, com os números.
    """
    baixado_em, itens = base.sinal_do_deposito(
        conjunto, dados["conjuntos"][conjunto], pasta, publicados
    )
    registrar_no_download(
        {"verificado_em": baixado_em, "conjuntos": {conjunto: itens}}, metodo="sinal"
    )
    return {
        "situacao": itens[0]["situacao"], "detalhe": itens[0]["detalhe"],
        "verbetes": itens[0].get("verbetes", []), "baixado_em": baixado_em,
    }


def rodada_do_deposito(args: argparse.Namespace, dados: dict[str, Any], publicados: Path, ids: list[str]) -> int:
    """A rodada dos conjuntos que a rotina não alcança na fonte (`BASE-057`)."""
    registro = json.loads(base.VERIFICACOES_PADRAO.read_text(encoding="utf-8"))["conjuntos"]
    so_sinal = [
        c for c in ids if dados["conjuntos"][c].get("adaptador") in ADAPTADORES_SO_COM_SINAL
    ]
    novos = depositos_novos(args.deposito, [c for c in ids if c not in so_sinal], registro)
    catalogos = depositos_novos(args.deposito, so_sinal, registro, campo="conferido_em")
    print(f"depósitos novos: {', '.join([*novos, *catalogos]) or 'nenhum'}", flush=True)
    sinais: dict[str, dict[str, Any]] = {}
    agora = datetime.now(timezone.utc)
    promovidos: list[str] = []
    falhas: dict[str, str] = {}
    lotes: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory() as temp:
        antes = Path(temp)
        for arquivo in {a for c, a, _ in novidades.arquivos_por_conjunto() if c in novos}:
            shutil.copy2(publicados / arquivo, antes / arquivo)
        for conjunto, baixado_em in novos.items():
            execucao = f"deposito-{agora:%Y%m%dT%H%M%S}-{conjunto}"
            try:
                if atualizar_do_deposito(conjunto, execucao, dados, publicados, args.deposito, baixado_em):
                    promovidos.append(conjunto)
            except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as erro:
                falhas[conjunto] = str(erro)
                print(f"{conjunto}: o depósito não entrou: {erro}", file=sys.stderr)
        if promovidos:
            lotes = depois_de_promover(antes, publicados, agora)
    falhas |= depositos_parados([c for c in ids if c not in novos and c not in catalogos], registro, agora)
    for conjunto in catalogos:
        try:
            sinais[conjunto] = sinal_do_deposito(conjunto, dados, publicados, args.deposito)
            print(f"{conjunto}: {sinais[conjunto]['situacao']} — {sinais[conjunto]['detalhe']}")
        except (OSError, ValueError, KeyError, TypeError, RuntimeError) as erro:
            falhas[conjunto] = str(erro)
            print(f"{conjunto}: o depósito não entrou: {erro}", file=sys.stderr)

    print(f"promovidos: {', '.join(promovidos) or 'nenhum'}; falhas: {json.dumps(falhas, ensure_ascii=False)}")
    horas = {**novos, **catalogos}
    conferidos = [c for c in horas if c not in falhas]
    if args.publicar and conferidos:
        publicar(mensagem_do_commit(lotes, promovidos, falhas))
        for conjunto in conferidos:
            publicar_hora([conjunto], {}, horas[conjunto])
    # Por último, como em main().
    if args.relato:
        args.relato.write_text(
            json.dumps({"promovidos": promovidos, "falhas": falhas, "sinais": sinais}, ensure_ascii=False),
            encoding="utf-8",
        )
    return 0


def marcar(anterior: dict[str, Any], ids: list[str], falhas: dict[str, str], quando: str) -> dict[str, Any]:
    """A hora da última conferência de cada conjunto; quem não respondeu mantém a que tinha."""
    conjuntos = dict(anterior.get("conjuntos") or {})
    conjuntos.update({c: quando for c in ids if c not in falhas})
    return {
        "significado": "Quando a rotina conferiu cada conjunto na fonte oficial pela última vez, com ou sem mudança.",
        "conferido_em": max(conjuntos.values(), default=None),
        "conjuntos": dict(sorted(conjuntos.items())),
        "sem_resposta": sorted((set(anterior.get("sem_resposta") or []) - set(ids)) | set(falhas)),
    }


def publicar_hora(ids: list[str], falhas: dict[str, str], quando: str) -> None:
    """Grava `conferencia.json` no ramo `estado`, de um commit só, para não encher a main."""
    def git(*args: str, **kw: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.run(["git", *args], cwd=ROOT, text=True, capture_output=True, **kw)

    for _ in range(4):
        existe = git("fetch", "--depth", "1", "origin", "+estado:refs/remotes/origin/estado").returncode == 0
        ponta = git("rev-parse", "origin/estado").stdout.strip() if existe else ""
        anterior = json.loads(git("show", "origin/estado:conferencia.json").stdout) if existe else {}
        texto = json.dumps(marcar(anterior, ids, falhas, quando), ensure_ascii=False, indent=2) + "\n"
        blob = git("hash-object", "-w", "--stdin", input=texto, check=True).stdout.strip()
        arvore = git("mktree", input=f"100644 blob {blob}\tconferencia.json\n", check=True).stdout.strip()
        commit = git("commit-tree", arvore, "-m", f"conferência de {quando}", check=True).stdout.strip()
        envio = git("push", f"--force-with-lease=estado:{ponta}", "origin", f"{commit}:refs/heads/estado")
        if envio.returncode == 0:
            return
    print(f"não gravei a hora da conferência: {envio.stderr.strip()}", file=sys.stderr)


def mensagem_do_commit(lotes: list[dict[str, Any]], promovidos: list[str], falhas: dict[str, str]) -> str:
    if lotes:
        nomes = [lote["nome"] for lote in lotes]
        titulo = "base: " + ", ".join(nomes[:3]) + (f" e mais {len(nomes) - 3}" if len(nomes) > 3 else "")
    elif promovidos:
        titulo = "base: atualiza " + ", ".join(promovidos)
    else:
        titulo = "chore(base): registra a conferência das fontes"
    linhas = [titulo, ""]
    for lote in lotes:
        linhas.append(
            f"- {lote['nome']}: {lote['incluidos']} incluído(s), {lote['alterados']} "
            f"alterado(s), {lote['retirados']} retirado(s)"
        )
    linhas += [f"- sem resposta nesta rodada: {c}" for c in falhas]
    linhas += ["", "Gravado por ferramentas/manutencao/atualizar_sozinho.py. O antes e o depois",
               "de cada mudança estão em base-juridica/novidades.json."]
    return "\n".join(linhas)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--conjunto", default="todos")
    parser.add_argument("--excluir", default="")
    parser.add_argument("--recoletar", action="store_true", help="recoleta mesmo sem sinal")
    parser.add_argument("--publicar", action="store_true", help="grava e envia para a main")
    parser.add_argument("--relato", type=Path, help="JSON com o que entrou e o que não respondeu")
    parser.add_argument(
        "--deposito", type=Path,
        help="pasta com os arquivos que outra máquina baixou da fonte oficial; processa só o que chegou depois da última recoleta",
    )
    args = parser.parse_args()

    dados = base.manifesto(base.MANIFESTO_PADRAO)
    publicados = ROOT / dados["diretorio_publicado"]
    fora = {c.strip() for c in args.excluir.split(",") if c.strip()}
    ids = [c for c in base.ids_selecionados(dados, args.conjunto) if c not in fora]
    if args.deposito:
        return rodada_do_deposito(args, dados, publicados, ids)

    registro = json.loads(base.VERIFICACOES_PADRAO.read_text(encoding="utf-8"))["conjuntos"]
    conferido_antes = min((registro.get(c) or {}).get("conferido_em") or "" for c in ids)
    sinais = conferir(dados, ids, publicados)
    base.imprimir_monitoramento(sinais)
    alvos = [
        c for c in ids
        if args.recoletar
        or precisa_recoletar(sinais["conjuntos"][c], (registro.get(c) or {}).get("recoletado_em"))
    ]
    # Sinal já coberto por recoleta conta como conferido e sem mudança.
    for conjunto in set(ids) - set(alvos):
        for item in sinais["conjuntos"][conjunto]:
            if item["situacao"] == "mudou":
                item["situacao"] = "sem_mudanca"
    base.registrar_verificacao(sinais, base.VERIFICACOES_PADRAO)
    # Os acórdãos são centenas de arquivos: vão por último para não atrasar o resto.
    alvos.sort(key=lambda c: c == "espelhos_stj")
    print(f"a recoletar: {', '.join(alvos) or 'nada'}", flush=True)

    agora = datetime.now(timezone.utc)
    promovidos: list[str] = []
    falhas = {
        c: itens[0]["detalhe"] for c, itens in sinais["conjuntos"].items()
        if base.situacao_do_conjunto(itens) == "erro"
    }
    with tempfile.TemporaryDirectory() as temp:
        antes = Path(temp)
        for arquivo in {a for c, a, _ in novidades.arquivos_por_conjunto() if c in alvos}:
            shutil.copy2(publicados / arquivo, antes / arquivo)
        for tentativa in (1, 2):
            pendentes = alvos if tentativa == 1 else [c for c in alvos if c in falhas]
            if tentativa == 2 and pendentes:
                time.sleep(ESPERA)
            for conjunto in pendentes:
                execucao = f"auto-{agora:%Y%m%dT%H%M%S}-{conjunto}-{tentativa}"
                try:
                    if atualizar(conjunto, execucao, dados, publicados):
                        promovidos.append(conjunto)
                    falhas.pop(conjunto, None)
                except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as erro:
                    falhas[conjunto] = str(erro)
                    print(f"{conjunto}: falhou na tentativa {tentativa}: {erro}", file=sys.stderr)
        lotes = depois_de_promover(antes, publicados, agora) if promovidos else []

    print(f"promovidos: {', '.join(promovidos) or 'nenhum'}; falhas: {json.dumps(falhas, ensure_ascii=False)}")
    if args.publicar and vale_gravar(alvos, conferido_antes, agora):
        publicar(mensagem_do_commit(lotes, promovidos, falhas))
    if args.publicar:
        publicar_hora(ids, falhas, agora.isoformat(timespec="seconds"))
    # Por último: se a gravação cair, a rotina vê que falta o relato e acusa.
    if args.relato:
        args.relato.write_text(
            json.dumps({"promovidos": promovidos, "falhas": falhas}, ensure_ascii=False), encoding="utf-8"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
