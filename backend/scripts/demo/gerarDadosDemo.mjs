// Gera os dados 100% FICTÍCIOS do ambiente de demonstração. Função PURA: não
// toca banco, só devolve as linhas de cada tabela (gravarDadosDemo grava).
//
// DETERMINÍSTICO: mesmo `hoje` + mesma `semente` = mesmas linhas, byte a byte
// (gerador pseudoaleatório próprio, nada de Math.random nem relógio).
// RELATIVO AO DIA DO RESET: o histórico vai de `hoje` − 3 anos até ONTEM.
// O dia de hoje fica vazio de propósito: o reset roda de madrugada, e venda
// "de hoje" com horário futuro seria dado impossível.
//
// O que cada linha grava ESPELHA as rotas reais (as rotas não aceitam data
// retroativa, por isso o seed não passa por elas):
//   - venda de Baterias: movimentacoes SAIDA, valor_final UNITÁRIO; crédito e
//     fiado usam o preço parcelado; fiado não tem forma de pagamento;
//   - pedido de Som: pedido_som + itens + uma movimentacoes_som SAIDA por item
//     de produto (motivo "Pedido Som #id"), totais e comissão como no POST;
//   - fila de conferência: venda/pedido de não-admin nasce 'pendente';
//   - empréstimo de garantia: SAIDA com garantia_id; a devolução é ENTRADA com
//     garantia_id e DIMINUI `saidas` (não soma em `entradas`), como a rota faz.
// Os caches estoque.entradas/saidas saem das próprias movimentações geradas
// (calcularCaches), então o saldo bate com o histórico por construção.

import { validarMargemMinima } from '../../../frontend/src/utils/precos.js';
import { PERMISSOES_MODULOS, PERMISSOES_LINHAS, PERMISSAO_VER_CUSTO } from '../../src/utils/permissoes.js';

export const SEMENTE_PADRAO = 20261202;
const ANOS_DE_HISTORICO = 3;
const MS_DIA = 86_400_000;

// ---------------------------------------------------------------- aleatório
function criarAleatorio(semente) {
  let a = semente >>> 0;
  const proximo = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const inteiro = (min, max) => min + Math.floor(proximo() * (max - min + 1));
  const escolher = (lista) => lista[Math.floor(proximo() * lista.length)];
  const porPeso = (pares) => {
    const total = pares.reduce((s, [, p]) => s + p, 0);
    let r = proximo() * total;
    for (const [valor, peso] of pares) {
      r -= peso;
      if (r < 0) return valor;
    }
    return pares[pares.length - 1][0];
  };
  const poisson = (media) => {
    const limite = Math.exp(-media);
    let k = 0;
    let p = 1;
    do {
      k += 1;
      p *= proximo();
    } while (p > limite);
    return k - 1;
  };
  return { proximo, inteiro, escolher, porPeso, poisson };
}

// ------------------------------------------------------------------- datas
const pad = (n) => String(n).padStart(2, '0');
const utcDoDia = (dia) => Date.parse(`${dia}T00:00:00Z`);
export const somarDias = (dia, n) => new Date(utcDoDia(dia) + n * MS_DIA).toISOString().slice(0, 10);
const diferencaDias = (de, ate) => Math.round((utcDoDia(ate) - utcDoDia(de)) / MS_DIA);
const diaDaSemana = (dia) => new Date(utcDoDia(dia)).getUTCDay(); // 0 = domingo
const mesDe = (dia) => Number(dia.slice(5, 7));
/** Instante no horário de Brasília (UTC−3 fixo desde 2019). */
const instante = (dia, hora, minuto = 0) => new Date(`${dia}T${pad(hora)}:${pad(minuto)}:00-03:00`);

