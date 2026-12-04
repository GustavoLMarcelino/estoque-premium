import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import {
  arredondarComoPython, calcularReposicao, distribuirPorParticipacao, formatarG,
  previsaoPermiteRecalculo, recalcularGrupos,
} from '../src/services/reposicaoAoVivo.js';

// Fixture gerada pelo Python (stockmind/scripts/gerar_fixture_reposicao.py) a partir de
// reposicao.py. Falhou aqui? A regra mudou de um lado só: regere a fixture e ajuste
// src/services/reposicaoAoVivo.js até bater (ver stockmind/RODAR_NA_EC2.md).
const FIXTURE = JSON.parse(readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'reposicao-paridade.json'), 'utf-8',
));
const mapaDeEstoque = (obj) => new Map(Object.entries(obj).map(([id, v]) => [Number(id), v]));
const estoqueDoProprioJson = (previsao) => new Map(previsao.grupos.flatMap(
  (g) => g.skus.map((s) => [s.id, { estoque: s.estoqueAtual, minimo: s.estoqueMinimo }]),
));
const cenario = (inicio) => FIXTURE.cenarios.find((c) => c.nome.startsWith(inicio));
/** Cópia do grupo sem os campos que o script passou a gravar (JSON de versão anterior). */
const semCampos = (g, ...campos) => Object.fromEntries(Object.entries(g).filter(([k]) => !campos.includes(k)));

// ---------------------------------------------------------------------------
// Paridade com o Python (sem banco)
// ---------------------------------------------------------------------------
describe('paridade com stockmind/scripts/reposicao.py', () => {
  it(`calcular_reposicao: ${FIXTURE.calcularReposicao.length} casos`, () => {
    for (const { entrada, saida } of FIXTURE.calcularReposicao) {
      const r = calcularReposicao(entrada.estoque, entrada.seguranca, entrada.demanda, entrada.diasHistorico, FIXTURE.parametros);
      expect(r, JSON.stringify(entrada)).toEqual(saida);
    }
  });

  it(`distribuir_por_participacao: ${FIXTURE.distribuir.length} casos (empate desempata pela ordem recebida)`, () => {
    for (const { total, vendasPorId, saida } of FIXTURE.distribuir) {
      expect(distribuirPorParticipacao(total, vendasPorId), JSON.stringify(vendasPorId)).toEqual(saida);
    }
  });

  it.each(FIXTURE.cenarios.map((c) => [c.nome, c]))('cenário "%s": estoque de agora dá o que o Python daria', (_, c) => {
    expect(recalcularGrupos(c.previsao, mapaDeEstoque(c.estoqueAgora))).toEqual(c.esperado);
  });

  it.each(FIXTURE.cenarios.map((c) => [c.nome, c]))('cenário "%s": com o estoque do próprio JSON, devolve o JSON', (_, c) => {
    expect(recalcularGrupos(c.previsao, estoqueDoProprioJson(c.previsao))).toEqual(c.previsao.grupos);
  });

  it('o caso que motivou: +30 baterias 50AH baixam a compra e a prioridade do grupo', () => {
    const c = cenario('loja — entradas');
    const antes = c.previsao.grupos.find((g) => g.grupo === '50AH Convencional Carro');
    const depois = recalcularGrupos(c.previsao, mapaDeEstoque(c.estoqueAgora)).find((g) => g.grupo === '50AH Convencional Carro');
    expect([antes.estoqueAtual, antes.quantidadeSugerida, antes.prioridade]).toEqual([5, 31, 'alta']);
    expect([depois.estoqueAtual, depois.quantidadeSugerida, depois.prioridade]).toEqual([35, 1, 'baixa']);
    expect(depois.justificativa).toMatch(/^Grupo 50AH Convencional Carro: estoque de 35 un cobre 33.4 dia/);
  });
});

