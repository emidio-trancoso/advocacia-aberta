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


if __name__ == "__main__":
    unittest.main()
