// Seed do ambiente de demonstração: trava, gerador e gravação.
// A gravação roda no SQLite do teste (mesmas tabelas do MySQL) e as telas são
// conferidas pelas ROTAS REAIS — é o que o avaliador vai ver.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { verificarUrlDemo, verificarConexaoDemo } from '../scripts/demo/travaDemo.mjs';
import { gerarDadosDemo, calcularCaches, somarDias } from '../scripts/demo/gerarDadosDemo.mjs';
import { gravarDadosDemo, ORDEM_CARGA } from '../scripts/demo/gravarDadosDemo.mjs';
import { checarMargemMinima } from '../src/utils/margem.js';
import { VENDEDORES_BATERIA, VENDEDOR_MAO_OBRA } from '../src/utils/comissao.js';
import { diaBRT, inicioDoDiaBRT } from '../src/utils/fusoBrasilia.js';

const HOJE = '2026-12-03';
const dados = gerarDadosDemo({ hoje: HOJE, senhaHash: 'hash-de-teste' });
const r2 = (v) => Math.round(v * 100) / 100;
// Map.groupBy só existe a partir do Node 21; o CI e a EC2 rodam Node 20 (.nvmrc).
const agruparPor = (lista, chave) => {
  const mapa = new Map();
  for (const x of lista) {
    const k = chave(x);
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(x);
  }
  return mapa;
};

describe('trava — URL', () => {
  const ok = 'mysql://premium_demo:s3nh%40@premium-baterias-db.exemplo.rds.amazonaws.com:3306/premium_demo?sslaccept=strict';

  it('aceita só banco premium_demo com usuário premium_demo', () => {
    expect(() => verificarUrlDemo(ok)).not.toThrow();
  });

  it.each([
    ['banco de produção', 'mysql://premium_demo:x@host:3306/premium_baterias'],
    ['usuário admin', 'mysql://admin:x@host:3306/premium_demo'],
    ['nome parecido', 'mysql://premium_demo:x@host:3306/premium_demo_x'],
    ['SQLite', 'file:./dev.db'],
    ['vazia', ''],
    ['ausente', undefined],
  ])('recusa %s', (_, url) => {
    expect(() => verificarUrlDemo(url)).toThrow();
  });
});

describe('trava — conexão aberta', () => {
  const conexao = (usuario, banco) => ({ $queryRaw: async () => [{ usuario, banco }] });

  it('confirma premium_demo@host no banco premium_demo', async () => {
    await expect(verificarConexaoDemo(conexao('premium_demo@172.31.40.217', 'premium_demo'))).resolves.toBeTruthy();
  });

  it('recusa se o MySQL disser outro usuário ou outro banco', async () => {
    await expect(verificarConexaoDemo(conexao('admin@%', 'premium_demo'))).rejects.toThrow();
    await expect(verificarConexaoDemo(conexao('premium_demo@172.31.40.217', 'premium_baterias'))).rejects.toThrow();
  });
});

describe('gerador — determinismo e datas', () => {
  it('mesmo dia, mesmos dados; outro dia, outros dados', () => {
    const repetido = gerarDadosDemo({ hoje: HOJE, senhaHash: 'hash-de-teste' });
    expect(JSON.stringify(repetido)).toBe(JSON.stringify(dados));
    const outro = gerarDadosDemo({ hoje: somarDias(HOJE, 1), senhaHash: 'hash-de-teste' });
    expect(JSON.stringify(outro)).not.toBe(JSON.stringify(dados));
  });

  it('3 anos até ontem: nada no dia do reset nem no futuro', () => {
    const limite = inicioDoDiaBRT(HOJE);
    const comeco = inicioDoDiaBRT(dados.inicio);
    const datas = [
      ...dados.movimentacoes.map((m) => m.data_movimentacao),
      ...dados.movimentacoes.filter((m) => m.data_pagamento).map((m) => m.data_pagamento),
      ...dados.movimentacoes_som.map((m) => m.data_movimentacao),
      ...dados.pedido_som.map((p) => p.created_at),
      ...dados.garantias.flatMap((g) => [g.data_abertura, g.updated_at]),
    ];
    expect(dados.inicio).toBe('2023-12-04');
    for (const d of datas) {
      expect(d.getTime()).toBeLessThan(limite.getTime());
      expect(d.getTime()).toBeGreaterThanOrEqual(comeco.getTime());
    }
  });
});

