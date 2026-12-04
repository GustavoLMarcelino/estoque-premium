import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from classificar_produto import classificar_produto  # noqa: E402
from gerar_fixture_reposicao import FIXTURE, gerar  # noqa: E402
from reposicao import complemento_justificativa, frase_estoque, montar_grupos  # noqa: E402

GROSSA_60 = ("carro", 60.0, "Convencional")


class FixtureParidadeTest(unittest.TestCase):
    def test_fixture_commitada_esta_atualizada(self):
        # Falhou? A regra de reposicao.py mudou: rode python scripts/gerar_fixture_reposicao.py
        # e ajuste backend/src/services/reposicaoAoVivo.js até o teste do backend passar.
        self.assertEqual(FIXTURE.read_text(encoding="utf-8"), gerar())

    def test_cenario_com_entrada_muda_a_reposicao_do_grupo(self):
        dados = json.loads(gerar())
        cenario = next(c for c in dados["cenarios"] if c["nome"].startswith("loja — entradas"))
        antes = next(g for g in cenario["previsao"]["grupos"] if g["grupo"] == "50AH Convencional Carro")
        depois = next(g for g in cenario["esperado"] if g["grupo"] == "50AH Convencional Carro")
        self.assertEqual((antes["quantidadeSugerida"], antes["prioridade"]), (31, "alta"))
        self.assertEqual((depois["estoqueAtual"], depois["quantidadeSugerida"], depois["prioridade"]), (35, 1, "baixa"))


class CamposDoRecalculoTest(unittest.TestCase):
    def grupo(self, demanda, base_janela=True):
        skus = [{"id": 1, "produto": "A A60HD 60AH", "marca": "A", "estoque": 5, "minimo": 1,
                 "classe": classificar_produto("A A60HD 60AH"), "vendas6m": 0, "ultimaVenda": None}]
        vendas = {GROSSA_60 + ("normal", "Normal"): 5} if base_janela else {}
        return montar_grupos(skus, {GROSSA_60: demanda}, {GROSSA_60: "media"}, vendas, {})[0][0]

    def test_demanda_exata_vai_sem_arredondar(self):
        g = self.grupo(34.04)
        self.assertEqual(g["demandaPrevista30d"], 34.0)
        self.assertEqual(g["demandaPrevista30dExata"], 34.04)
        self.assertIsNone(self.grupo(None)["demandaPrevista30dExata"])

    def test_justificativa_e_frase_do_estoque_mais_complemento(self):
        g = self.grupo(34.04, base_janela=False)
        self.assertTrue(g["justificativaComplemento"].startswith(" "))
        self.assertIn("Confiança média", g["justificativaComplemento"])
        self.assertNotIn("estoque de", g["justificativaComplemento"])
        r = {k: g[k] for k in ("quantidadeSugerida", "coberturaDias")}
        frase = frase_estoque(g["grupo"], 5, 1, 34.04, dict(r, dadosInsuficientes=False))
        self.assertEqual(g["justificativa"], frase + g["justificativaComplemento"])

    def test_complemento_vazio_quando_nao_ha_o_que_avisar(self):
        self.assertEqual(complemento_justificativa("janela", 10, "alta"), "")


if __name__ == "__main__":
    unittest.main()
