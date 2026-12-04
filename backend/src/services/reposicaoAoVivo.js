// StockMind — reposição recalculada com o ESTOQUE DE AGORA (sem I/O: recebe os dados já lidos).
//
// O previsao_atual.json (stockmind/scripts/gerar_previsao_producao.py) congela a DEMANDA
// prevista do mês, e também o estoque do momento em que o script rodou. Aqui a parte que
// depende do estoque é refeita com o saldo e o qtd_minima lidos do banco a cada chamada:
// estoque e mínimo do grupo e dos SKUs, compra sugerida, cobertura, prioridade, ação,
// distribuição da compra por SKU, a frase da justificativa que cita o estoque e a ordem
// dos grupos. Demanda, giro, confiança, participação, vendas e o complemento da
// justificativa continuam os do JSON. O agrupamento dos SKUs também vem do JSON.
//
// REGRA DUPLICADA. Este arquivo reescreve calcular_reposicao, distribuir_por_participacao,
// frase_estoque e a ordenação de montar_grupos (stockmind/scripts/reposicao.py). O teste
// tests/reposicaoAoVivo.test.js exige resultado idêntico ao da fixture gerada pelo Python
// (tests/fixtures/reposicao-paridade.json). Mudou a regra em um dos lados? Regere a
// fixture (python scripts/gerar_fixture_reposicao.py, ver stockmind/RODAR_NA_EC2.md) e
// ajuste este arquivo até o teste passar. Os limites (10/20 dias, horizonte, 0,5 un,
// 60 dias) não são repetidos aqui: vêm de previsao.parametros.

const ORDEM_PRIORIDADE = { alta: 0, media: 1, baixa: 2 };

/** round(x, casas) do Python: arredonda o valor EXATO do double e, só no empate exato,
 *  para o par. toFixed também usa o valor exato, mas no empate escolhe o maior. Um double
 *  está exatamente no meio de dois múltiplos de 10^-casas só se x·2^(casas+1) for inteiro
 *  ímpar (ex.: 0.25 com 1 casa; 12.5 com 0 casas). */
export function arredondarComoPython(x, casas = 0) {
  const escala = 2 ** (casas + 1);
  const meio = x * escala;
  if (Number.isInteger(meio) && Math.abs(meio % 2) === 1) {
    const passo = 10 ** casas;
    const abaixo = Math.floor(x * passo);
    return (abaixo % 2 === 0 ? abaixo : abaixo + 1) / passo;
  }
  return Number(x.toFixed(casas));
}

