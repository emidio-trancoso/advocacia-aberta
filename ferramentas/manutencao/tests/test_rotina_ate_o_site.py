"""O caminho da base até o site: gravar sem apagar o que outra máquina gravou, e avisar."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import atualizar_sozinho as auto  # noqa: E402
import resumir_novidades as resumir  # noqa: E402

AVISAR = Path(__file__).resolve().parents[3] / ".github" / "scripts" / "avisar-site.sh"
DADOS = "ferramentas/pesquisa/vade-mecum/data"


def git(pasta: Path, *args: str, quando: str = "") -> str:
    ambiente = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    for papel in ("AUTHOR", "COMMITTER"):
        ambiente |= {f"GIT_{papel}_NAME": "t", f"GIT_{papel}_EMAIL": "t@exemplo.test"}
        if quando:
            ambiente[f"GIT_{papel}_DATE"] = quando
    return subprocess.run(["git", *args], cwd=pasta, env=ambiente, check=True, capture_output=True, text=True).stdout


def gravar(pasta: Path, arquivo: str, texto: str) -> None:
    (pasta / arquivo).parent.mkdir(parents=True, exist_ok=True)
    (pasta / arquivo).write_text(texto, encoding="utf-8")


def confirmar(pasta: Path, arquivo: str, texto: str, quando: str = "") -> None:
    gravar(pasta, arquivo, texto)
    git(pasta, "add", "-A")
    git(pasta, "commit", "-qm", f"muda {arquivo}", quando=quando)


class ComRepositorio(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.raiz = Path(temp.name)
        git(self.raiz, "init", "-q", "--bare", "-b", "main", "origem.git")
        self.aqui, self.outra = self.raiz / "aqui", self.raiz / "outra"
        git(self.raiz, "clone", "-q", "origem.git", "aqui")
        git(self.aqui, "checkout", "-qB", "main")
        for arquivo in ("base-juridica/verificacoes.json", "base-juridica/novidades.json", f"{DADOS}/a.json"):
            gravar(self.aqui, arquivo, "antes\n")
        confirmar(self.aqui, f"{DADOS}/b.json", "antes\n", "2027-01-01T00:00:00Z")
        git(self.aqui, "push", "-q", "origin", "HEAD:main")
        git(self.raiz, "clone", "-q", "-b", "main", "origem.git", "outra")
        for pasta in (self.aqui, self.outra):
            git(pasta, "config", "user.name", "t")
            git(pasta, "config", "user.email", "t@exemplo.test")

    def na_main(self, arquivo: str) -> str:
        return git(self.raiz / "origem.git", "show", f"main:{arquivo}")


class PublicarTest(ComRepositorio):
    def outra_grava(self, arquivo: str) -> None:
        confirmar(self.outra, arquivo, "da outra\n")
        git(self.outra, "push", "-q", "origin", "main")

    def publicar(self) -> None:
        with mock.patch.object(auto, "ROOT", self.aqui):
            auto.publicar("teste")

    def test_arquivos_diferentes_ficam_os_dois(self):
        self.outra_grava(f"{DADOS}/b.json")
        gravar(self.aqui, f"{DADOS}/a.json", "daqui\n")
        self.publicar()
        self.assertEqual((self.na_main(f"{DADOS}/a.json"), self.na_main(f"{DADOS}/b.json")), ("daqui\n", "da outra\n"))

    def test_no_registro_de_conferencia_vale_o_nosso(self):
        self.outra_grava("base-juridica/verificacoes.json")
        gravar(self.aqui, "base-juridica/verificacoes.json", "daqui\n")
        self.publicar()
        self.assertEqual(self.na_main("base-juridica/verificacoes.json"), "daqui\n")

    def test_novidade_da_outra_maquina_nao_e_apagada(self):
        self.outra_grava("base-juridica/novidades.json")
        gravar(self.aqui, "base-juridica/novidades.json", "daqui\n")
        with self.assertRaisesRegex(RuntimeError, "novidades.json"):
            self.publicar()
        self.assertEqual(self.na_main("base-juridica/novidades.json"), "da outra\n")
        self.assertFalse((self.aqui / ".git" / "rebase-merge").exists())


class AvisarSiteTest(ComRepositorio):
    """`gh` e `date` são dublês: o que se confere é a decisão de chamar ou não."""

    DESDE = "2027-01-02T10:00:00Z"
    DEPOIS = "2027-01-02T10:30:00Z"

    def avisar(self, chave: str = "chave", desde: str = DESDE, recusa: bool = False) -> tuple[int, bool]:
        bin_, chamou = self.raiz / "bin", self.raiz / "chamou"
        bin_.mkdir(exist_ok=True)
        gravar(bin_, "gh", f'#!/bin/sh\nif [ "$1" = run ]; then echo "{desde}"; else {"exit 1" if recusa else f"touch {chamou}"}; fi\n')
        gravar(bin_, "date", "#!/bin/sh\necho 2027-01-01T10:00:00Z\n")
        for programa in bin_.iterdir():
            programa.chmod(0o755)
        ambiente = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "GH_TOKEN": chave, "SITE": "dono/site"}
        fim = subprocess.run(["bash", str(AVISAR)], cwd=self.aqui, env=ambiente, capture_output=True, text=True)
        return fim.returncode, chamou.exists()

    def entra_na_main(self, arquivo: str, quando: str) -> None:
        confirmar(self.outra, arquivo, "novo\n", quando)
        git(self.outra, "push", "-q", "origin", "main")

    def test_cada_tipo_de_conteudo_avisa_mesmo_gravado_por_outra_maquina(self):
        for arquivo in (
            "base-juridica/resumos.json", "base-juridica/novidades.json", "base-juridica/areas.json",
            f"{DADOS}/temas_rg_stf.json", f"{DADOS}/informativo_stf.json",
            f"{DADOS}/sumulas_stj.json", f"{DADOS}/sumulas_stf.json", f"{DADOS}/lei_cc.json",
        ):
            with self.subTest(arquivo):
                self.setUp()
                self.entra_na_main(arquivo, self.DEPOIS)
                self.assertEqual(self.avisar(), (0, True))

    def test_so_conferencia_ou_nada_novo_nao_avisa(self):
        self.entra_na_main("base-juridica/resumos.json", "2027-01-02T09:00:00Z")
        self.entra_na_main("base-juridica/verificacoes.json", self.DEPOIS)
        self.entra_na_main(f"{DADOS}/leis_publicadas.json", self.DEPOIS)
        self.assertEqual(self.avisar(), (0, False))

    def test_copia_rasa_nao_toma_o_commit_da_borda_por_novidade(self):
        self.entra_na_main("base-juridica/verificacoes.json", self.DEPOIS)
        git(self.raiz, "clone", "-q", "--depth", "1", f"file://{self.raiz}/origem.git", "rasa")
        self.aqui = self.raiz / "rasa"
        self.assertEqual(self.avisar(), (0, False))

    def test_sem_atualizacao_anterior_avisa(self):
        self.assertEqual(self.avisar(desde=""), (0, True))

    def test_sem_chave_ou_com_chave_recusada_acusa_erro(self):
        self.entra_na_main("base-juridica/resumos.json", self.DEPOIS)
        self.assertEqual(self.avisar(chave="")[0], 1)
        self.assertEqual(self.avisar(recusa=True), (1, False))


class RecusadosTest(unittest.TestCase):
    def test_resumo_recusado_sai_com_o_nome_da_lei(self):
        with tempfile.TemporaryDirectory() as temp:
            gravar(Path(temp), "resumos/resumos.json", json.dumps({"resumos": [{"norma": "Lei B"}, "texto"]}))
            recusados: dict[str, str] = {}
            self.assertEqual(resumir.recebidos(Path(temp), recusados), {})
        self.assertEqual(set(recusados), {"Lei B", "resumo sem o nome da lei"})


if __name__ == "__main__":
    unittest.main()
