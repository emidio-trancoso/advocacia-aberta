"""A leitura da lei no dia em que sai: o que muda, em que artigo e desde quando."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import leis_publicadas as leis  # noqa: E402

LEI = """<html><head><title>L15479</title></head><body>
<p>Art. 1º A Lei nº 13.105, de 16 de março de 2015 (Código de Processo Civil), passa a vigorar com as seguintes alterações:</p>
<p>“Art. 196. ........................................................</p>
<p>Parágrafo único. <strike>Texto velho.</strike> Texto do parágrafo.” (NR)</p>
<p>“Art. 529-A. O exequente poderá requerer.</p>
<p>I – o juiz determinará.” Vigência</p>
<p>Art. 2º Ficam revogados os arts. 3º a 5º e o § 2º do art. 9º da Lei nº 8.078, de 11 de setembro de 1990.</p>
<p>Art. 3º Esta L e i entra e m vigor após decorrido 1 (um) ano de sua publicação oficial.</p>
<p>Brasília, 29 de julho de 2026; 205º da Independência.</p>
<p>Este texto não substitui o publicado no DOU de 30 .7.2026</p></body></html>"""

PUBLICADA = date(2026, 10, 21)


def quando(clausula: str, pelo: str = "1", artigo: str = "10", publicada: date = PUBLICADA) -> str:
    return leis.vigencia(clausula, publicada, {"pelo": pelo, "artigo": artigo})[0]


class Leitura(unittest.TestCase):
    def test_le_o_que_muda_e_desde_quando(self) -> None:
        lida = leis.ler_lei(LEI)
        self.assertEqual(lida["publicada_em"], "2026-07-30")
        self.assertEqual({m["vale_desde"] for m in lida["alteracoes"]}, {"2027-07-31"})
        achadas = [(m["alvo"], m["artigo"], m["tipo"]) for m in lida["alteracoes"]]
        self.assertEqual(achadas, [
            ("Lei 13.105", "196", "redacao"), ("Lei 13.105", "529-A", "redacao"),
            ("Lei 8.078", "3", "revogacao"), ("Lei 8.078", "4", "revogacao"),
            ("Lei 8.078", "5", "revogacao"), ("Lei 8.078", "9", "revogacao"),
        ])
        self.assertEqual(lida["alteracoes"][0]["texto"], "Art. 196 [...]\n\nParágrafo único. Texto do parágrafo.")
        self.assertEqual(lida["alteracoes"][1]["texto"], "Art. 529-A. O exequente poderá requerer.\n\nI – o juiz determinará.")

    def test_revogacao_que_nomeia_o_diploma_antes_dos_artigos(self) -> None:
        artigos = leis.partes([
            "Art. 9º Ficam revogados: I - os seguintes dispositivos da Lei nº 10.637, de 30 de dezembro de 2002: "
            "a) os arts. 1º a 3º; b) o art. 32; II - o art. 7º da Lei nº 9.430, de 1996. "
            "(Revogado pela Lei Complementar nº 227, de 2026)",
        ])
        achadas = [(m["alvo"], m["artigo"]) for m in leis.alteracoes(artigos)]
        self.assertEqual(achadas, [("Lei 10.637", n) for n in ("1", "2", "3", "32")])

    def test_aspas_dentro_de_aspas_e_titulo_entre_os_artigos(self) -> None:
        artigos = leis.partes([
            "Art. 2º A Consolidação das Leis do Trabalho, aprovada pelo Decreto-Lei nº 5.452, de 1943, passa a vigorar assim:",
            "“Art. 134. .........................", "§ 4º Regra das férias, a chamada “emenda”", "§ 5º Outra regra.” (NR)",
            "“‘Seção V", "Da Proteção à Maternidade e à Paternidade’", "‘Art. 391-A. Texto da estabilidade.’ (NR)",
            "‘Art. 392. Texto da licença.’”",
            "Art. 3º Esta Lei entra em vigor na data de sua publicação.",
        ])
        achadas = {m["artigo"]: m["texto"] for m in leis.alteracoes(artigos)}
        self.assertEqual(achadas, {
            "134": "Art. 134. [...]\n\n§ 4º Regra das férias, a chamada “emenda”\n\n§ 5º Outra regra.".replace("134. [", "134 ["),
            "391-A": "Art. 391-A. Texto da estabilidade.",
            "392": "Art. 392. Texto da licença.",
        })
        self.assertEqual([a["numero"] for a in artigos], ["2", "3"])

    def test_lei_sem_clausula_segue_a_regra_geral_de_45_dias(self) -> None:
        lei = LEI.replace("<p>Art. 3º Esta L e i entra e m vigor após decorrido 1 (um) ano de sua publicação oficial.</p>", "")
        lida = leis.ler_lei(lei)
        self.assertEqual(lida["clausula"], leis.SEM_CLAUSULA)
        self.assertEqual(lida["alteracoes"][0]["vale_desde"], "2026-09-13")


    def test_intervalo_que_acaba_em_artigo_com_letra(self) -> None:
        self.assertEqual(leis.artigos_citados("os arts. 1º a 5º-A; e o art. 168-A"), {"1", "2", "3", "4", "5", "5-A", "168-A"})
        self.assertEqual(leis.artigos_citados("os arts. 73-A a 73-C"), {"73-A", "73-B", "73-C"})

    def test_artigo_vetado_nao_vira_artigo_novo(self) -> None:
        diploma = {"_meta": {"codigo": "X"}, "artigos": {}}
        mudanca = {"alvo": "Lei 1", "artigo": "19-Z", "tipo": "redacao", "texto": "Art. 19-Z. (VETADO).", "prazo": "",
                   "vale_desde": "2027-04-17", "limite": "2027-04-17"}
        lida = {"publicada_em": "2026-04-16", "clausula": "", "alteracoes": [mudanca]}
        self.assertEqual(leis.do_acervo("Lei 2/2026", "", lida, {"Lei 1": diploma}, date(2026, 12, 31)), [])

    def test_diz_que_outra_lei_ja_ajustou_o_texto_novo(self) -> None:
        texto = "IX - IBS; (Incluído pela Lei Complementar nº 227, de 2026)"
        self.assertEqual(leis.ajustada_por(texto, "Lei Complementar 214/2025"), ["Lei Complementar 227/2026"])


class Vigencia(unittest.TestCase):
    def test_a_contagem_do_cpc(self) -> None:
        self.assertEqual(leis.somar(date(2015, 3, 17), 1, "ano"), date(2016, 3, 18))

    def test_180_dias_contam_o_dia_da_publicacao(self) -> None:
        self.assertEqual(leis.somar(date(2026, 12, 15), 180, "dias"), date(2027, 6, 13))

    def test_efeitos_com_data_propria(self) -> None:
        self.assertEqual(quando("Esta Lei entra em vigor na data de sua publicação."), "2026-10-21")
        self.assertEqual(
            quando("Esta Lei entra em vigor na data de sua publicação e produz efeitos a partir de 1º de janeiro de 2027."),
            "2027-01-01",
        )
        self.assertEqual(
            quando("Esta Lei entra em vigor no primeiro dia do quarto mês subsequente ao de sua publicação."), "2027-02-01"
        )

    def test_data_no_nome_de_outra_lei_nao_e_prazo(self) -> None:
        clausula = "Os efeitos da Lei nº 11.945, de 4 de junho de 2009, cessam quando esta Lei entrar em vigor, em 90 dias."
        self.assertEqual(quando(clausula), "2027-01-19")

    def test_cada_artigo_com_a_sua_data(self) -> None:
        clausula = ("Esta Lei entra em vigor na data de sua publicação, produzindo efeitos: I – quanto aos arts. 2º e 5º, "
                    "a partir de 1º de janeiro de 2027; II – quanto aos arts. 7º a 9º, a partir de 1º de janeiro de 2030; "
                    "e III - na data de sua publicação, quanto aos demais dispositivos.")
        self.assertEqual([quando(clausula, pelo) for pelo in ("2", "8", "3")], ["2027-01-01", "2030-01-01", "2026-10-21"])

    def test_pedaco_do_artigo_nao_corta_a_lista(self) -> None:
        clausula = ("Entra em vigor: I - a partir de 1º de janeiro de 2027, em relação aos arts. 450, exceto os §§ 1º e 5º , "
                    "461 e 509 a 515; e II - na data de sua publicação, em relação aos demais dispositivos.")
        self.assertEqual(quando(clausula, "510"), "2027-01-01")

    def test_duas_datas_para_o_mesmo_artigo_ficam_sem_data(self) -> None:
        clausula = ("Esta Lei Complementar entra em vigor na data de sua publicação e produz efeitos a partir de: I - 1º de "
                    "janeiro de 2028, quanto às alterações promovidas no art. 18-A, §§ 1º e 2º, da Lei Complementar nº 123, "
                    "de 14 de dezembro de 2006; e II - 1º de janeiro de 2027, quanto aos demais dispositivos.")
        dia, _, limite = leis.vigencia(clausula, PUBLICADA, {"pelo": "1", "artigo": "18-A"})
        self.assertEqual((dia, limite), ("", date(2028, 1, 1)))
        self.assertEqual(quando(clausula, "1", "18-C"), "2027-01-01")

    def test_veto_de_um_artigo_nao_derruba_o_inciso_da_clausula(self) -> None:
        clausula = ("Esta Lei entra em vigor: I - (VETADO); II - em 1º de janeiro de 2028, quanto aos arts. 4º (VETADO) e 7º; "
                    "e III - na data de sua publicação, quanto aos demais dispositivos.")
        self.assertEqual([quando(clausula, pelo) for pelo in ("7", "3")], ["2028-01-01", "2026-10-21"])

    def test_com_incisos_e_sem_demais_vale_a_data_dos_efeitos(self) -> None:
        clausula = ("Esta Lei entra em vigor na data de sua publicação e produz efeitos a partir de 1º de janeiro de 2028, "
                    "observado o seguinte: I - quanto ao art. 5º, a partir de 1º de janeiro de 2030.")
        self.assertEqual([quando(clausula, pelo) for pelo in ("5", "3")], ["2030-01-01", "2028-01-01"])


class OQueFica(unittest.TestCase):
    DIPLOMA = {"artigos": {"9": {"texto": "Texto. (Redação dada pela Lei nº 15.479, de 2026)"}, "10": {"texto": "Texto."}}}

    def fica(self, artigo: str, vale_desde: str) -> bool:
        mudanca = {"artigo": artigo, "vale_desde": vale_desde, "limite": vale_desde}
        return leis.por_vir(mudanca, "Lei 15.479/2026", self.DIPLOMA, date(2026, 12, 31))

    def test_sai_quando_vale_e_o_texto_compilado_ja_traz(self) -> None:
        self.assertTrue(self.fica("9", "2027-01-01"))
        self.assertFalse(self.fica("9", "2026-12-30"))
        self.assertTrue(self.fica("10", "2026-12-30"))
        self.assertFalse(self.fica("10", "2026-06-01"))


class Rodada(unittest.TestCase):
    def test_erro_sem_mensagem_nao_derruba_as_outras_leis(self) -> None:
        with tempfile.TemporaryDirectory() as pasta:
            saida = Path(pasta) / "leis_publicadas.json"
            boa = {"codigo": "X", "artigo": "1", "norma": "Lei 2/2026", "vale_desde": "2027-01-01"}

            def ler(chave: str, *_: object) -> list[dict[str, str]]:
                if chave == "1":
                    raise TimeoutError()
                return [boa]

            with (
                mock.patch.object(leis, "SAIDA", saida), mock.patch.object(leis, "ler", ler),
                mock.patch.object(leis, "lista_do_senado", lambda ano: [("1", "Lei 1/2026"), ("2", "Lei 2/2026")]),
                mock.patch.object(leis, "acervo", lambda: {}), mock.patch.object(leis.auto, "rodar"),
                mock.patch.object(sys, "argv", ["leis_publicadas.py"]),
                contextlib.redirect_stderr(io.StringIO()) as erros, contextlib.redirect_stdout(io.StringIO()),
            ):
                leis.main()
            gravado = json.loads(saida.read_text(encoding="utf-8"))
        self.assertEqual(gravado["alteracoes"], [boa])
        self.assertEqual(gravado["_meta"]["lidas"], ["2"])  # a que falhou volta na próxima rodada
        self.assertIn("TimeoutError", erros.getvalue())


if __name__ == "__main__":
    unittest.main()