describe('gerador — regras de negócio', () => {
  it('cache de estoque bate com as movimentações e nunca fica negativo', () => {
    for (const [produtos, movs] of [[dados.estoque, dados.movimentacoes], [dados.estoque_som, dados.movimentacoes_som]]) {
      const recalculado = calcularCaches(produtos.map((p) => ({ ...p, entradas: 0, saidas: 0 })), movs);
      expect(recalculado.map((p) => [p.entradas, p.saidas])).toEqual(produtos.map((p) => [p.entradas, p.saidas]));
      for (const p of produtos) expect(p.qtd_inicial + p.entradas - p.saidas).toBeGreaterThanOrEqual(0);
    }
  });

  it('todo preço passa na trava de margem mínima', () => {
    for (const p of [...dados.estoque, ...dados.estoque_som]) expect(checarMargemMinima(p)).toBeNull();
  });

  it('venda de Baterias: vendedor da comissão, preço por forma, fiado sem forma', () => {
    const porId = new Map(dados.estoque.map((p) => [p.id, p]));
    const vendas = dados.movimentacoes.filter((m) => m.tipo === 'SAIDA' && !m.garantia_id);
    for (const v of vendas) {
      const p = porId.get(v.produto_id);
      expect(VENDEDORES_BATERIA).toContain(v.vendedor);
      const parcelado = v.forma_pagamento === 'credito' || v.forma_pagamento === null;
      expect(v.valor_final).toBe(parcelado ? p.valor_parcelado : p.valor_vista);
      if (v.cliente_fiado) expect(v.forma_pagamento).toBeNull();
      if (v.status_pagamento === 'FIADO') expect(v.data_pagamento).toBeNull();
      expect(v.parcelas === null).toBe(v.forma_pagamento !== 'credito');
    }
  });

  it('logins com os nomes das vendas: vendedor = quem lançou; Som lançado por Gustavo ou Joel', () => {
    expect(dados.user.map((u) => u.name)).toEqual(['Avaliador (demonstração)', 'Gustavo', 'Ismael', 'Joel']);
    const nomePorId = new Map(dados.user.map((u) => [u.id, u.name]));
    const vendas = dados.movimentacoes.filter((m) => m.tipo === 'SAIDA' && !m.garantia_id);
    for (const v of vendas) expect(v.vendedor).toBe(nomePorId.get(v.user_id));
    expect(new Set(vendas.map((v) => v.vendedor))).toEqual(new Set(VENDEDORES_BATERIA));
    for (const p of dados.pedido_som) expect(['Gustavo', VENDEDOR_MAO_OBRA]).toContain(nomePorId.get(p.user_id));
  });

  it('pedido de Som: totais e comissão como o POST calcula, e baixa de estoque por item de produto', () => {
    const itensPorPedido = agruparPor(dados.pedido_som_item, (i) => i.pedido_id);
    const baixas = agruparPor(dados.movimentacoes_som.filter((m) => m.motivo?.startsWith('Pedido Som #')), (m) => m.motivo);
    for (const p of dados.pedido_som) {
      const itens = itensPorPedido.get(p.id);
      const produtos = itens.filter((i) => i.tipo === 'PRODUTO');
      const mo = r2(itens.reduce((s, i) => s + (i.mao_obra_total ?? 0), 0));
      expect(p.valor_total).toBe(r2(r2(produtos.reduce((s, i) => s + i.valor_total, 0)) + mo));
      expect(p.comissao_joel).toBe(mo > 0 ? r2(itens.reduce((s, i) => s + ((i.mao_obra_total ?? 0) * (i.percentual_comissao ?? 0)) / 100, 0)) : null);
      expect((baixas.get(`Pedido Som #${p.id}`) ?? []).length).toBe(produtos.length);
    }
  });

  it('dados pessoais fictícios: e-mails @example.com, CPF nulo, telefone com DDD 00', () => {
    for (const u of dados.user) expect(u.email).toMatch(/@example\.com$/);
    for (const g of dados.garantias) {
      expect(g.cliente_documento).toBeNull();
      expect(g.cliente_telefone).toMatch(/^\(00\) 9\d{4}-\d{4}$/);
      expect(g.cliente_endereco).toContain('fictício');
    }
  });

  it('os dois SKUs parados: última movimentação há 150 e 100 dias (ajustado se cair no domingo)', () => {
    const ultima = (nome) => {
      const id = dados.estoque.find((p) => `${p.produto} ${p.modelo}` === nome).id;
      return dados.movimentacoes.filter((m) => m.produto_id === id && !m.garantia_id)
        .map((m) => diaBRT(m.data_movimentacao)).sort().at(-1);
    };
    expect([somarDias(HOJE, -150), somarDias(HOJE, -151)]).toContain(ultima('Zetta Z90D 90AH'));
    expect([somarDias(HOJE, -100), somarDias(HOJE, -101)]).toContain(ultima('Acdelco ADR40HD 40AH'));
  });

  it('conteúdo mínimo das telas em qualquer dia de reset', () => {
    for (let i = 0; i < 12; i += 1) {
      const d = gerarDadosDemo({ hoje: somarDias(HOJE, i * 31), senhaHash: 'x' });
      const status = new Set(d.garantias.map((g) => g.status));
      expect([...status].sort()).toEqual(['AGUARDANDO_ENVIO', 'EM_LOJA', 'FINALIZADA', 'RECOLHIDA']);
      expect(d.garantias.some((g) => g.emprestimo_produto_id && !g.emprestimo_devolvido)).toBe(true);
      expect(d.movimentacoes.some((m) => m.status_verificacao === 'pendente')).toBe(true);
      expect(d.pedido_som.some((p) => p.status_verificacao === 'pendente')).toBe(true);
      expect(d.movimentacoes.some((m) => m.status_pagamento === 'FIADO')).toBe(true);
    }
  });
});

