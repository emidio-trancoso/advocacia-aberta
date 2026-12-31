"""O catálogo da base não pode descrever uma base que já mudou.

Em 30/12/2026 o CATALOGO.md ainda trazia as contagens de julho (23.092 dispositivos,
11.133 acórdãos) com a base em 23.123 e 15.797: a base se atualizava sozinha e a
descrição era escrita à mão. As tabelas passaram a ser geradas; estes testes guardam
a troca dos blocos e a correspondência com os arquivos publicados.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import gerar_catalogo  # noqa: E402


class AplicarBlocos(unittest.TestCase):
    TEXTO = "antes\n<!-- gerado:a -->\nvelho\n<!-- /gerado:a -->\nmeio\n<!-- gerado:b -->\n<!-- /gerado:b -->\nfim\n"

    def test_troca_so_o_miolo_dos_blocos(self) -> None:
        saida = gerar_catalogo.aplicar(self.TEXTO, {"a": "novo\n", "b": "outro\n"})
        self.assertEqual(
            saida,
            "antes\n<!-- gerado:a -->\nnovo\n<!-- /gerado:a -->\nmeio\n<!-- gerado:b -->\noutro\n<!-- /gerado:b -->\nfim\n",
        )

    def test_aplicar_duas_vezes_nao_muda_nada(self) -> None:
        uma = gerar_catalogo.aplicar(self.TEXTO, {"a": "novo\n", "b": "outro\n"})
        self.assertEqual(gerar_catalogo.aplicar(uma, {"a": "novo\n", "b": "outro\n"}), uma)

    def test_bloco_sem_marcador_e_erro(self) -> None:
        with self.assertRaisesRegex(ValueError, "sem marcador"):
            gerar_catalogo.aplicar(self.TEXTO, {"a": "x\n", "b": "y\n", "c": "z\n"})

    def test_marcador_desconhecido_e_erro(self) -> None:
        with self.assertRaisesRegex(ValueError, "desconhecido"):
            gerar_catalogo.aplicar(self.TEXTO, {"a": "x\n"})


class CatalogoPublicado(unittest.TestCase):
    def test_o_catalogo_corresponde_a_base(self) -> None:
        atual = gerar_catalogo.CATALOGO.read_text(encoding="utf-8")
        self.assertEqual(
            gerar_catalogo.aplicar(atual, gerar_catalogo.blocos()),
            atual,
            "CATALOGO.md difere da base publicada; rode gerar_catalogo.py --escrever.",
        )

    def test_a_contagem_de_legislacao_e_a_soma_dos_arquivos(self) -> None:
        import json

        total = sum(
            len(json.loads(caminho.read_text(encoding="utf-8"))["artigos"])
            for caminho in gerar_catalogo.DATA.glob("lei_*.json")
        )
        self.assertIn(f"{gerar_catalogo.milhar(total)} registros", gerar_catalogo.blocos()["visao-geral"])


if __name__ == "__main__":
    unittest.main()
