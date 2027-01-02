from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import resumir_novidades as resumir  # noqa: E402


class ResumirTest(unittest.TestCase):
    def test_uma_lei_que_muda_dois_diplomas_vira_um_grupo(self):
        def lote(nome, arquivo, artigo, quando):
            return {"nome": nome, "arquivo": arquivo, "promovido_em": quando,
                    "itens": [{"id": artigo, "normas": ["Lei nº 1, de 2026"]}, {"id": "9"}]}

        grupos = resumir.mudancas_por_norma([
            lote("CLT", "lei_clt.json", "441-A", "2026-12-30"), lote("Custeio", "lei_l8212.json", "23-A", "2026-12-14"),
        ])
        self.assertEqual(list(grupos), ["Lei nº 1, de 2026"])
        self.assertEqual(grupos["Lei nº 1, de 2026"]["promovido_em"], "2026-12-30")
        self.assertEqual([i["diploma"] for i in grupos["Lei nº 1, de 2026"]["itens"]], ["CLT", "Custeio"])

    def test_lei_publicada_que_ainda_nao_vale_tambem_pede_resumo(self):
        mudanca = {"codigo": "CPC", "artigo": "913", "tipo": "redacao", "norma": "Lei 1/2026", "publicada_em": "2026-07-30",
                   "vale_desde": "2027-07-31", "clausula": "Entra em vigor após 1 (um) ano.", "texto": "novo"}
        with tempfile.TemporaryDirectory() as pasta, mock.patch.object(resumir, "LEIS", Path(pasta) / "leis.json"):
            resumir.LEIS.write_text(json.dumps({"alteracoes": [mudanca, {**mudanca, "norma": "Lei 2/2025", "publicada_em": "2025-12-30"}]}))
            grupos = resumir.leis_por_valer()
        self.assertEqual(list(grupos), ["Lei nº 1, de 2026"])
        grupo = grupos["Lei nº 1, de 2026"]
        self.assertIn("Art. 913", grupo["itens"][0]["antes"]["texto"])
        self.assertEqual(resumir.data_unica(grupo), "2027-07-31")
        self.assertEqual(resumir.data_unica({**grupo, "clausula": "I – em 2027; II – em 2028"}), "")

    def test_texto_anterior_e_o_da_ultima_versao_sem_a_lei(self):
        versoes = (
            {"7": {"texto": "40 horas (Redação dada pela Emenda Constitucional nº 141, de 2026)"}},
            {"7": {"texto": "44 horas"}},
            {"7": {"texto": "48 horas"}},
        )
        with mock.patch.object(resumir, "versoes", return_value=versoes):
            texto = resumir.texto_anterior("lei_cf.json", "7", "Emenda Constitucional nº 141, de 2026")
        self.assertEqual(texto, "44 horas")

    def test_endereco_da_lei_nova_no_planalto(self):
        for norma, fim in {
            "Lei nº 15.601, de 2026": "/_ato2023-2026/2026/lei/l15601.htm",
            "Lei nº 16.000, de 2027": "/_ato2027-2030/2027/lei/l16000.htm",
            "Lei Complementar nº 237, de 2026": "/leis/lcp/lcp237.htm",
            "Medida Provisória nº 1.405, de 2026": "/_ato2023-2026/2026/mpv/mpv1405.htm",
            "Emenda Constitucional nº 141, de 2026": "/constituicao/Emendas/Emc/emc141.htm",
        }.items():
            self.assertTrue(resumir.endereco_da_lei(norma).endswith(fim), norma)

    def test_resposta_com_cerca_de_codigo_e_lida_e_a_incompleta_e_recusada(self):
        certa = '```json\n{"titulo": "t", "resumo": "r", "comparacao": []}\n```'
        self.assertEqual(resumir.ler_json(certa)["titulo"], "t")
        self.assertTrue(resumir.ler_json('{"sem_mudanca": true}')["sem_mudanca"])
        for errada in ("não achei nada", '{"titulo": "t"}'):
            with self.assertRaises(ValueError):
                resumir.ler_json(errada)


class RecebidosTest(unittest.TestCase):
    def test_so_entra_resumo_no_formato(self):
        bom = {"norma": "Lei A", "promovido_em": "x", "titulo": "t", "resumo": "r", "vigencia": "v",
               "comparacao": [{"tema": "t", "onde": "o", "era": "e", "ficou": "f"}]}
        lista = [bom, {**bom, "norma": "Lei B", "comparacao": []}, {**bom, "norma": "Lei C", "titulo": ""},
                 {"norma": "Lei D", "promovido_em": "x", "sem_mudanca": True},
                 {**bom, "norma": "Lei E", "noticias": ["https://x"]}, {"sem_mudanca": True}, "texto"]
        with tempfile.TemporaryDirectory() as temp:
            pasta = Path(temp)
            self.assertEqual(resumir.recebidos(pasta), {})
            (pasta / "resumos").mkdir()
            (pasta / "resumos" / "resumos.json").write_text(json.dumps({"resumos": lista}), encoding="utf-8")
            self.assertEqual(set(resumir.recebidos(pasta)), {"Lei A", "Lei D"})

    def test_resumo_refeito_mantem_a_data_de_publicacao(self):
        grupos = {"Lei A": {"itens": []}, "Lei B": {"publicada_em": "2026-05-05"}}
        resumir.manter_publicacao(grupos, [
            {"norma": "Lei A", "publicada_em": "2026-01-14"}, {"norma": "Lei B", "publicada_em": "2026-01-01"},
            {"norma": "Lei C", "sem_mudanca": True},
        ])
        self.assertEqual("2026-01-14", grupos["Lei A"]["publicada_em"])
        self.assertEqual("2026-05-05", grupos["Lei B"]["publicada_em"])

    def test_registro_recebido_guarda_quem_escreveu(self):
        grupo = {"promovido_em": "2026-12-31", "itens": [{"arquivo": "lei_x.json", "id": "1"}]}
        dados = {"titulo": "t", "resumo": "r", "vigencia": "v", "publicada_em": "2026-12-29", "vacatio_legis": "2 meses", "noticias": [],
                 "comparacao": [{"tema": "t", "onde": "o", "era": "e", "ficou": "f", "vale_desde": "em breve"}]}
        registro = resumir.montar("Lei A", grupo, dados, "Muse (Meta)", "https://www.planalto.gov.br/x")
        self.assertEqual((registro["escrito_por"], registro["artigos"]), ("Muse (Meta)", {"lei_x.json": ["1"]}))
        self.assertEqual(registro["vacatio_legis"], "2 meses")
        self.assertEqual((registro["publicada_em"], registro["comparacao"][0]["vale_desde"]), ("2026-12-29", ""))


if __name__ == "__main__":
    unittest.main()