describe('gravação — limpeza só com DELETE', () => {
  it('apaga com deleteMany (DELETE, nunca TRUNCATE/SQL cru), filhos antes dos pais, tudo antes de inserir', async () => {
    const chamadas = [];
    const client = new Proxy({}, {
      get: (_, tabela) => {
        if (typeof tabela !== 'string' || tabela.startsWith('$')) throw new Error(`uso proibido: ${String(tabela)}`);
        return {
          deleteMany: async () => chamadas.push(['delete', tabela]),
          createMany: async () => chamadas.push(['create', tabela]),
        };
      },
    });
    await gravarDadosDemo(client, dados);
    const apagadas = chamadas.filter(([op]) => op === 'delete').map(([, t]) => t);
    const primeiroCreate = chamadas.findIndex(([op]) => op === 'create');
    expect(primeiroCreate).toBe(apagadas.length);
    expect(apagadas.slice(-ORDEM_CARGA.length)).toEqual([...ORDEM_CARGA].reverse());
    const antes = (filho, pai) => expect(apagadas.indexOf(filho)).toBeLessThan(apagadas.indexOf(pai));
    antes('pedido_som_item', 'pedido_som');
    antes('conferencia_item', 'conferencia_estoque');
    antes('movimentacoes', 'garantias');
    antes('garantias', 'estoque');
    antes('movimentacoes_som', 'estoque_som');
    antes('estoque', 'marca');
    antes('comissao_periodo_item', 'comissao_periodo');
  });
});

describe('gravação + telas pelas rotas reais (SQLite)', () => {
  let app;
  let prisma;
  const hoje = diaBRT(new Date());
  const dadosHoje = gerarDadosDemo({ hoje, senhaHash: 'hash-de-teste' });
  const comoAvaliador = () => ({
    Authorization: `Bearer ${jwt.sign({ id: 1, email: 'avaliador@example.com', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`,
  });
  const get = (url) => request(app).get(url).set(comoAvaliador());

  beforeAll(async () => {
    // StockMind sem previsão gerada (o demo gera depois do seed); lido no import do app
    process.env.STOCKMIND_PREVISAO_PATH = '/caminho/inexistente/previsao_atual.json';
    process.env.STOCKMIND_CHEGADAS_PATH = '/caminho/inexistente/chegadas_manuais.json';
    ({ app } = await import('../src/app.js'));
    ({ prisma } = await import('../src/config/prisma.js'));
    await gravarDadosDemo(prisma, dadosHoje);
    // segunda carga: o seed apaga antes de inserir, então repetir não duplica nada
    const contagem = await gravarDadosDemo(prisma, dadosHoje);
    for (const tabela of ORDEM_CARGA) expect(await prisma[tabela].count()).toBe(contagem[tabela]);
  }, 120_000);

  it('Usuários: os 5 fictícios', async () => {
    const r = await get('/api/usuarios');
    expect(r.status).toBe(200);
    expect(r.body.data.map((u) => u.email).sort()).toEqual(dadosHoje.user.map((u) => u.email).sort());
  });

  it('Home / Dashboards: vendas das duas linhas', async () => {
    const r = await get('/api/vendas-resumo');
    expect(r.status).toBe(200);
    expect(r.body.data.baterias.vendasBrutas).toBeGreaterThan(0);
    expect(r.body.data.som.vendasBrutas).toBeGreaterThan(0);
    expect((await get('/api/estoque-resumo/custo')).status).toBe(200);
  });

  it('Pendências de verificação: Baterias e Som com fila', async () => {
    expect((await get('/api/movimentacoes/pendencias-verificacao')).body.total).toBeGreaterThan(0);
    expect((await get('/api/pedido-som/pendencias-verificacao')).body.total).toBeGreaterThan(0);
  });

  it('Empréstimos: há empréstimo ativo', async () => {
    const r = await get('/api/garantias/emprestimos-ativos');
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
  });

  it('Inventário: histórico com as 6 conferências', async () => {
    const r = await get('/api/inventario/historico');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(6);
  });

  it('Comissões: Gustavo, Ismael e Joel no período atual', async () => {
    const r = await get('/api/comissao/painel');
    expect(r.status).toBe(200);
    expect(r.body.data.vendedores.map((v) => v.vendedor)).toEqual(['Gustavo', 'Ismael', 'Joel']);
  });

  it('StockMind / Estoque parado: os dois SKUs parados, um em promoção e outro em verificação de carga', async () => {
    const r = await get('/api/stockmind/estoque-parado');
    expect(r.status).toBe(200);
    const porNome = new Map(r.body.parados.map((p) => [p.produto, p]));
    expect(porNome.get('Zetta Z90D 90AH')).toMatchObject({ recarga: true });
    expect(porNome.get('Acdelco ADR40HD 40AH')).toMatchObject({ promocao: true, recarga: false });
  });
});
