"""O bruto que outra máquina baixou só entra depois de conferido.

O STF recusa o coletor e oferece os arquivos no navegador (`BASE-057`). Quem baixa
deposita o arquivo e um manifesto; estes testes guardam o que o pipeline recusa.
"""

from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import atualizar_base_juridica as base  # noqa: E402

AGORA = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
URL = "https://www.stf.jus.br/arquivo/cms/informativoSTF/anexo/Informativo_Dados/Dados_InformativosSTF.xlsx"
CONFIG = {
    "adaptador": "informativo_stf_xlsx_v1",
    "fontes": [{"id": "planilha", "url": URL, "arquivo_bruto": "Dados_InformativosSTF.xlsx"}],
}
PLANILHA = b"PK\x03\x04" + b"conteudo da planilha" * 10


class ImportarDeposito(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        raiz = Path(self.tmp.name)
        self.deposito = raiz / "deposito"
        self.execucao = raiz / "execucao"
        self.execucao.mkdir()
        self.recibo = {"pipeline_version": "t", "iniciada_em": "x", "conjuntos": {}}

    def depositar(self, conteudo: bytes = PLANILHA, horas: float = 2, **troca) -> None:
        pasta = self.deposito / "informativo_stf"
        pasta.mkdir(parents=True, exist_ok=True)
        (pasta / "Dados_InformativosSTF.xlsx").write_bytes(conteudo)
        manifesto = {
            "conjunto": "informativo_stf",
            "baixado_em": (AGORA - timedelta(hours=horas)).isoformat(),
            "url_oficial": URL,
            "como": "navegador, rotina diária",
            "arquivos": [
                {"nome": "Dados_InformativosSTF.xlsx", "bytes": len(conteudo), "sha256": hashlib.sha256(conteudo).hexdigest()}
            ],
        }
        manifesto.update(troca)
        (pasta / "manifesto.json").write_text(json.dumps(manifesto), encoding="utf-8")

    def importar(self, config: dict = CONFIG) -> None:
        base.importar_deposito("informativo_stf", config, self.deposito, self.execucao, self.recibo, AGORA)

    def test_deposito_conferido_vira_bruto_com_a_data_do_download(self) -> None:
        self.depositar()
        self.importar()
        destino = self.execucao / "bruto" / "informativo_stf" / "Dados_InformativosSTF.xlsx"
        self.assertEqual(destino.read_bytes(), PLANILHA)
        registro = self.recibo["conjuntos"]["informativo_stf"]
        self.assertEqual(registro["coleta_concluida_em"], "2026-12-31T10:00:00+00:00")
        baixado = registro["downloads"][0]
        self.assertEqual(baixado["url"], URL)
        self.assertEqual(baixado["coletado_em"], "2026-12-31T10:00:00+00:00")
        self.assertEqual(baixado["deposito"]["importado_em"], "2026-12-31T12:00:00+00:00")
        self.assertTrue((self.execucao / "execucao.json").exists())

    def test_deposito_vencido_e_recusado(self) -> None:
        self.depositar(horas=49)
        with self.assertRaisesRegex(RuntimeError, "vencido"):
            self.importar()
        self.assertEqual(self.recibo["conjuntos"], {})

    def test_data_no_futuro_e_recusada(self) -> None:
        self.depositar(horas=-5)
        with self.assertRaisesRegex(RuntimeError, "futuro"):
            self.importar()

    def test_data_sem_fuso_e_recusada(self) -> None:
        self.depositar(baixado_em="2026-12-31T10:00:00")
        with self.assertRaisesRegex(RuntimeError, "fuso"):
            self.importar()

    def test_arquivo_trocado_depois_do_manifesto_e_recusado(self) -> None:
        self.depositar()
        (self.deposito / "informativo_stf" / "Dados_InformativosSTF.xlsx").write_bytes(PLANILHA + b"x")
        with self.assertRaisesRegex(RuntimeError, "difere"):
            self.importar()

    def test_pagina_de_erro_com_nome_de_planilha_e_recusada(self) -> None:
        self.depositar(conteudo=b"<html><body>403 Forbidden</body></html>")
        with self.assertRaisesRegex(RuntimeError, "não começa como"):
            self.importar()

    def test_endereco_que_nao_e_o_da_fonte_e_recusado(self) -> None:
        self.depositar(url_oficial="https://exemplo.org/planilha.xlsx")
        with self.assertRaisesRegex(RuntimeError, "endereço oficial"):
            self.importar()

    def test_manifesto_de_outro_conjunto_e_recusado(self) -> None:
        self.depositar(conjunto="temas_rg_stf")
        with self.assertRaisesRegex(RuntimeError, "manifesto é de"):
            self.importar()

    def test_arquivo_a_mais_ou_a_menos_e_recusado(self) -> None:
        self.depositar(arquivos=[{"nome": "../fora.xlsx", "bytes": 1, "sha256": "0"}])
        with self.assertRaisesRegex(RuntimeError, "a fonte pede"):
            self.importar()

    def test_sem_manifesto_e_erro(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "não há manifesto"):
            self.importar()

    def test_conjunto_de_uma_pagina_por_registro_nao_entra_por_deposito(self) -> None:
        self.depositar()
        with self.assertRaisesRegex(RuntimeError, "uma página por registro"):
            self.importar({**CONFIG, "adaptador": "sumulas_stf_html_v1"})

    def test_os_conjuntos_de_arquivo_unico_do_stf_aceitam_deposito(self) -> None:
        conjuntos = base.manifesto(base.MANIFESTO_PADRAO)["conjuntos"]
        for conjunto in ("temas_rg_stf", "informativo_stf"):
            self.assertNotIn(conjuntos[conjunto]["adaptador"], base.ADAPTADORES_COM_PAGINAS)
            self.assertEqual(len(conjuntos[conjunto]["fontes"]), 1)


URL_SUMULAS = "https://portal.stf.jus.br/jurisprudencia/sumariosumulas.asp?base=30"
CONFIG_SUMULAS = {
    "adaptador": "sumulas_stf_html_v1",
    "chave_colecao": "sumulas",
    "destino": "sumulas_stf.json",
    "fontes": [{"id": "catalogo", "url": URL_SUMULAS, "arquivo_bruto": "catalogo.html"}],
}


def catalogo(*rotulos: str) -> bytes:
    itens = "".join(
        f'<div class="sumula-item"><a href="sumariosumulas.asp?base=30&sumula={100 + i}">{r}</a></div>'
        for i, r in enumerate(rotulos)
    )
    return f"<!DOCTYPE html><html><body>{itens}</body></html>".encode()


class SinalDoDeposito(unittest.TestCase):
    """O catálogo depositado das súmulas do STF dá sinal; nunca vira bruto."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        raiz = Path(self.tmp.name)
        self.deposito = raiz / "deposito"
        self.publicados = raiz / "publicados"
        self.publicados.mkdir()
        (self.publicados / "sumulas_stf.json").write_text(
            json.dumps({"sumulas": {"1": {"status": "ativa"}, "2": {"status": "cancelada"}}}), encoding="utf-8"
        )

    def depositar(self, conteudo: bytes, horas: float = 2, nome: str = "catalogo.html") -> None:
        pasta = self.deposito / "sumulas_stf"
        pasta.mkdir(parents=True, exist_ok=True)
        (pasta / nome).write_bytes(conteudo)
        (pasta / "manifesto.json").write_text(
            json.dumps({
                "conjunto": "sumulas_stf",
                "baixado_em": (AGORA - timedelta(hours=horas)).isoformat(),
                "url_oficial": URL_SUMULAS,
                "como": "navegador, rotina diária",
                "arquivos": [{"nome": nome, "bytes": len(conteudo), "sha256": hashlib.sha256(conteudo).hexdigest()}],
            }),
            encoding="utf-8",
        )

    def sinal(self, config: dict = CONFIG_SUMULAS):
        return base.sinal_do_deposito("sumulas_stf", config, self.deposito, self.publicados, AGORA)

    def test_catalogo_igual_a_base_e_sem_mudanca_na_hora_do_download(self) -> None:
        self.depositar(catalogo("Súmula 1", "Súmula 2 cancelada"))
        quando, itens = self.sinal()
        self.assertEqual(quando, "2026-12-31T10:00:00+00:00")
        self.assertEqual((itens[0]["situacao"], itens[0]["verbetes"]), ("sem_mudanca", []))

    def test_verbete_novo_e_apontado_pelo_numero(self) -> None:
        self.depositar(catalogo("Súmula 1", "Súmula 2 cancelada", "Súmula 3"))
        _, itens = self.sinal()
        self.assertEqual((itens[0]["situacao"], itens[0]["verbetes"]), ("mudou", ["3"]))

    def test_troca_de_estado_com_contagens_iguais_e_vista(self) -> None:
        self.depositar(catalogo("Súmula 1 cancelada", "Súmula 2"))
        _, itens = self.sinal()
        self.assertEqual((itens[0]["situacao"], itens[0]["verbetes"]), ("mudou", ["1", "2"]))

    def test_indice_copiado_como_texto_da_o_mesmo_sinal(self) -> None:
        for texto, esperado in (
            ("Aplicação das Súmulas no STF\nSúmula 1\tSúmula 2 (cancelada)\n", ("sem_mudanca", [])),
            ("Súmula 1\nSúmula 2\n(cancelada)\nSúmula 3\nPraça dos Três Poderes", ("mudou", ["3"])),
            ("Súmula 1 - superada\nSúmula 2 cancelada", ("mudou", ["1"])),
        ):
            self.depositar(texto.encode(), nome="catalogo.txt")
            _, itens = self.sinal()
            self.assertEqual((itens[0]["situacao"], itens[0]["verbetes"]), esperado)
        self.depositar(b"Acesso negado", nome="catalogo.txt")
        with self.assertRaisesRegex(RuntimeError, "não contém súmulas"):
            self.sinal()

    def test_indice_em_texto_das_vinculantes(self) -> None:
        itens = base.extrair_catalogo_stf_em_texto("Súmulas Vinculantes\nSúmula Vinculante 1\nSúmula Vinculante 30 (suspensa)", True)
        self.assertEqual(itens, [{"numero": 1, "status": "aprovada"}, {"numero": 30, "status": "suspensa"}])

    def test_catalogo_vencido_nao_da_sinal(self) -> None:
        self.depositar(catalogo("Súmula 1", "Súmula 2 cancelada"), horas=72)
        with self.assertRaisesRegex(RuntimeError, "vencido"):
            self.sinal()

    def test_pagina_sem_sumula_e_recusada(self) -> None:
        self.depositar(b"<html><body>Acesso negado</body></html>")
        with self.assertRaisesRegex(RuntimeError, "não contém súmulas"):
            self.sinal()

    def test_manifesto_sem_lista_de_arquivos_e_recusado_sem_derrubar(self) -> None:
        self.depositar(catalogo("Súmula 1"))
        caminho = self.deposito / "sumulas_stf" / "manifesto.json"
        manifesto = json.loads(caminho.read_text(encoding="utf-8"))
        for ruim in (None, "catalogo.html", ["catalogo.html"]):
            manifesto["arquivos"] = ruim
            caminho.write_text(json.dumps(manifesto), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "lista de arquivos"):
                self.sinal()

    def test_conjunto_de_arquivo_unico_nao_tem_sinal_por_deposito(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "não há sinal"):
            self.sinal(CONFIG)

    def test_catalogo_nao_entra_como_bruto(self) -> None:
        self.depositar(catalogo("Súmula 1"))
        with self.assertRaisesRegex(RuntimeError, "não entra por depósito"):
            base.importar_deposito("sumulas_stf", CONFIG_SUMULAS, self.deposito, self.deposito, {"conjuntos": {}}, AGORA)


class DepositoDasTeses(unittest.TestCase):
    """As teses do STJ chegam com o índice e uma página por edição que ele anuncia."""

    INDICE = "https://processo.stj.jus.br/SCON/jt/jt.jsp"
    CONFIG = {
        "adaptador": "jt_stj_html_v1",
        "fontes": [{"id": "indice", "url": INDICE, "arquivo_bruto": "indice.html"}],
    }

    def importar(self, edicoes: list[int]) -> tuple[Path, dict]:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        raiz = Path(tmp.name)
        pasta = raiz / "deposito" / "jurisprudencia_teses_stj"
        pasta.mkdir(parents=True)
        conteudos = {"indice.html": b'<div class="numeroSumula">2</div><div class="numeroSumula">1</div>'}
        conteudos |= {f"edicao-{n}.html": f"<p>{n}</p>".encode() for n in edicoes}
        for nome, conteudo in conteudos.items():
            (pasta / nome).write_bytes(conteudo)
        (pasta / "manifesto.json").write_text(json.dumps({
            "conjunto": "jurisprudencia_teses_stj",
            "baixado_em": "2026-12-31T10:00:00Z",
            "url_oficial": self.INDICE,
            "como": "coletor do projeto, rotina do Muse",
            "arquivos": [
                {"nome": n, "bytes": len(c), "sha256": hashlib.sha256(c).hexdigest()} for n, c in conteudos.items()
            ],
        }), encoding="utf-8")
        recibo = {"conjuntos": {}}
        (raiz / "execucao").mkdir()
        base.importar_deposito(
            "jurisprudencia_teses_stj", self.CONFIG, raiz / "deposito", raiz / "execucao", recibo, AGORA
        )
        return raiz / "execucao" / "bruto" / "jurisprudencia_teses_stj", recibo

    def test_as_edicoes_vao_para_onde_a_coleta_as_poria(self) -> None:
        bruto, recibo = self.importar([1, 2])
        self.assertEqual((bruto / "edicoes" / "2.html").read_bytes(), b"<p>2</p>")
        urls = [d["url"] for d in recibo["conjuntos"]["jurisprudencia_teses_stj"]["downloads"]]
        self.assertEqual(urls, [self.INDICE, base.url_da_edicao(1), base.url_da_edicao(2)])

    def test_edicao_faltando_recusa_o_deposito(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "a fonte pede"):
            self.importar([1])


if __name__ == "__main__":
    unittest.main()