/** f"{x:g}" do Python (6 algarismos significativos, sem zeros à direita). */
export function formatarG(x) {
  if (x === 0) return '0';
  const [mantissa, expoente] = x.toExponential(5).split('e');
  const exp = Number(expoente);
  if (exp < -4 || exp >= 6) {
    const m = mantissa.replace(/\.?0+$/, '');
    return `${m}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  return String(Number(x.toPrecision(6)));
}

const formatar0 = (x) => String(arredondarComoPython(x, 0));

/** calcular_reposicao do Python. demanda null = grupo sem previsão; diasHistorico null =
 *  não informado (tratado como suficiente). */
export function calcularReposicao(estoque, seguranca, demanda, diasHistorico, parametros) {
  const { coberturaAltaDias, coberturaMediaDias, horizonteDias, diasMinimosHistorico, demandaMinimaComGiro } = parametros;
  if (demanda == null || demanda < demandaMinimaComGiro) {
    const insuficiente = demanda != null && diasHistorico != null && diasHistorico < diasMinimosHistorico;
    const falta = Math.max(0, seguranca - estoque);
    if (falta > 0) {
      return {
        quantidadeSugerida: falta, coberturaDias: null, prioridade: estoque === 0 ? 'media' : 'baixa',
        acao: `Repor mínimo (${falta} un)`, dadosInsuficientes: insuficiente,
      };
    }
    let acao = 'Sem giro: avaliar no mix';
    if (demanda == null) acao = 'Sem previsão: avaliar no mix';
    else if (insuficiente) acao = `Dados insuficientes: ${diasHistorico} dias de histórico`;
    return { quantidadeSugerida: 0, coberturaDias: null, prioridade: 'baixa', acao, dadosInsuficientes: insuficiente };
  }

  const cobertura = estoque / (demanda / horizonteDias);
  const comprar = Math.ceil(arredondarComoPython(Math.max(0, demanda + seguranca - estoque), 6));
  let prioridade = 'baixa';
  if (cobertura < coberturaAltaDias) prioridade = 'alta';
  else if (cobertura <= coberturaMediaDias) prioridade = 'media';
  return {
    quantidadeSugerida: comprar,
    coberturaDias: arredondarComoPython(cobertura, 1),
    prioridade,
    acao: comprar > 0 ? `Comprar ${comprar} un` : 'Estoque suficiente',
    dadosInsuficientes: false,
  };
}

/** distribuir_por_participacao do Python: maior resto, soma exata. `vendasPorId` é uma
 *  lista [[id, vendas], ...] NA ORDEM em que o Python iteraria (id crescente): ela
 *  desempata os restos iguais. Sem venda nenhuma -> {}. */
export function distribuirPorParticipacao(total, vendasPorId) {
  const soma = vendasPorId.reduce((s, [, v]) => s + v, 0);
  if (total <= 0 || soma <= 0) return {};
  const cotas = vendasPorId.map(([id, v]) => [id, (total * v) / soma]);
  const inteiros = new Map(cotas.map(([id, c]) => [id, Math.floor(c)]));
  const sobra = total - [...inteiros.values()].reduce((s, q) => s + q, 0);
  const porResto = [...cotas].sort((a, b) => (b[1] - inteiros.get(b[0])) - (a[1] - inteiros.get(a[0])));
  for (const [id] of porResto.slice(0, sobra)) inteiros.set(id, inteiros.get(id) + 1);
  return Object.fromEntries([...inteiros].filter(([, q]) => q > 0));
}

/** frase_estoque do Python: a parte da justificativa que cita estoque, cobertura e compra. */
export function fraseEstoque(nome, estoque, seguranca, demanda, reposicao, diasHistorico, parametros) {
  const { horizonteDias, diasMinimosHistorico, demandaMinimaComGiro } = parametros;
  const estoqueEMinimo = `Estoque de ${estoque} un, mínimo somado de ${seguranca} un.`;
  if (demanda == null) {
    return `Grupo ${nome}: sem histórico suficiente para prever a demanda. ${estoqueEMinimo}`;
  }
  if (demanda < demandaMinimaComGiro && reposicao.dadosInsuficientes) {
    return `Grupo ${nome}: sem vendas nos ${diasHistorico} dias de dado disponíveis — pouco histórico `
      + `(menos de ${diasMinimosHistorico} dias) para concluir que não há giro. ${estoqueEMinimo}`;
  }
  if (demanda < demandaMinimaComGiro) {
    return `Grupo ${nome}: sem giro previsto nos próximos ${horizonteDias} dias. ${estoqueEMinimo}`;
  }
  const frase = `Grupo ${nome}: estoque de ${estoque} un cobre ${formatarG(reposicao.coberturaDias)} dia(s) da demanda `
    + `prevista de ${formatar0(demanda)} un em ${horizonteDias} dias. `
    + `Necessidade = demanda + segurança (${seguranca} un) = ${formatar0(demanda + seguranca)} un`;
  return frase + (reposicao.quantidadeSugerida
    ? `; sugerido comprar ${reposicao.quantidadeSugerida} un.`
    : '; o estoque do grupo é suficiente.');
}

/** Saldo do SKU como saldo_estoque() do Python (em_estoque é cache e costuma vir NULL). */
export function saldoDoEstoque({ em_estoque, qtd_inicial, entradas, saidas }) {
  const bruto = em_estoque != null ? Number(em_estoque) : Number(qtd_inicial ?? 0) + Number(entradas ?? 0) - Number(saidas ?? 0);
  return Number.isFinite(bruto) ? Math.max(0, arredondarComoPython(bruto, 0)) : 0;
}

/** O JSON traz o que o recálculo precisa? (gerado antes desta versão do script: não traz) */
export function previsaoPermiteRecalculo(previsao) {
  return previsao?.parametros?.demandaMinimaComGiro != null
    && Array.isArray(previsao.grupos)
    && previsao.grupos.every((g) => 'demandaPrevista30dExata' in g && typeof g.justificativaComplemento === 'string');
}

const compararGrupos = (a, b) => (ORDEM_PRIORIDADE[a.prioridade] - ORDEM_PRIORIDADE[b.prioridade])
  || (b.quantidadeSugerida - a.quantidadeSugerida)
  || (a.grupo < b.grupo ? -1 : Number(a.grupo > b.grupo));

/** Grupos do JSON com a reposição refeita. `estoqueAgora`: Map id -> { estoque, minimo }.
 *  SKU que não está no Map (apagado ou de marca desativada) sai do grupo, e grupo sem SKU
 *  sai da lista, como sairiam se o script rodasse agora. */
export function recalcularGrupos(previsao, estoqueAgora) {
  const { parametros } = previsao;
  const diasHistorico = parametros.diasHistoricoJanela ?? null;
  const grupos = [];
  for (const g of previsao.grupos) {
    const skus = g.skus.filter((s) => estoqueAgora.has(s.id))
      .map((s) => ({ ...s, estoqueAtual: estoqueAgora.get(s.id).estoque, estoqueMinimo: estoqueAgora.get(s.id).minimo }));
    if (skus.length === 0) continue;
    const estoque = skus.reduce((t, s) => t + s.estoqueAtual, 0);
    const seguranca = skus.reduce((t, s) => t + s.estoqueMinimo, 0);
    const demanda = g.demandaPrevista30dExata;
    const r = calcularReposicao(estoque, seguranca, demanda, diasHistorico, parametros);
    const porId = [...skus].sort((a, b) => a.id - b.id).map((s) => [s.id, s.vendas6m]);
    const distribuicao = distribuirPorParticipacao(r.quantidadeSugerida, porId);
    grupos.push({
      ...g,
      estoqueAtual: estoque,
      estoqueSeguranca: seguranca,
      coberturaDias: r.coberturaDias,
      quantidadeSugerida: r.quantidadeSugerida,
      acao: r.acao,
      prioridade: r.prioridade,
      justificativa: fraseEstoque(g.grupo, estoque, seguranca, demanda, r, diasHistorico, parametros)
        + g.justificativaComplemento,
      skus: skus.map((s) => ({ ...s, distribuicaoSugerida: distribuicao[s.id] ?? 0 })),
    });
  }
  return grupos.sort(compararGrupos);
}
