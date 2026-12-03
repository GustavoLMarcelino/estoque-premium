// Trava do seed do ambiente de demonstração. O seed APAGA todas as tabelas
// antes de semear: rodar contra a produção destruiria a loja. Duas camadas,
// as duas obrigatórias:
//   1. verificarUrlDemo — ANTES de conectar: a URL precisa apontar para o
//      banco premium_demo com o usuário premium_demo (allowlist exata).
//   2. verificarConexaoDemo — DEPOIS de conectar e ANTES de qualquer escrita:
//      pergunta ao próprio MySQL quem é o usuário e qual é o banco. Pega o
//      caso em que a URL "parece" certa mas a conexão vai parar em outro lugar.

export const BANCO_DEMO = 'premium_demo';
export const USUARIO_DEMO = 'premium_demo';

/** Recusa (lança) qualquer URL que não seja mysql://premium_demo:…@…/premium_demo. */
export function verificarUrlDemo(url) {
  let u;
  try {
    u = new URL(String(url || ''));
  } catch {
    throw new Error('DATABASE_URL_MYSQL ausente ou inválida.');
  }
  if (u.protocol !== 'mysql:') {
    throw new Error(`DATABASE_URL_MYSQL precisa ser mysql:// (recebido ${u.protocol}).`);
  }
  const banco = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (banco !== BANCO_DEMO) {
    throw new Error(`A URL aponta para o banco "${banco}"; o seed só roda em "${BANCO_DEMO}".`);
  }
  const usuario = decodeURIComponent(u.username);
  if (usuario !== USUARIO_DEMO) {
    throw new Error(`A URL conecta como "${usuario}"; o seed só roda como "${USUARIO_DEMO}".`);
  }
}

/** Confere, na conexão já aberta, CURRENT_USER() e DATABASE(). Lança se não for o demo. */
export async function verificarConexaoDemo(prisma) {
  const [linha] = await prisma.$queryRaw`SELECT CURRENT_USER() AS usuario, DATABASE() AS banco`;
  const usuario = String(linha?.usuario || '').split('@')[0];
  const banco = String(linha?.banco || '');
  if (usuario !== USUARIO_DEMO || banco !== BANCO_DEMO) {
    throw new Error(`Conexão aberta como ${linha?.usuario} no banco ${banco}; esperado ${USUARIO_DEMO} em ${BANCO_DEMO}.`);
  }
  return { usuario: linha.usuario, banco };
}
