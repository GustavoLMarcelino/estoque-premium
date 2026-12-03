/**
 * Seed do AMBIENTE DE DEMONSTRAÇÃO (banco premium_demo, dados 100% fictícios).
 *
 * APAGA TODAS AS TABELAS do banco apontado e semeia ~3 anos de histórico
 * relativo ao dia de hoje (ver scripts/demo/gerarDadosDemo.mjs).
 *
 * Rodar (na EC2, normalmente pelo reset-demo.sh):
 *   DOTENV_CONFIG_PATH=<.env do demo> node scripts/seed-demo.mjs --confirmo-apagar-demo [--hoje=AAAA-MM-DD]
 *
 * O .env do demo precisa de DATABASE_URL_MYSQL (premium_demo) e DEMO_SENHA (a
 * senha de todos os usuários fictícios, inclusive avaliador@example.com).
 *
 * TRAVAS (scripts/demo/travaDemo.mjs), nesta ordem, todas antes de escrever:
 *   1. sem --confirmo-apagar-demo, recusa;
 *   2. a URL tem de ser banco premium_demo E usuário premium_demo — sem o
 *      DOTENV_CONFIG_PATH o dotenv carrega o .env da PRODUÇÃO, e é aqui que
 *      isso para;
 *   3. já conectado, CURRENT_USER() e DATABASE() precisam confirmar o demo.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { verificarUrlDemo, verificarConexaoDemo } from './demo/travaDemo.mjs';
import { gerarDadosDemo } from './demo/gerarDadosDemo.mjs';
import { gravarDadosDemo } from './demo/gravarDadosDemo.mjs';
import { diaBRT } from '../src/utils/fusoBrasilia.js';

function abortar(motivo) {
  console.error(`Seed do demo RECUSADO: ${motivo}\nNada foi alterado.`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (!args.includes('--confirmo-apagar-demo')) {
  abortar('falta --confirmo-apagar-demo (o seed apaga TODAS as tabelas do banco demo).');
}
try {
  verificarUrlDemo(process.env.DATABASE_URL_MYSQL);
} catch (e) {
  abortar(e.message);
}
const senha = process.env.DEMO_SENHA;
if (!senha || senha.length < 8) abortar('defina DEMO_SENHA (mínimo 8 caracteres) no .env do demo.');

const hojeArg = args.find((a) => a.startsWith('--hoje='))?.slice('--hoje='.length);
const hoje = hojeArg ?? diaBRT(new Date());

// Só depois das travas o client é carregado (client MySQL direto, como o
// schema.mysql.prisma: o demo roda no RDS, nunca no SQLite).
const { PrismaClient } = await import('../../node_modules/.prisma/client-mysql/index.js');
const prisma = new PrismaClient();

try {
  const quem = await verificarConexaoDemo(prisma);
  console.log(`✓ Conectado como ${quem.usuario} no banco ${quem.banco}.`);
  const inicioMs = Date.now();
  const dados = gerarDadosDemo({ hoje, senhaHash: await bcrypt.hash(senha, 12) });
  console.log(`Gerado: histórico de ${dados.inicio} a ${dados.ontem} (hoje = ${hoje}).`);
  const contagem = await prisma.$transaction((tx) => gravarDadosDemo(tx, dados), { timeout: 600_000, maxWait: 30_000 });
  for (const [tabela, n] of Object.entries(contagem)) console.log(`  ${tabela.padEnd(22)} ${n}`);
  console.log(`✓ Seed do demo concluído em ${((Date.now() - inicioMs) / 1000).toFixed(1)}s.`);
} catch (e) {
  console.error('Seed do demo FALHOU (a transação desfaz o que tiver sido escrito):', e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