// ---------------------------------------------------------------- catálogo
// Nomes no padrão que o classificador do StockMind entende (classificar_produto.py):
// amperagem no modelo ("60AH"), código terminando em D (normal) ou E (invertida),
// "Fit" para caixa Fit, "Moto"/"Estacionaria" no nome, AGM/EFB na tecnologia.
// [produto, modelo, marca, peso de venda, custo, dias parado (opcional)]
const BATERIAS = [
  ['Moura M40FD Fit', '40AH', 'Moura', 5, 245],
  ['Moura M50ED', '50AH', 'Moura', 7, 268],
  ['Moura M60GD', '60AH', 'Moura', 12, 298],
  ['Moura M60GE', '60AH', 'Moura', 5, 298],
  ['Moura M70KD', '70AH', 'Moura', 6, 345],
  ['Heliar HF45DD', '45AH', 'Heliar', 5, 252],
  ['Heliar HF60DD', '60AH', 'Heliar', 10, 305],
  ['Heliar HF70ND', '70AH', 'Heliar', 5, 352],
  ['Heliar HG95DD', '95AH', 'Heliar', 3, 520],
  ['Acdelco ADR50HD', '50AH', 'Acdelco', 6, 255],
  ['Acdelco ADR60HD', '60AH', 'Acdelco', 10, 285],
  ['Acdelco ADR60HE', '60AH', 'Acdelco', 4, 285],
  ['Acdelco ADR70ND', '70AH', 'Acdelco', 4, 330],
  ['Zetta Z45D', '45AH', 'Zetta', 5, 215],
  ['Zetta Z60D', '60AH', 'Zetta', 8, 240],
  ['Heliar AGM AG60HD', '60AH', 'Heliar', 2, 690],
  ['Moura EFB MF72LD', '72AH', 'Moura', 2, 560],
  ['Moura M150BD', '150AH', 'Moura', 1, 890],
  ['Moura Moto MA5-D', '5AH', 'Moura', 4, 135],
  ['Heliar Moto HTZ7L', '7AH', 'Heliar', 3, 160],
  ['Freedom DF500 Estacionaria', '40AH', 'Freedom', 2, 420],
  ['Freedom DF1000 Estacionaria', '70AH', 'Freedom', 1, 640],
  // Parados de propósito (cards de Estoque Parado do StockMind): a última
  // movimentação é uma entrada há exatamente N dias, e o saldo fica positivo.
  ['Zetta Z90D', '90AH', 'Zetta', 1, 410, 150],
  ['Acdelco ADR40HD', '40AH', 'Acdelco', 1, 230, 100],
];

// [produto, modelo, marca, peso de venda, custo, unidades típicas por item]
const SOM = [
  ['Pioneer TS-1360BR', 'Alto-falante 5 pol', 'Pioneer', 6, 95, 2],
  ['Pioneer TS-1760BR', 'Alto-falante 6 pol', 'Pioneer', 6, 115, 2],
  ['JBL Flex 6TRFX50', 'Alto-falante 6x9 pol', 'JBL', 4, 160, 2],
  ['JBL Multisystem 6TR5A', 'Alto-falante 6 pol', 'JBL', 4, 120, 2],
  ['JBL Subwoofer 12SW1', 'Subwoofer 12 pol', 'JBL', 2, 340, 1],
  ['Taramps DS 440x4', 'Módulo 4 canais', 'Taramps', 3, 185, 1],
  ['Taramps TS 800x4', 'Módulo 4 canais', 'Taramps', 2, 320, 1],
  ['Stetsom EX 1600', 'Módulo 1 canal', 'Stetsom', 2, 380, 1],
  ['Pioneer MVH-S218BT', 'Som automotivo Bluetooth', 'Pioneer', 4, 290, 1],
  ['Sony XAV-AX3000', 'Multimídia 6,95 pol', 'Sony', 2, 1450, 1],
  ['Pioneer DMH-Z5380TV', 'Multimídia 6,8 pol', 'Pioneer', 1, 2100, 1],
  ['Positron Cyber FX330', 'Alarme automotivo', 'Positron', 3, 210, 1],
  ['Taramps Cabo RCA 5m', 'Cabo RCA', 'Taramps', 3, 28, 1],
];

// [descrição, mão de obra mín, máx, % comissão]
const SERVICOS = {
  som: ['Instalação de som', 120, 250, 30],
  modulo: ['Instalação de módulo e subwoofer', 150, 300, 30],
  multimidia: ['Instalação de multimídia', 180, 350, 30],
  alarme: ['Instalação de alarme', 150, 220, 30],
  insulfilmeLaterais: ['Aplicação de insulfilme (laterais e traseiro)', 220, 380, 25],
  insulfilmeParabrisa: ['Aplicação de insulfilme (para-brisa)', 180, 260, 25],
};

const VEICULOS = ['Onix 2020', 'HB20 2019', 'Gol 2016', 'Corolla 2018', 'Strada 2022', 'Hilux 2017', 'Argo 2021',
  'Kwid 2022', 'Civic 2015', 'Saveiro 2014', 'T-Cross 2021', 'Compass 2019', 'Fiorino 2020', 'Ranger 2018'];

