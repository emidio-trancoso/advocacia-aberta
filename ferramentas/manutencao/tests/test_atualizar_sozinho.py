import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import atualizar_sozinho as auto  # noqa: E402
import novidades  # noqa: E402

QUANDO = "2026-12-30T23:00:00+00:00"


def lote(antes, depois, colecao="artigos"):
    return novidades.lote_do_arquivo(
        "c", "lei_x.json", colecao, {colecao: antes}, {"nome": "Lei X", colecao: depois}, QUANDO
    )


class NovidadesTest(unittest.TestCase):
    def test_mudanca_da_lei_cita_a_norma_que_alterou(self):
        r = lote(
            {"29": {"numero": "29", "texto": "Pena - detenção."}},
            {"29": {"numero": "29", "texto": "Pena - reclusão. (Redação dada pela Lei nº 15.587, de 2026)"}},
        )
        item = r["itens"][0]
        self.assertEqual((item["tipo"], item["natureza"]), ("alterado", "norma"))
        self.assertEqual(item["normas"], ["Lei nº 15.587, de 2026"])
        self.assertEqual(item["antes"]["texto"], "Pena - detenção.")

    def test_vide_que_vira_redacao_dada_e_mudanca_da_lei(self):
        r = lote(
            {"7": {"numero": "7", "texto": "XIII - jornada; (Redação dada pela Emenda Constitucional nº 141, de 2026) XV - repouso semanal; (Vide Emenda Constitucional nº 141, de 2026)"}},
            {"7": {"numero": "7", "texto": "XIII - jornada; (Redação dada pela Emenda Constitucional nº 141, de 2026) XV - repouso de 2 dias; (Redação dada pela Emenda Constitucional nº 141, de 2026)"}},
        )
        self.assertEqual(r["itens"][0]["natureza"], "norma")

    def test_conserto_da_pagina_nao_vira_mudanca_da_lei(self):
        r = lote(
            {"15": {"numero": "15", "texto": "Art. 15. Texto. LIVRO II DA FUNÇÃO"}},
            {"15": {"numero": "15", "texto": "Art. 15. Texto."}},
        )
        self.assertEqual(r["itens"][0]["natureza"], "pagina")

    def test_travessao_e_espaco_nao_contam(self):
        self.assertIsNone(lote({"1": {"texto": "IV - garantir"}}, {"1": {"texto": "IV –  garantir"}}))

    def test_retirada_e_inclusao_entram(self):
        r = lote({"1": {"numero": 1, "enunciado": "a"}}, {"2": {"numero": 2, "enunciado": "b"}}, "sumulas")
        self.assertEqual({i["tipo"] for i in r["itens"]}, {"incluido", "retirado"})

    def test_texto_longo_mostra_o_trecho_que_mudou(self):
        velho = "palavra " * 400 + "detenção"
        a, d = novidades.trecho_da_mudanca(velho, velho.replace("detenção", "reclusão"))
        self.assertTrue(a.endswith("detenção") and d.endswith("reclusão"))
        self.assertLess(len(d), 400)


class SinalTest(unittest.TestCase):
    item = {"situacao": "mudou", "detalhe": "", "last_modified": "Mon, 28 Dec 2026 10:53:28 GMT"}

    def test_sinal_ja_coberto_por_recoleta_nao_baixa_de_novo(self):
        self.assertFalse(auto.precisa_recoletar([self.item], "2026-12-30T20:52:13+00:00"))

    def test_sinal_novo_recoleta(self):
        self.assertTrue(auto.precisa_recoletar([self.item], "2026-12-14T21:16:10+00:00"))
        self.assertTrue(auto.precisa_recoletar([self.item], None))

    def test_data_do_ckan(self):
        item = {"situacao": "mudou", "detalhe": "recurso Temas.csv atualizado em 2026-12-30T17:31:52+00:00; snapshot local de 2026-12-14"}
        self.assertTrue(auto.precisa_recoletar([item], "2026-12-30T10:00:00+00:00"))
        self.assertFalse(auto.precisa_recoletar([item], "2026-12-30T20:00:00+00:00"))


class RitmoDaGravacaoTest(unittest.TestCase):
    AGORA = datetime(2026, 12, 30, 14, 17, tzinfo=timezone.utc)

    def test_conferencia_sem_novidade_entra_uma_vez_por_dia(self):
        self.assertFalse(auto.vale_gravar([], "2026-12-30T00:17:00+00:00", self.AGORA))
        self.assertTrue(auto.vale_gravar([], "2026-12-29T22:17:00+00:00", self.AGORA))
        self.assertTrue(auto.vale_gravar([], None, self.AGORA))

    def test_recoleta_sempre_entra(self):
        self.assertTrue(auto.vale_gravar(["legislacao"], "2026-12-30T12:17:00+00:00", self.AGORA))


