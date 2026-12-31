"""A área das novidades: lista fechada, origem marcada e nada perdido pelo caminho."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import classificar_areas as areas  # noqa: E402

GRAVADO = json.loads(areas.AREAS.read_text(encoding="utf-8"))
TEMA = {"numero": 1, "orgaoJulgador": "Primeira Seção", "assuntos": [], "questao": "", "teseFirmada": ""}


class ClassificarAreasTest(unittest.TestCase):
    def test_areas_json_esta_em_dia_com_a_base(self):
        dados, _ = areas.gerar(GRAVADO["lidas"])
        self.assertEqual(dados, GRAVADO, "rode classificar_areas.py --escrever")

    def test_so_ha_area_da_lista_e_origem_conhecida(self):
        for ident, registro in GRAVADO["registros"].items():
            self.assertLessEqual(set(registro["areas"]), set(areas.LISTA), ident)
            self.assertLessEqual(set(registro["areas"].values()), set(areas.ORIGENS), ident)
        for ident, lidas in GRAVADO["lidas"].items():
            self.assertLessEqual(set(lidas), set(areas.LISTA), ident)

    def test_nomes_repetidos_caem_na_mesma_area(self):
        for nome in ("Tributário", "Direito Tributário"):
            self.assertEqual(areas.area_do_ramo(nome), "Tributário")
        for nome in ("Trabalho", "Trabalhista", "Direito do Trabalho", "Direito Processual do Trabalho"):
            self.assertEqual(areas.area_do_ramo(nome), "Trabalho")
        self.assertEqual(areas.area_do_ramo("Direito da Criança e do Adolescente"), "Família e infância")
        self.assertIsNone(areas.area_do_ramo("Direito Espacial"))

    def test_nome_de_area_desconhecido_nao_derruba_o_resumo(self):
        lei = {"norma": "Lei nº 99.999, de 2027", "titulo": "Muda a pena do crime de furto", "resumo": "", "areas": ["Direito Espacial"],
               "publicada_em": "2027-01-02", "promovido_em": "2027-01-02T00:00:00+00:00"}
        registros, estranhos = areas.reunir({"resumos": [lei]}, {"temas": {}}, {"temas": {}}, {"informativos": {}}, {})
        self.assertEqual(registros["lei-99999-de-2027"]["areas"], {"Penal": "regra"})
        self.assertEqual(estranhos, {"Direito Espacial"})

    def test_a_questao_vale_mais_que_o_assunto_do_processo(self):
        # O Tema 1357 trata de remição da pena num processo cadastrado como pensão por morte.
        tema = {**TEMA, "orgaoJulgador": "Terceira Seção", "questao": "remição penal por aprovação no ENEM", "assuntos": ["Pensão por Morte (Art. 74/9)"]}
        self.assertEqual(areas.areas_do_tema(tema), {"Penal"})
        tema = {**TEMA, "questao": "Definir o alcance da regra.", "assuntos": ["Cofins"]}
        self.assertEqual(areas.areas_do_tema(tema), {"Tributário"})
        self.assertEqual(areas.areas_do_tema({**TEMA, "questao": "Definir o alcance da regra."}), set())

    def test_leitura_corrige_a_regra_e_nao_apaga_o_ramo_oficial(self):
        julgado = {"id": "INF_9999_001", "dataJulgamento": "02/01/2027", "titulo": "ICMS", "materia": "", "ramoDireito": "Direito Constitucional", "temaRG": ""}
        fontes = ({"resumos": []}, {"temas": {}}, {"temas": {}}, {"informativos": {"INF_9999_001": julgado}})
        antes, _ = areas.reunir(*fontes, {})
        self.assertEqual(antes["inf-9999-001"]["areas"], {"Constitucional": "oficial", "Tributário": "regra"})
        depois, _ = areas.reunir(*fontes, {"inf-9999-001": ["Saúde"]})
        self.assertEqual(depois["inf-9999-001"]["areas"], {"Constitucional": "oficial", "Saúde": "leitura"})


if __name__ == "__main__":
    unittest.main()
