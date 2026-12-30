"""O relatório de acesso lê a telemetria antiga (uma linha por chamada) e a soma diária."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import relatorio_acesso as ra  # noqa: E402


ANTIGA = {
    "evento": "uso_ferramenta", "ts": "2026-12-29T14:00:00.000Z", "tool": "buscar_sumula",
    "ator": "ip:189.4.12.77", "cliente": "Claude Code", "pessoa": True,
    "achou": True, "ms": 12.0, "bytes": 1000,
}
DIARIA = {
    "evento": "uso_diario", "dia": "2026-12-30", "tool": "buscar_sumula", "tribunal": "STJ",
    "ator": "ip:189.4.12.0/24", "cliente": "Claude Code", "pessoa": True,
    "chamadas": 4, "com_resultado": 3, "sem_resultado": 1, "falhas": 0, "bloqueios": 0,
    "ms": 80, "bytes": 4000,
}
SO_BLOQUEIOS = {
    "evento": "uso_diario", "dia": "2026-12-30", "tool": "(limite excedido)",
    "ator": "openai:0123456789abcdef", "cliente": "ChatGPT", "pessoa": True,
    "chamadas": 0, "com_resultado": 0, "sem_resultado": 0, "falhas": 0, "bloqueios": 7,
    "ms": 0, "bytes": 0,
}


def _carregar(linhas: list[dict], corte: datetime | None = None) -> list[dict]:
    with tempfile.TemporaryDirectory() as pasta:
        caminho = Path(pasta) / "journal.log"
        caminho.write_text("".join(f"dez 30 bun[1]: {json.dumps(l)}\n" for l in linhas), encoding="utf-8")
        _, usos = ra.carregar(caminho, corte)
    return usos


def _saida(funcao, usos: list[dict]) -> str:
    captura = io.StringIO()
    with contextlib.redirect_stdout(captura):
        funcao(usos)
    return captura.getvalue()


class RelatorioDeAcesso(unittest.TestCase):
    def test_os_dois_formatos_somam_chamadas(self) -> None:
        usos = _carregar([ANTIGA, DIARIA, SO_BLOQUEIOS])
        self.assertEqual(sum(ra.chamadas_do_registro(u) for u in usos), 5)
        texto = _saida(ra.relatorio_de_ferramentas, usos)
        self.assertRegex(texto, r"buscar_sumula\s+5\s+1")
        self.assertNotIn("(limite excedido)", texto)
        self.assertIn("aproximados", texto)

    def test_linha_so_de_bloqueios_nao_vira_ator_com_zero_chamadas(self) -> None:
        texto = _saida(ra.relatorio_de_consumo, _carregar([ANTIGA, DIARIA, SO_BLOQUEIOS]))
        self.assertNotIn("openai:0123456789abcdef", texto)
        self.assertIn("Recusas por limite de taxa (somas diárias): 7", texto)
        self.assertIn("Atores distintos      : 2", texto)

    def test_o_corte_dentro_do_dia_mantem_a_soma_do_dia(self) -> None:
        # 30/12 em Brasília vai de 03h UTC de 30/12 a 03h UTC de 31/12.
        meio_do_dia = datetime(2026, 12, 30, 18, 0, tzinfo=timezone.utc)
        self.assertEqual([u["evento"] for u in _carregar([ANTIGA, DIARIA], meio_do_dia)], ["uso_diario"])
        dia_seguinte = datetime(2026, 12, 31, 3, 0, tzinfo=timezone.utc)
        self.assertEqual(_carregar([ANTIGA, DIARIA], dia_seguinte), [])

    def test_registro_pontual_no_instante_do_corte_continua_entrando(self) -> None:
        no_instante = datetime(2026, 12, 29, 14, 0, tzinfo=timezone.utc)
        self.assertEqual(len(_carregar([ANTIGA], no_instante)), 1)

    def test_somas_acima_do_teto_nao_sao_atribuidas_ao_claude_ai(self) -> None:
        sobra = {
            "evento": "uso_diario", "dia": "2026-12-30", "tool": "buscar_sumula",
            "ator": "(demais origens)", "chamadas": 9, "com_resultado": 9, "sem_resultado": 0,
            "falhas": 0, "bloqueios": 0, "ms": 90, "bytes": 900,
        }
        texto = _saida(ra.relatorio_de_consumo, _carregar([DIARIA, sobra]))
        self.assertIn("(origens somadas acima do teto diário)", texto)
        self.assertNotIn("origem compartilhada", texto)


if __name__ == "__main__":
    unittest.main()