class HoraDaConferenciaTest(unittest.TestCase):
    def test_cada_maquina_atualiza_so_os_seus_conjuntos(self):
        antes = {"conjuntos": {"sumulas_stj": "2026-12-30T22:00:00+00:00"}}
        depois = auto.marcar(antes, ["legislacao"], {}, "2026-12-30T23:00:00+00:00")
        self.assertEqual(depois["conjuntos"]["sumulas_stj"], "2026-12-30T22:00:00+00:00")
        self.assertEqual(depois["conferido_em"], "2026-12-30T23:00:00+00:00")

    def test_quem_nao_respondeu_mantem_a_hora_anterior(self):
        antes = {"conjuntos": {"legislacao": "2026-12-30T22:00:00+00:00"}, "sem_resposta": ["legislacao"]}
        mudo = auto.marcar(antes, ["legislacao"], {"legislacao": "403"}, "2026-12-30T23:00:00+00:00")
        self.assertEqual(mudo["conferido_em"], "2026-12-30T22:00:00+00:00")
        self.assertEqual(mudo["sem_resposta"], ["legislacao"])
        voltou = auto.marcar(mudo, ["legislacao"], {}, "2026-12-31T00:00:00+00:00")
        self.assertEqual(voltou["sem_resposta"], [])


if __name__ == "__main__":
    unittest.main()


class DepositosNovos(unittest.TestCase):
    """Depósito já processado não renova a conferência a cada rodada."""

    def setUp(self) -> None:
        import json
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.pasta = Path(self.tmp.name)
        for conjunto, quando in (("informativo_stf", "2026-12-31T09:00:00Z"), ("temas_rg_stf", "2026-12-30T09:00:00+00:00")):
            (self.pasta / conjunto).mkdir()
            (self.pasta / conjunto / "manifesto.json").write_text(json.dumps({"baixado_em": quando}), encoding="utf-8")

    def test_so_entra_o_que_foi_baixado_depois_da_ultima_recoleta(self) -> None:
        registro = {
            "informativo_stf": {"recoletado_em": "2026-12-14T21:16:12+00:00"},
            "temas_rg_stf": {"recoletado_em": "2026-12-30T09:00:00+00:00"},
        }
        novos = auto.depositos_novos(self.pasta, ["informativo_stf", "temas_rg_stf", "sumulas_stf"], registro)
        self.assertEqual(novos, {"informativo_stf": "2026-12-31T09:00:00+00:00"})

    def test_conjunto_nunca_recoletado_entra(self) -> None:
        self.assertEqual(
            auto.depositos_novos(self.pasta, ["temas_rg_stf"], {}),
            {"temas_rg_stf": "2026-12-30T09:00:00+00:00"},
        )

    def test_manifesto_sem_data_legivel_fica_de_fora(self) -> None:
        (self.pasta / "informativo_stf" / "manifesto.json").write_text('{"baixado_em": "ontem"}', encoding="utf-8")
        self.assertEqual(auto.depositos_novos(self.pasta, ["informativo_stf"], {}), {})

    def test_parada_de_quem_deposita_vira_falha_depois_de_tres_dias(self) -> None:
        registro = {"informativo_stf": {"conferido_em": "2026-12-31T09:00:00+00:00"}, "temas_rg_stf": {"conferido_em": "2026-12-28T08:00:00+00:00"}}
        agora = auto.datetime.fromisoformat("2026-12-31T12:00:00+00:00")
        parados = auto.depositos_parados(["informativo_stf", "temas_rg_stf", "sumulas_stf"], registro, agora)
        self.assertEqual(set(parados), {"temas_rg_stf", "sumulas_stf"})
        self.assertIn("2026-12-28", parados["temas_rg_stf"])

    def test_catalogo_compara_com_a_ultima_conferencia_e_nao_com_a_recoleta(self) -> None:
        registro = {"informativo_stf": {"recoletado_em": "2026-11-23T00:00:00+00:00", "conferido_em": "2026-12-31T09:00:00+00:00"}}
        self.assertEqual(auto.depositos_novos(self.pasta, ["informativo_stf"], registro, campo="conferido_em"), {})
        self.assertIn("informativo_stf", auto.depositos_novos(self.pasta, ["informativo_stf"], registro))