// Nomes inventados para fiado e garantia. Telefones com DDD 00 (não existe):
// o botão de WhatsApp da garantia nunca chama ninguém de verdade.
const NOMES = ['Ana Beatriz Rocha', 'Bruno Carvalho', 'Camila Duarte', 'Diego Fontes', 'Eduarda Matos', 'Fábio Nogueira',
  'Gabriela Pires', 'Henrique Salles', 'Isabela Teles', 'João Vitor Prado', 'Karina Lopes', 'Leonardo Brito', 'Mariana Seixas',
  'Nicolas Arruda', 'Olívia Campos', 'Paulo Henrique Dias', 'Renata Moura Lins', 'Sérgio Paiva', 'Tatiane Freitas',
  'Vinícius Amaral', 'Yasmin Correia', 'Wesley Barros', 'Larissa Quintela', 'Marcos Antunes'];
const RUAS = ['Rua das Acácias', 'Avenida dos Ipês', 'Rua Demonstração', 'Travessa Exemplo', 'Rua das Palmeiras', 'Avenida Central'];
const PROBLEMAS = ['Bateria não segura carga', 'Carro não dá partida pela manhã', 'Bateria estufada',
  'Descarrega com o carro parado', 'Luz de bateria acesa no painel'];

const MESES_PARCELAS = [[1, 30], [2, 8], [3, 15], [4, 6], [5, 5], [6, 12], [10, 24]];
// Sazonalidade mensal (jan..dez): Baterias com pico no fim de ano; Som com pico forte em nov/dez.
const SAZONAL_BATERIAS = [1.15, 1.05, 1.0, 0.95, 0.9, 0.9, 0.95, 1.0, 1.0, 1.05, 1.1, 1.25];
const SAZONAL_SOM = [0.9, 0.85, 0.9, 0.95, 1.0, 0.95, 1.0, 1.0, 1.0, 1.05, 1.25, 1.45];

const TAXAS_INICIAIS = {
  pix_pct: 0.5, debito_pct: 1.36, credito_avista_pct: 3.43,
  credito_2a6_pct: 2.36, credito_7a12_pct: 2.76, antecipacao_mes_pct: 1.96,
};

const todas = (chaves) => Object.fromEntries(chaves.map((k) => [k, true]));

// Logins com os MESMOS nomes que aparecem nas vendas e na comissão
// (VENDEDORES_BATERIA = Gustavo/Ismael, VENDEDOR_MAO_OBRA = Joel), para a demo
// não mostrar login de um nome e venda de outro. Só o e-mail é fictício.
export const USUARIOS = [
  { id: 1, name: 'Avaliador (demonstração)', email: 'avaliador@example.com', role: 'admin', permissoes: {} },
  { id: 2, name: 'Gustavo', email: 'gustavo@example.com', role: 'admin', permissoes: {} },
  {
    id: 3, name: 'Ismael', email: 'ismael@example.com', role: 'user',
    permissoes: todas(['home', 'estoque_baterias', 'tabela_precos', 'entrada_saida', 'reg_movimentacao', 'garantia',
      'consulta_garantia', 'emprestimos', 'linha_baterias', PERMISSAO_VER_CUSTO]),
  },
  {
    id: 4, name: 'Joel', email: 'joel@example.com', role: 'user',
    permissoes: todas(['home', 'estoque_som', 'orcamento', 'tabela_precos', 'entrada_saida', 'reg_movimentacao', 'linha_som']),
  },
];
const porId = Object.fromEntries(USUARIOS.map((u) => [u.id, u]));
const GESTOR = porId[2];

// ------------------------------------------------------------------ preços
const arred2 = (v) => Math.round(v * 100) / 100;
const acima5 = (v) => Math.ceil(v / 5) * 5;

/** À vista ≈ custo × 1,42 e parcelado ≈ à vista × 1,12, subindo de R$ 5 em R$ 5
 *  até passar na MESMA trava de margem mínima que as telas e a API usam. */
export function precosDe(custo) {
  let vista = acima5(custo * 1.42);
  let parcelado = acima5(vista * 1.12);
  for (let i = 0; i < 200 && !validarMargemMinima({ custo, valorVista: vista, valorParcelado: parcelado }).ok; i += 1) {
    vista += 5;
    parcelado += 5;
  }
  return { vista, parcelado };
}

