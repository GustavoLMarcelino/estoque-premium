"""
StockMind — gera a fixture de PARIDADE da reposição entre o Python e o backend.

A regra de reposição (calcular_reposicao, distribuir_por_participacao,
frase_estoque e a ordenação dos grupos, em reposicao.py) está DUPLICADA em
backend/src/services/reposicaoAoVivo.js, que a refaz com o estoque e o mínimo
lidos do banco na hora. Esta fixture guarda o que o Python produz em casos
escolhidos (limites de prioridade, arredondamentos, empates na distribuição,
grupos sem giro ou sem previsão) e o teste do backend, que roda no CI, exige
que o JS produza exatamente o mesmo.

Mudou reposicao.py? Rode:

    cd stockmind && python scripts/gerar_fixture_reposicao.py

e ajuste o JS até o teste do backend passar. Com --conferir, só confere que a
fixture commitada está atualizada (é o que tests/test_fixture_reposicao.py faz).
"""

import argparse
import json
import sys
from pathlib import Path

from classificar_produto import classificar_produto
from reposicao import (
    calcular_reposicao,
    distribuir_por_participacao,
    montar_grupos,
    parametros_payload,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

FIXTURE = Path(__file__).resolve().parents[2] / "backend" / "tests" / "fixtures" / "reposicao-paridade.json"

G50 = ("carro", 50.0, "Convencional")
G60 = ("carro", 60.0, "Convencional")
G38 = ("carro", 38.0, "Convencional")
G40 = ("carro", 40.0, "Convencional")
G60_AGM = ("carro", 60.0, "AGM")
G60_EFB = ("carro", 60.0, "EFB")
G70 = ("carro", 70.0, "Convencional")
G45 = ("carro", 45.0, "Convencional")
G12_MOTO = ("moto", 12.0, "Convencional")
G100 = ("caminhao", 100.0, "Convencional")


def sub(grossa, polaridade="normal", caixa="Normal"):
    return grossa + (polaridade, caixa)


def sku(id, produto, estoque, minimo, vendas6m=0):
    return {"id": id, "produto": produto, "marca": produto.split()[0], "estoque": estoque, "minimo": minimo,
            "classe": classificar_produto(produto), "vendas6m": vendas6m, "ultimaVenda": None}


def cenario(nome, skus, mudancas, demanda, confianca, vendas_janela, vendas_total, lacuna=None, dias_historico=90):
    """Roda montar_grupos com o estoque do JSON e de novo com o estoque de
    `mudancas` ({id: (estoque, minimo)}). Os SKUs entram em ordem de id, como
    o gerar_previsao_producao.py lê do banco (ORDER BY e.id)."""
    skus = sorted(skus, key=lambda s: s["id"])
    args = dict(demanda_grossa=demanda, confianca_grossa=confianca, vendas_janela=vendas_janela,
                vendas_total=vendas_total, lacuna_grossa=lacuna, dias_historico=dias_historico)
    antes, por_categoria = montar_grupos(skus, **args)
    agora = [dict(s, estoque=mudancas.get(s["id"], (s["estoque"], s["minimo"]))[0],
                  minimo=mudancas.get(s["id"], (s["estoque"], s["minimo"]))[1]) for s in skus]
    depois, _ = montar_grupos(agora, **args)
    return {
        "nome": nome,
        "previsao": {"parametros": parametros_payload(dias_historico), "grupos": antes,
                     "demandaPorCategoria": por_categoria},
        "estoqueAgora": {str(s["id"]): {"estoque": s["estoque"], "minimo": s["minimo"]} for s in agora},
        "esperado": depois,
    }


def cenarios():
    loja = [
        sku(1, "Moura M50ID 50AH", 4, 2, vendas6m=20),
        sku(2, "Heliar H50GD 50AH", 1, 2, vendas6m=8),
        sku(3, "A A60HD 60AH", 8, 3, vendas6m=10),
        sku(4, "Zetta Z60HD 60AH", 52, 10, vendas6m=30),
        sku(5, "Eletran 60APE Advanced inv 60AH", 1, 1, vendas6m=2),
        sku(6, "Acdelco ADR38JD Fit 38AH", 0, 2),
        sku(7, "Heliar H40JD Fit 40AH", 3, 1, vendas6m=1),
        sku(8, "Moura 9M24 AGM 60AH", 2, 1),
        sku(9, "Heliar EFB EF60KD 60AH", 0, 2),
        sku(10, "Heliar HF70LD 70AH", 6, 0, vendas6m=3),
        sku(11, "Moura MA12-D 12AH", 1, 4, vendas6m=1),
        sku(12, "Moura M100HE 100AH", 5, 1),
    ]
    demanda = {G50: 31.4, G60: 37.25, G38: 2.0, G40: 1.75, G60_AGM: 0.3, G60_EFB: None,
               G70: 4.44, G12_MOTO: 0.45, G100: 2.5}
    confianca = {G50: "alta", G60: "alta", G38: "media", G40: "alta", G60_AGM: "baixa", G60_EFB: "baixa",
                 G70: "media", G12_MOTO: "alta", G100: "alta"}
    vendas_janela = {sub(G50): 28, sub(G60): 40, sub(G60, "invertida"): 2, sub(G40, caixa="Fit"): 1,
                     sub(G70): 3, sub(G12_MOTO): 1}
    vendas_total = {sub(G100, "invertida"): 12, sub(G38, caixa="Fit"): 5}
    lacuna = {G70: "Série com lacuna de dados em 2026-05."}
    mudancas = {
        1: (34, 2),   # entrada de 30 baterias 50AH (o caso que motivou o recálculo)
        3: (0, 3),    # vendeu tudo
        4: (40, 12),  # vendeu 12 e o mínimo subiu
        6: (5, 2),
        8: (0, 1),    # AGM sem giro abaixo do mínimo e zerado -> média
        11: (6, 4),   # moto sai do "Repor mínimo"
    }
    saida = [
        cenario("loja — estoque igual ao do JSON", loja, {}, demanda, confianca, vendas_janela, vendas_total, lacuna),
        cenario("loja — entradas e vendas depois do JSON", loja, mudancas, demanda, confianca, vendas_janela,
                vendas_total, lacuna),
        cenario("dados insuficientes (23 dias de histórico)",
                [sku(1, "Moura 9M24 AGM 60AH", 3, 1), sku(2, "Heliar EFB EF60KD 60AH", 0, 0)],
                {1: (0, 1), 2: (1, 0)}, {G60_AGM: 0.2, G60_EFB: 0.0}, {G60_AGM: "baixa", G60_EFB: "baixa"},
                {}, {}, dias_historico=23),
        # empate no resto da distribuição: desempata pela ordem de id, não pelo nome
        cenario("empate na distribuição por SKU",
                [sku(3, "Moura M60AD 60AH", 0, 0, vendas6m=5), sku(1, "Zetta Z60HD 60AH", 0, 0, vendas6m=5),
                 sku(2, "Heliar H60GD 60AH", 0, 0, vendas6m=5)],
                {2: (1, 0)}, {G60: 4.0}, {G60: "alta"}, {sub(G60): 15}, {}),
        # cobertura 0,25 (Python arredonda para 0.2), demanda 12,5 e necessidade 14,5 (formatadas para o par)
        cenario("arredondamentos da cobertura e do texto",
                [sku(1, "Moura M50ID 50AH", 1, 0, vendas6m=1), sku(2, "Heliar HF70LD 70AH", 0, 2, vendas6m=1)],
                {1: (2, 0), 2: (1, 2)}, {G50: 120.0, G70: 12.5}, {G50: "alta", G70: "alta"},
                {sub(G50): 1, sub(G70): 1}, {}),
        # cobertura exatamente nos limites (10 e 20 dias) e empate de prioridade/quantidade (ordem pelo nome)
        cenario("limites de prioridade e ordem dos grupos",
                [sku(1, "Moura M50ID 50AH", 10, 0, vendas6m=1), sku(2, "Heliar HF70LD 70AH", 20, 0, vendas6m=1),
                 sku(3, "Zetta Z45D 45AH", 21, 0, vendas6m=1), sku(4, "A A60HD 60AH", 9, 0, vendas6m=1),
                 sku(5, "Eletran 60APE Advanced inv 60AH", 9, 0, vendas6m=1)],
                {1: (20, 0), 3: (10, 0)}, {G50: 30.0, G70: 30.0, G45: 30.0, G60: 60.0},
                {G50: "alta", G70: "alta", G45: "alta", G60: "alta"},
                {sub(G50): 1, sub(G70): 1, sub(G45): 1, sub(G60): 1, sub(G60, "invertida"): 1}, {}),
    ]
    return saida


def casos_calcular_reposicao():
    casos = []
    for demanda in (None, 0.0, 0.3, 0.45, 0.5, 1.0, 3.2, 7.000000001, 2.9999999999, 12.5, 30.0, 37.25, 120.0):
        # os dias de histórico só mudam o resultado dos grupos sem giro
        for dias in ((None, 23, 60) if demanda is None or demanda < 0.5 else (None,)):
            for estoque in (0, 1, 2, 5, 9, 10, 20, 21, 100):
                for seguranca in (0, 3):
                    r = calcular_reposicao(estoque, seguranca, demanda, dias)
                    casos.append({"entrada": {"estoque": estoque, "seguranca": seguranca, "demanda": demanda,
                                              "diasHistorico": dias}, "saida": r})
    return casos


def casos_distribuir():
    casos = []
    for total, vendas in (
        (4, [(1, 5), (2, 5), (3, 5)]),
        (4, [(3, 5), (1, 5), (2, 5)]),
        (10, [(7, 1), (2, 0), (5, 3)]),
        (1, [(9, 2), (4, 2)]),
        (7, [(1, 0), (2, 0)]),
        (0, [(1, 3)]),
        (13, [(1, 1), (2, 2), (3, 3), (4, 4)]),
    ):
        casos.append({"total": total, "vendasPorId": [list(v) for v in vendas],
                      "saida": {str(k): q for k, q in distribuir_por_participacao(total, dict(vendas)).items()}})
    return casos


def gerar():
    dados = {
        "_aviso": ("Gerado por stockmind/scripts/gerar_fixture_reposicao.py a partir de reposicao.py. "
                   "Não editar à mão: mudou a regra, regere e ajuste backend/src/services/reposicaoAoVivo.js."),
        "parametros": parametros_payload(None),
        "calcularReposicao": casos_calcular_reposicao(),
        "distribuir": casos_distribuir(),
        "cenarios": cenarios(),
    }
    sem_mudanca = dados["cenarios"][0]
    assert sem_mudanca["previsao"]["grupos"] == sem_mudanca["esperado"], "cenário sem mudança deveria ser idêntico"
    return json.dumps(dados, ensure_ascii=False, indent=1) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    ap.add_argument("--conferir", action="store_true", help="só confere que a fixture commitada está atualizada")
    args = ap.parse_args(argv)
    conteudo = gerar()
    if args.conferir:
        atual = FIXTURE.read_text(encoding="utf-8") if FIXTURE.exists() else None
        if atual != conteudo:
            print(f"Fixture DESATUALIZADA: {FIXTURE}. Rode python scripts/gerar_fixture_reposicao.py.")
            return 1
        print("Fixture atualizada.")
        return 0
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(conteudo, encoding="utf-8", newline="\n")
    print(f"Fixture gravada em {FIXTURE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
