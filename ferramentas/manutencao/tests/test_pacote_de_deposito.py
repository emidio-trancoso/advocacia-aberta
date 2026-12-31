import hashlib
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pacote_de_deposito as pd  # noqa: E402


class PacoteTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.pasta = Path(temp.name)
        for nome in ("muse", "outra"):
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(self.pasta / nome)], check=True)
        self.chaves = self.pasta / "chaves"
        publica = (self.pasta / "muse.pub").read_text()
        self.chaves.write_text(f'muse namespaces="{pd.ASSUNTO}" {publica}')

    def pacote(self, conteudo=b"planilha", quando="2026-12-30T22:00:00Z", chave="muse", trocar=None, nome="a.xlsx"):
        manifesto = json.dumps({
            "conjunto": "informativo_stf", "baixado_em": quando,
            "arquivos": [{"nome": "a.xlsx", "bytes": len(conteudo), "sha256": hashlib.sha256(conteudo).hexdigest()}],
        }).encode()
        assinatura = subprocess.run(
            ["ssh-keygen", "-Y", "sign", "-f", str(self.pasta / chave), "-n", pd.ASSUNTO],
            input=manifesto, capture_output=True, check=True,
        ).stdout
        saida = io.BytesIO()
        with tarfile.open(fileobj=saida, mode="w:gz") as tar:
            for n, c in {"manifesto.json": manifesto, "manifesto.json.sig": assinatura, nome: trocar or conteudo}.items():
                info = tarfile.TarInfo(n)
                info.size = len(c)
                tar.addfile(info, io.BytesIO(c))
        return saida.getvalue()

    def recusa(self, motivo, pacote, conjunto="informativo_stf"):
        with self.assertRaisesRegex(pd.Recusado, motivo):
            pd.guardar(pacote, conjunto, self.pasta, self.chaves)

    def test_recusas(self):
        self.recusa("assinatura", self.pacote(chave="outra"))
        self.recusa("não bate", self.pacote(trocar=b"trocado!"))
        self.recusa("nome ou tipo", self.pacote(nome="../fora"))
        self.recusa("conjunto", self.pacote(), "resumos")
        self.recusa("futuro", self.pacote(quando="2999-01-01T00:00:00Z"))
        self.recusa("tar.gz", b"qualquer coisa")

    def test_pacote_velho_nao_substitui_o_novo(self):
        pd.guardar(self.pacote(), "informativo_stf", self.pasta, self.chaves)
        self.recusa("mais novo", self.pacote(quando="2026-12-29T22:00:00Z"))
        pd.guardar(self.pacote(quando="2026-12-30T23:00:00Z"), "informativo_stf", self.pasta, self.chaves)

    def test_trocar_a_chave_nao_trava_a_caixa(self):
        (self.pasta / "informativo_stf.tar.gz").write_bytes(self.pacote(chave="outra"))
        pd.guardar(self.pacote(), "informativo_stf", self.pasta, self.chaves)

    def test_caixa_fora_do_ar_aparece_no_relato(self):
        trazidos, falhas = pd.buscar("http://127.0.0.1:9/deposito", self.pasta, self.chaves)
        self.assertEqual((trazidos, len(falhas)), ([], len(pd.CONJUNTOS)))

    def test_envia_e_busca(self):
        caixa = self.pasta / "caixa"
        caixa.mkdir()
        servidor = ThreadingHTTPServer(("127.0.0.1", 0), pd.atendente(caixa, self.chaves))
        servidor.RequestHandlerClass.log_message = lambda *a: None
        threading.Thread(target=servidor.serve_forever, daemon=True).start()
        self.addCleanup(servidor.server_close)
        self.addCleanup(servidor.shutdown)
        raiz = f"http://127.0.0.1:{servidor.server_port}/deposito"
        with urllib.request.urlopen(f"{raiz}/informativo_stf", data=self.pacote()) as resposta:
            self.assertEqual(resposta.status, 201)
        with self.assertRaises(urllib.error.HTTPError) as erro:
            urllib.request.urlopen(f"{raiz}/informativo_stf", data=self.pacote(chave="outra"))
        self.assertEqual(erro.exception.code, 422)
        erro.exception.close()
        self.assertEqual(pd.buscar(raiz, self.pasta / "destino", self.chaves), (["informativo_stf"], {}))
        self.assertEqual((self.pasta / "destino" / "informativo_stf" / "a.xlsx").read_bytes(), b"planilha")


if __name__ == "__main__":
    unittest.main()
