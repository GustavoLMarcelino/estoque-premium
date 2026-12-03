// Grava o resultado de gerarDadosDemo: APAGA todas as tabelas e insere tudo de
// novo. Recebe o client (de preferência a `tx` de uma transação, para o banco
// nunca ficar pela metade). Só usa deleteMany/createMany, que funcionam igual
// no MySQL do demo e no SQLite dos testes.

/** Ordem de carga: pai antes de filho (garantias e movimentacoes apontam para estoque etc.). */
export const ORDEM_CARGA = [
  'user', 'marca', 'estoque', 'estoque_som', 'garantias', 'movimentacoes', 'movimentacoes_som',
  'pedido_som', 'pedido_som_item', 'conferencia_estoque', 'conferencia_item', 'comissao_config', 'taxas_config',
];
// Tabelas que o seed não popula mas precisa esvaziar: o fechamento de comissão
// é criado pelo próprio app no primeiro acesso, e a auditoria nasce das edições.
const SO_LIMPEZA = ['venda_auditoria', 'comissao_periodo_item', 'comissao_periodo'];

export async function gravarDadosDemo(client, dados, { lote = 1000 } = {}) {
  for (const tabela of [...SO_LIMPEZA, ...[...ORDEM_CARGA].reverse()]) {
    await client[tabela].deleteMany();
  }
  const contagem = {};
  for (const tabela of ORDEM_CARGA) {
    const linhas = dados[tabela];
    for (let i = 0; i < linhas.length; i += lote) {
      await client[tabela].createMany({ data: linhas.slice(i, i + lote) });
    }
    contagem[tabela] = linhas.length;
  }
  return contagem;
}