function montarProduto(id, marcaId, [produto, modelo, , , custo], qtdMinima) {
  const { vista, parcelado } = precosDe(custo);
  return {
    id, produto, modelo, marca_id: marcaId, custo, valor_venda: vista, valor_vista: vista, valor_parcelado: parcelado,
    percentual_lucro: arred2(((vista - custo) / custo) * 100), qtd_minima: qtdMinima, qtd_inicial: qtdMinima * 2,
    entradas: 0, saidas: 0, em_estoque: null,
  };
}

/** entradas = Σ ENTRADA de compra; saidas = Σ SAIDA − Σ devolução de empréstimo
 *  (ENTRADA com garantia_id), exatamente como as rotas mantêm o cache. */
export function calcularCaches(produtos, movimentos) {
  const mapa = new Map(produtos.map((p) => [p.id, { entradas: 0, saidas: 0 }]));
  for (const m of movimentos) {
    const c = mapa.get(m.produto_id);
    if (m.tipo === 'SAIDA') c.saidas += m.quantidade;
    else if (m.garantia_id) c.saidas -= m.quantidade;
    else c.entradas += m.quantidade;
  }
  return produtos.map((p) => ({ ...p, ...mapa.get(p.id) }));
}

// ------------------------------------------------------------------ gerador
export function gerarDadosDemo({ hoje, senhaHash, semente = SEMENTE_PADRAO }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(hoje))) throw new Error(`hoje inválido: ${hoje} (esperado AAAA-MM-DD)`);
  if (!senhaHash) throw new Error('senhaHash é obrigatório.');
  const rnd = criarAleatorio(semente);
  const inicio = somarDias(hoje, -365 * ANOS_DE_HISTORICO);
  const ontem = somarDias(hoje, -1);
  const criadoEm = instante(inicio, 7, 30);

  // marcas
  const nomesMarcas = [...new Set([...BATERIAS, ...SOM].map((p) => p[2]))];
  const marcas = nomesMarcas.map((nome, i) => ({ id: i + 1, nome, ativo: true, created_at: criadoEm }));
  const marcaId = Object.fromEntries(marcas.map((m) => [m.nome, m.id]));

  // produtos (+ estado da simulação: saldo corrente, peso, corte do parado)
  const estoque = BATERIAS.map((def, i) => montarProduto(i + 1, marcaId[def[2]], def, def[3] >= 8 ? 6 : def[3] >= 4 ? 4 : 2));
  // Corte do parado nunca num domingo (loja fechada, a última entrada não aconteceria).
  const corteDe = (dias) => {
    const d = somarDias(hoje, -dias);
    return diaDaSemana(d) === 0 ? somarDias(d, -1) : d;
  };
  const simBaterias = estoque.map((p, i) => ({
    p, peso: BATERIAS[i][3], saldo: p.qtd_inicial, corte: BATERIAS[i][5] ? corteDe(BATERIAS[i][5]) : null,
  }));
  const estoqueSom = SOM.map((def, i) => ({
    ...montarProduto(i + 1, marcaId[def[2]], def, def[3] >= 4 ? 6 : 3),
    created_at: criadoEm, updated_at: criadoEm,
  }));
  const simSom = estoqueSom.map((p, i) => ({ p, peso: SOM[i][3], unidades: SOM[i][5], saldo: p.qtd_inicial }));

  const movimentacoes = [];
  const movimentacoesSom = [];
  const pedidos = [];
  const itens = [];
  const garantias = [];
  const conferencias = [];
  const itensConferencia = [];
  const devolucoesPorDia = new Map(); // dia -> [{ garantia, sim, quantidade }]

  // Baterias: quem lança é o próprio vendedor (Gustavo ou Ismael).
  const lancadorBaterias = () => porId[rnd.porPeso([[2, 50], [3, 50]])];
  const pendenteDesde = somarDias(hoje, -6);
  // Na última semana o Som é lançado só pelo Joel (não-admin): garante
  // pedidos na fila de Pendências de Verificação em qualquer dia de reset.
  const lancadorSom = (dia) => (dia >= pendenteDesde ? porId[4] : porId[rnd.porPeso([[2, 40], [4, 60]])]);
  /** Campos da fila de conferência: não-admin entra na fila; o que tem mais de
   *  uma semana já foi conferido pelo Gustavo (admin) no dia seguinte. */
  const filaVerificacao = (usuario, dia) => {
    if (usuario.role === 'admin') return { status_verificacao: null };
    if (dia >= pendenteDesde) return { status_verificacao: 'pendente' };
    return {
      status_verificacao: 'conferido', data_verificacao: instante(somarDias(dia, 1), 9, rnd.inteiro(0, 59)),
      verificado_por_user_id: GESTOR.id, verificado_por: GESTOR.email,
    };
  };

  const novaMovBateria = (campos) => {
    const mov = {
      id: movimentacoes.length + 1, garantia_id: null, motivo: null, vendedor: null, forma_pagamento: null, parcelas: null,
      status_pagamento: 'PAGO', data_pagamento: null, cliente_fiado: null, status_verificacao: null,
      data_verificacao: null, verificado_por_user_id: null, verificado_por: null, ...campos,
    };
    movimentacoes.push(mov);
    return mov;
  };
  const novaMovSom = (campos) => {
    const mov = { id: movimentacoesSom.length + 1, garantia_id: null, motivo: null, ...campos };
    movimentacoesSom.push(mov);
    return mov;
  };

  const repor = (sim, dia, nova, minimoExtra = 0) => {
    const lote = sim.p.qtd_minima * 2 + rnd.inteiro(2, 6) + minimoExtra;
    sim.saldo += lote;
    nova({
      produto_id: sim.p.id, tipo: 'ENTRADA', quantidade: lote, valor_final: sim.p.custo,
      data_movimentacao: instante(dia, 8, rnd.inteiro(0, 25)), user_id: GESTOR.id, created_by: GESTOR.email,
    });
  };

  // conferências de inventário (3 por linha, nunca num domingo)
  const diasConferencia = [400, 200, 45].map((n) => {
    const d = somarDias(hoje, -n);
    return diaDaSemana(d) === 0 ? somarDias(d, 1) : d;
  });
  const conferir = (linha, sims, dia) => {
    const usuario = linha === 'BATERIAS' ? porId[3] : porId[4];
    const id = conferencias.length + 1;
    const contaveis = sims.filter((s) => s.saldo > 0);
    const divergentes = new Set([rnd.escolher(contaveis).p.id, rnd.escolher(contaveis).p.id]);
    for (const s of sims) {
      const diverge = divergentes.has(s.p.id);
      itensConferencia.push({
        id: itensConferencia.length + 1, conferencia_id: id, produto_id: s.p.id, linha, qtd_sistema: s.saldo,
        qtd_contada: diverge ? s.saldo - 1 : s.saldo, conferido: true, conferido_at: instante(dia, 7, rnd.inteiro(10, 50)),
      });
    }
    conferencias.push({
      id, linha, status: 'FINALIZADA', user_id: usuario.id, created_by: usuario.email, created_at: instante(dia, 7, 0),
      finalizada_at: instante(dia, 7, 55), finalizada_por_id: GESTOR.id, finalizada_por: GESTOR.email,
      total_itens: sims.length, total_conferidos: sims.length, total_divergencias: divergentes.size,
    });
  };

  const precoPorForma = (p, forma) => (forma === null || forma.startsWith('credito') || forma.startsWith('Crédito')
    ? p.valor_parcelado : p.valor_vista);

  for (let dia = inicio; dia <= ontem; dia = somarDias(dia, 1)) {
    // devoluções de empréstimo agendadas para o dia (ANTES do domingo: a
    // devolução marcada num domingo também precisa acontecer)
    for (const { garantia, sim, quantidade } of devolucoesPorDia.get(dia) ?? []) {
      sim.saldo += quantidade;
      novaMovBateria({
        produto_id: sim.p.id, garantia_id: garantia.id, tipo: 'ENTRADA', quantidade, valor_final: 0,
        motivo: `Devolução empréstimo garantia #${garantia.id}`, data_movimentacao: instante(dia, 9, 30),
      });
    }

    const dow = diaDaSemana(dia);
    if (dow === 0) continue; // loja fechada no domingo
    const anos = diferencaDias(inicio, dia) / 365;
    const fatorDia = dow === 6 ? 0.55 : 1;
    const crescimento = 1 + 0.12 * anos;

    if (diasConferencia.includes(dia)) {
      conferir('BATERIAS', simBaterias, dia);
      conferir('SOM', simSom, dia);
    }

    // ---------------- Baterias: reposição, garantias e vendas
    for (const s of simBaterias) {
      if (s.corte && dia > s.corte) continue;
      if (s.corte && dia === s.corte) {
        repor(s, dia, novaMovBateria, 2); // última entrada: deixa o SKU parado com saldo
        continue;
      }
      if (s.saldo <= s.p.qtd_minima) repor(s, dia, novaMovBateria);
    }

    // Mais garantias nos últimos 40 dias (e quase todo dia na última semana):
    // são elas que ficam abertas, em cada fase e com empréstimo ativo, nas
    // telas de Consulta de Garantia e Empréstimos.
    const idade = diferencaDias(dia, hoje);
    if (rnd.proximo() < (idade <= 7 ? 0.8 : idade <= 40 ? 0.45 : 0.08)) {
      const candidatos = simBaterias.filter((s) => !s.corte || dia < s.corte);
      const sim = rnd.escolher(candidatos);
      const id = garantias.length + 1;
      const status = idade > 35 ? 'FINALIZADA' : idade > 20 ? 'EM_LOJA' : idade > 7 ? 'RECOLHIDA' : 'AGUARDANDO_ENVIO';
      const diaFim = status === 'FINALIZADA' ? somarDias(dia, rnd.inteiro(21, Math.min(35, idade - 1))) : null;
      const comResultado = status === 'FINALIZADA' || status === 'EM_LOJA';
      const resultado = comResultado ? rnd.porPeso([['NOVA', 6], ['MESMA', 4]]) : null;
      const compra = somarDias(dia, -rnd.inteiro(30, 300));
      const garantia = {
        id, cliente_nome: rnd.escolher(NOMES), cliente_documento: null,
        cliente_telefone: `(00) 9${rnd.inteiro(1000, 9999)}-${rnd.inteiro(1000, 9999)}`,
        cliente_endereco: `${rnd.escolher(RUAS)}, ${rnd.inteiro(10, 999)} (endereço fictício)`,
        produto_codigo: sim.p.produto.split(' ').find((t) => /\d/.test(t)) ?? sim.p.produto,
        produto_descricao: `${sim.p.produto} ${sim.p.modelo}`, estoque_id: sim.p.id,
        data_abertura: instante(dia, rnd.inteiro(8, 17), rnd.inteiro(0, 59)), data_limite: null, data_contato: null,
        data_compra: instante(compra < inicio ? inicio : compra, 12), status, descricao_problema: rnd.escolher(PROBLEMAS),
        resultado,
        laudo: resultado === 'NOVA' ? 'Defeito de fabricação confirmado; bateria substituída.'
          : resultado === 'MESMA' ? 'Bateria sem defeito; recarregada e testada.' : null,
        emprestimo_produto_id: null, emprestimo_quantidade: null, emprestimo_devolvido: false, emprestimo_devolvido_at: null,
        created_at: null, updated_at: null,
      };
      garantia.created_at = garantia.data_abertura;
      garantia.updated_at = diaFim ? instante(diaFim, 10) : garantia.data_abertura;
      // empréstimo em 40% das garantias (60% nas recentes), com uma bateria da mesma amperagem que tenha saldo
      const emprestavel = simBaterias.find((s) => s.p.modelo === sim.p.modelo && s.saldo > 1 && (!s.corte || dia < s.corte));
      if (emprestavel && rnd.proximo() < (idade <= 40 ? 0.6 : 0.4)) {
        emprestavel.saldo -= 1;
        Object.assign(garantia, { emprestimo_produto_id: emprestavel.p.id, emprestimo_quantidade: 1 });
        novaMovBateria({
          produto_id: emprestavel.p.id, garantia_id: id, tipo: 'SAIDA', quantidade: 1, valor_final: 0,
          motivo: `Empréstimo garantia #${id}`, data_movimentacao: garantia.data_abertura,
        });
        if (diaFim) {
          garantia.emprestimo_devolvido = true;
          garantia.emprestimo_devolvido_at = instante(diaFim, 9, 30);
          const lista = devolucoesPorDia.get(diaFim) ?? [];
          lista.push({ garantia, sim: emprestavel, quantidade: 1 });
          devolucoesPorDia.set(diaFim, lista);
        }
      }
      garantias.push(garantia);
    }

    const vendas = rnd.poisson(7 * SAZONAL_BATERIAS[mesDe(dia) - 1] * fatorDia * crescimento);
    for (let v = 0; v < vendas; v += 1) {
      const disponiveis = simBaterias.filter((s) => s.saldo > 0 && (!s.corte || dia < s.corte));
      if (!disponiveis.length) break;
      const sim = rnd.porPeso(disponiveis.map((s) => [s, s.peso]));
      const quantidade = Math.min(sim.saldo, rnd.proximo() < 0.88 ? 1 : 2);
      const usuario = lancadorBaterias();
      const fiado = rnd.proximo() < 0.04;
      const forma = fiado ? null : rnd.porPeso([['pix', 40], ['dinheiro', 12], ['debito', 20], ['credito', 28]]);
      const momento = instante(dia, rnd.inteiro(8, 17), rnd.inteiro(0, 59));
      const quitado = fiado && diferencaDias(dia, hoje) > 30;
      sim.saldo -= quantidade;
      novaMovBateria({
        produto_id: sim.p.id, tipo: 'SAIDA', quantidade, valor_final: precoPorForma(sim.p, forma),
        vendedor: usuario.name, forma_pagamento: forma,
        parcelas: forma === 'credito' ? rnd.porPeso(MESES_PARCELAS) : null,
        status_pagamento: fiado && !quitado ? 'FIADO' : 'PAGO',
        data_pagamento: quitado ? instante(somarDias(dia, rnd.inteiro(3, 25)), 15) : null,
        cliente_fiado: fiado ? rnd.escolher(NOMES) : null,
        data_movimentacao: momento, user_id: usuario.id, created_by: usuario.email, ...filaVerificacao(usuario, dia),
      });
    }

    // ---------------- Som: reposição, pedidos e saídas avulsas
    for (const s of simSom) if (s.saldo <= s.p.qtd_minima) repor(s, dia, novaMovSom);

    const qtdPedidos = rnd.poisson(1.4 * SAZONAL_SOM[mesDe(dia) - 1] * fatorDia * crescimento);
    for (let k = 0; k < qtdPedidos; k += 1) {
      const usuario = lancadorSom(dia);
      const id = pedidos.length + 1;
      const criado = instante(dia, rnd.inteiro(8, 17), rnd.inteiro(0, 59));
      const formaBase = rnd.porPeso([['PIX', 35], ['Dinheiro', 10], ['Débito', 20], ['Crédito', 35]]);
      const parcelas = formaBase === 'Crédito' ? rnd.porPeso(MESES_PARCELAS) : null;
      const forma = formaBase === 'Crédito' ? (parcelas === 1 ? 'Crédito à vista' : `Crédito ${parcelas}x`) : formaBase;
      const linhas = [];
      let comProduto = false;

      const tipoPedido = rnd.porPeso([['instalacao', 45], ['insulfilme', 25], ['balcao', 20], ['alarme', 10]]);
      const escolhidos = new Set();
      const qtdProdutos = tipoPedido === 'insulfilme' ? 0 : tipoPedido === 'alarme' ? 1 : rnd.inteiro(1, 3);
      for (let i = 0; i < qtdProdutos; i += 1) {
        const opcoes = simSom.filter((s) => s.saldo > 0 && !escolhidos.has(s.p.id)
          && (tipoPedido === 'alarme' ? s.p.modelo === 'Alarme automotivo' : s.p.modelo !== 'Alarme automotivo'));
        if (!opcoes.length) break;
        const sim = rnd.porPeso(opcoes.map((s) => [s, s.peso]));
        escolhidos.add(sim.p.id);
        const quantidade = Math.min(sim.saldo, sim.unidades);
        const valorUnit = precoPorForma(sim.p, forma);
        sim.saldo -= quantidade;
        comProduto = true;
        novaMovSom({
          produto_id: sim.p.id, tipo: 'SAIDA', quantidade, valor_final: valorUnit, motivo: `Pedido Som #${id}`,
          data_movimentacao: criado, user_id: usuario.id, created_by: usuario.email,
        });
        linhas.push({
          tipo: 'PRODUTO', produto_id: sim.p.id, descricao: `${sim.p.produto} - ${sim.p.modelo}`, quantidade,
          valor_unit: valorUnit, valor_total: arred2(quantidade * valorUnit), mao_obra_unit: null, mao_obra_total: null,
          percentual_comissao: null, baixa_estoque: true,
        });
      }

      const servicos = [];
      if (tipoPedido === 'insulfilme') {
        servicos.push(SERVICOS.insulfilmeLaterais);
        if (rnd.proximo() < 0.4) servicos.push(SERVICOS.insulfilmeParabrisa);
      } else if (tipoPedido === 'alarme' && comProduto) {
        servicos.push(SERVICOS.alarme);
      } else if (tipoPedido === 'instalacao' && comProduto) {
        const temMultimidia = linhas.some((l) => l.descricao.includes('Multimídia'));
        const temModulo = linhas.some((l) => /Módulo|Subwoofer/.test(l.descricao));
        servicos.push(temMultimidia ? SERVICOS.multimidia : temModulo ? SERVICOS.modulo : SERVICOS.som);
      }
      for (const [descricao, min, max, pct] of servicos) {
        const mo = acima5(rnd.inteiro(min, max));
        linhas.push({
          tipo: 'MAO_OBRA', produto_id: null, descricao, quantidade: 1, valor_unit: 0, valor_total: 0,
          mao_obra_unit: mo, mao_obra_total: mo, percentual_comissao: pct, baixa_estoque: false,
        });
      }
      if (!linhas.length) continue; // sem estoque para montar o pedido: não houve venda

      const totalProdutos = arred2(linhas.reduce((s, l) => s + l.valor_total, 0));
      const maoObra = arred2(linhas.reduce((s, l) => s + (l.mao_obra_total ?? 0), 0));
      const comissao = arred2(linhas.reduce((s, l) => s + ((l.mao_obra_total ?? 0) * (l.percentual_comissao ?? 0)) / 100, 0));
      pedidos.push({
        id, veiculo: tipoPedido === 'balcao' ? null : rnd.escolher(VEICULOS),
        valor_total: arred2(totalProdutos + maoObra), valor_mao_obra: maoObra > 0 ? maoObra : null,
        valor_mao_obra_insulfilme: null, comissao_joel: maoObra > 0 ? comissao : null,
        forma_pagamento: forma, parcelas, user_id: usuario.id, created_by: usuario.email, created_at: criado,
        ...filaVerificacao(usuario, dia),
      });
      for (const l of linhas) itens.push({ id: itens.length + 1, pedido_id: id, ...l });
    }

    for (let k = rnd.poisson(0.15 * fatorDia); k > 0; k -= 1) {
      const opcoes = simSom.filter((s) => s.saldo > 0);
      if (!opcoes.length) break;
      const sim = rnd.porPeso(opcoes.map((s) => [s, s.peso]));
      sim.saldo -= 1;
      novaMovSom({
        produto_id: sim.p.id, tipo: 'SAIDA', quantidade: 1, valor_final: sim.p.valor_vista,
        data_movimentacao: instante(dia, rnd.inteiro(8, 17), rnd.inteiro(0, 59)), user_id: GESTOR.id, created_by: GESTOR.email,
      });
    }
  }

  const estoqueFinal = calcularCaches(estoque, movimentacoes);
  const estoqueSomFinal = calcularCaches(estoqueSom, movimentacoesSom);
  // Conferência interna: o saldo do cache tem de ser o saldo simulado (nunca negativo).
  for (const [lista, sims] of [[estoqueFinal, simBaterias], [estoqueSomFinal, simSom]]) {
    for (const p of lista) {
      const saldo = p.qtd_inicial + p.entradas - p.saidas;
      const sim = sims.find((s) => s.p.id === p.id);
      if (saldo !== sim.saldo || saldo < 0) throw new Error(`Saldo inconsistente no produto ${p.produto}: ${saldo} × ${sim.saldo}`);
    }
  }

  return {
    hoje, inicio, ontem,
    marca: marcas,
    user: USUARIOS.map((u) => ({
      id: u.id, name: u.name, email: u.email, role: u.role, password: senhaHash,
      permissoes: JSON.stringify(u.permissoes), created_at: criadoEm, updated_at: criadoEm,
    })),
    estoque: estoqueFinal,
    estoque_som: estoqueSomFinal,
    movimentacoes,
    movimentacoes_som: movimentacoesSom,
    pedido_som: pedidos,
    pedido_som_item: itens,
    garantias,
    conferencia_estoque: conferencias,
    conferencia_item: itensConferencia,
    comissao_config: [{
      id: 1, valor_bateria: 15, percentual_mao_obra: 30, percentual_insulfilme: 25, updated_at: criadoEm, updated_by: GESTOR.email,
    }],
    taxas_config: [{ id: 1, ...TAXAS_INICIAIS, updated_at: criadoEm, updated_by: GESTOR.email }],
  };
}