describe('arredondamento e formato iguais aos do Python', () => {
  it('round(x, casas): empate exato vai para o par; o resto segue o valor exato do double', () => {
    expect(arredondarComoPython(0.25, 1)).toBe(0.2);
    expect(arredondarComoPython(0.75, 1)).toBe(0.8);
    expect(arredondarComoPython(12.5, 0)).toBe(12);
    expect(arredondarComoPython(13.5, 0)).toBe(14);
    expect(arredondarComoPython(0.35, 1)).toBe(0.3); // 0.35 é 0.34999… em binário
    expect(arredondarComoPython(2.675, 2)).toBe(2.67);
    expect(arredondarComoPython(33.42857142857143, 1)).toBe(33.4);
  });

  it('f"{x:g}"', () => {
    expect(formatarG(4.8)).toBe('4.8');
    expect(formatarG(24)).toBe('24');
    expect(formatarG(0)).toBe('0');
    expect(formatarG(123456.7)).toBe('123457');
    expect(formatarG(1234567)).toBe('1.23457e+06');
    expect(formatarG(0.0001)).toBe('0.0001');
    expect(formatarG(0.00001)).toBe('1e-05');
  });
});

describe('quando o JSON não permite recalcular', () => {
  it('JSON de versão anterior do script (sem demanda exata nem complemento) não é recalculado', () => {
    const { previsao } = cenario('loja — estoque igual');
    expect(previsaoPermiteRecalculo(previsao)).toBe(true);
    const antigo = { ...previsao, grupos: previsao.grupos.map((g) => semCampos(g, 'demandaPrevista30dExata', 'justificativaComplemento')) };
    expect(previsaoPermiteRecalculo(antigo)).toBe(false);
    expect(previsaoPermiteRecalculo({ ...previsao, parametros: { ...previsao.parametros, demandaMinimaComGiro: undefined } })).toBe(false);
  });

  it('SKU que sumiu do banco sai do grupo; grupo sem SKU sai da lista', () => {
    const { previsao } = cenario('loja — estoque igual');
    const estoque = estoqueDoProprioJson(previsao);
    estoque.delete(12); // único SKU do grupo de 100AH
    estoque.delete(2); // um dos dois do grupo de 50AH
    const grupos = recalcularGrupos(previsao, estoque);
    expect(grupos.map((g) => g.grupo)).not.toContain('100AH Convencional Caminhão · Invertida');
    const g50 = grupos.find((g) => g.grupo === '50AH Convencional Carro');
    expect(g50.skus.map((s) => s.id)).toEqual([1]);
    expect(g50.estoqueAtual).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Endpoint (SQLite de teste)
// ---------------------------------------------------------------------------
const dir = mkdtempSync(path.join(tmpdir(), 'reposicao-'));
const PREVISAO = path.join(dir, 'previsao.json');
process.env.STOCKMIND_PREVISAO_PATH = PREVISAO;
process.env.STOCKMIND_CHEGADAS_PATH = path.join(dir, 'chegadas.json');

let app; let prisma; let authAdmin; let authUser;

beforeAll(async () => {
  ({ app } = await import('../src/app.js'));
  ({ prisma } = await import('../src/config/prisma.js'));
  ({ authAdmin, authUser } = await import('./helpers/api.js'));
});

const LOJA = cenario('loja — estoque igual');
const skusDaLoja = LOJA.previsao.grupos.flatMap((g) => g.skus);

beforeEach(async () => {
  await prisma.movimentacoes.deleteMany();
  await prisma.garantias.deleteMany();
  await prisma.estoque.deleteMany();
  await prisma.marca.deleteMany();
  const ativa = await prisma.marca.create({ data: { nome: 'Ativa' } });
  // em_estoque NULL: o saldo sai de qtd_inicial + entradas − saídas, como na produção
  for (const s of skusDaLoja) {
    await prisma.estoque.create({
      data: {
        id: s.id, produto: s.produto, modelo: '', marca_id: ativa.id, custo: 100, valor_venda: 150,
        qtd_minima: s.estoqueMinimo, qtd_inicial: s.estoqueAtual, entradas: 0, saidas: 0,
      },
    });
  }
  writeFileSync(PREVISAO, JSON.stringify(LOJA.previsao));
});

const buscar = (auth = authAdmin) => request(app).get('/api/stockmind/previsao').set(auth());

describe('GET /api/stockmind/previsao', () => {
  it('só admin', async () => {
    expect((await request(app).get('/api/stockmind/previsao')).status).toBe(401);
    expect((await buscar(authUser)).status).toBe(403);
  });

  it('com o estoque igual ao do JSON, devolve a reposição do JSON e marca o estoque como ao vivo', async () => {
    const { status, body } = await buscar();
    expect(status).toBe(200);
    expect(body.grupos).toEqual(LOJA.previsao.grupos);
    expect(body.schema).toBe(LOJA.previsao.schema);
    expect(body.demandaPorCategoria).toEqual(LOJA.previsao.demandaPorCategoria);
    expect(body.estoqueAoVivo).toBe(true);
    expect(Date.parse(body.estoqueLidoEm)).not.toBeNaN();
  });

  it('entrada de 30 baterias 50AH pela API muda a recomendação na hora', async () => {
    const entrada = await request(app).post('/api/movimentacoes').set(authAdmin())
      .send({ produto_id: 1, tipo: 'entrada', quantidade: 30 });
    expect(entrada.status).toBe(201);
    const g50 = (await buscar()).body.grupos.find((g) => g.grupo === '50AH Convencional Carro');
    expect(g50).toMatchObject({ estoqueAtual: 35, quantidadeSugerida: 1, prioridade: 'baixa', acao: 'Comprar 1 un' });
    expect(g50.skus.find((s) => s.id === 1).estoqueAtual).toBe(34);
  });

  it('cenário da fixture com entradas e vendas: o banco de agora dá o que o Python daria', async () => {
    const c = cenario('loja — entradas');
    for (const [id, { estoque, minimo }] of Object.entries(c.estoqueAgora)) {
      await prisma.estoque.update({ where: { id: Number(id) }, data: { qtd_inicial: estoque, qtd_minima: minimo } });
    }
    expect((await buscar()).body.grupos).toEqual(c.esperado);
  });

  it('em_estoque preenchido vale mais que o cálculo; saldo negativo conta como 0', async () => {
    await prisma.estoque.update({ where: { id: 1 }, data: { em_estoque: 40 } });
    await prisma.estoque.update({ where: { id: 2 }, data: { qtd_inicial: 0, saidas: 3 } });
    const g50 = (await buscar()).body.grupos.find((g) => g.grupo === '50AH Convencional Carro');
    expect(g50.skus.map((s) => [s.id, s.estoqueAtual])).toEqual([[1, 40], [2, 0]]);
  });

  it('SKU de marca desativada sai do grupo', async () => {
    const inativa = await prisma.marca.create({ data: { nome: 'Inativa', ativo: false } });
    await prisma.estoque.update({ where: { id: 2 }, data: { marca_id: inativa.id } });
    const g50 = (await buscar()).body.grupos.find((g) => g.grupo === '50AH Convencional Carro');
    expect(g50.skus.map((s) => s.id)).toEqual([1]);
  });

  it('JSON de versão anterior do script vai como está, com estoqueAoVivo false', async () => {
    const antigo = { ...LOJA.previsao, grupos: LOJA.previsao.grupos.map((g) => semCampos(g, 'demandaPrevista30dExata')) };
    writeFileSync(PREVISAO, JSON.stringify(antigo));
    await prisma.estoque.update({ where: { id: 1 }, data: { qtd_inicial: 99 } });
    const { body } = await buscar();
    expect(body.grupos).toEqual(antigo.grupos);
    expect(body.estoqueAoVivo).toBe(false);
  });

  it('sem JSON: 404 com a mensagem de sempre', async () => {
    unlinkSync(PREVISAO);
    const { status, body } = await buscar();
    expect(status).toBe(404);
    expect(body.message).toMatch(/ainda não foi gerada/);
  });

  it('JSON corrompido: 500', async () => {
    writeFileSync(PREVISAO, '{"grupos": [');
    expect((await buscar()).status).toBe(500);
  });
});
