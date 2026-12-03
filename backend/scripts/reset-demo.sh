#!/usr/bin/env bash
# Reset do AMBIENTE DE DEMONSTRAÇÃO (banco premium_demo). SÓ MANUAL: não há
# entrada no crontab (como ligar um cron depois: DEMO.md).
#
#   bash backend/scripts/reset-demo.sh --confirmo-apagar-demo
#
# O que faz, nesta ordem:
#   1. trava: a URL do .env do demo tem de ser usuário premium_demo no banco
#      premium_demo, e as saídas do StockMind têm de ficar FORA do repositório
#      (dentro dele estão os arquivos que a produção lê);
#   2. para o processo PM2 do demo (ninguém escreve no meio do reset);
#   3. recria o schema: apaga as tabelas do premium_demo e cria de novo a
#      partir do schema.mysql.prisma (prisma migrate diff + db execute; o
#      mysqldump do schema da produção exigiria SELECT lá);
#   4. seed (scripts/seed-demo.mjs, que repete as travas já conectado);
#   5. StockMind em modo demonstração (--sem-excel) gravando na pasta do demo,
#      e zera as chegadas manuais do demo;
#   6. religa o processo PM2 do demo (também se algo falhar) e confere o health.
#
# Variáveis (opcionais):
#   DEMO_ENV  .env do demo   (padrão: ~/premium-demo/.env)
#   PYTHON    Python do venv (padrão: ~/venv/bin/python)
set -euo pipefail

PROCESSO_DEMO=estoque-premium-demo
DEMO_ENV="${DEMO_ENV:-$HOME/premium-demo/.env}"
PYTHON="${PYTHON:-$HOME/venv/bin/python}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

falhar() {
  echo "Reset do demo RECUSADO: $*" >&2
  exit 1
}
etapa() { printf '\n=== %s\n' "$*"; }

# Valor de VAR no .env do demo, sem aspas em volta (vazio se não existir).
ler_env() {
  local linha
  linha="$(grep -E "^$1=" "$DEMO_ENV" | tail -n 1)" || return 0
  linha="${linha#*=}"
  linha="${linha%\"}"; linha="${linha#\"}"
  linha="${linha%\'}"; linha="${linha#\'}"
  printf '%s' "$linha"
}

# Caminho absoluto e fora do repositório (dentro dele ficam os da produção).
fora_do_repo() {
  [[ "$2" == /* ]] || falhar "$1 precisa ser caminho absoluto (recebido: '$2')."
  [[ "$2" != "$REPO"/* ]] || falhar "$1 aponta para dentro do repositório ($2): esses são os arquivos da produção."
}

# ---------------------------------------------------------------- 1. travas
[[ "${1:-}" == "--confirmo-apagar-demo" ]] \
  || falhar "falta --confirmo-apagar-demo (o reset apaga TODAS as tabelas do banco demo)."
[[ -f "$DEMO_ENV" ]] || falhar "não achei o .env do demo em $DEMO_ENV (defina DEMO_ENV)."

URL="$(ler_env DATABASE_URL_MYSQL)"
[[ "$URL" =~ ^mysql://premium_demo:[^@]+@[^/]+/premium_demo(\?.*)?$ ]] \
  || falhar "DATABASE_URL_MYSQL de $DEMO_ENV não é usuário premium_demo no banco premium_demo."

PREVISAO="$(ler_env STOCKMIND_PREVISAO_PATH)"
CHEGADAS="$(ler_env STOCKMIND_CHEGADAS_PATH)"
fora_do_repo STOCKMIND_PREVISAO_PATH "$PREVISAO"
fora_do_repo STOCKMIND_CHEGADAS_PATH "$CHEGADAS"
[[ "$(basename "$PREVISAO")" == previsao_atual.json ]] \
  || falhar "STOCKMIND_PREVISAO_PATH tem de terminar em previsao_atual.json (é o nome que o StockMind grava)."
PORTA="$(ler_env PORT)"
PORTA="${PORTA:-3001}"
CA="$REPO/backend/prisma/rds-ca.pem"
[[ -f "$CA" ]] || falhar "não achei o certificado do RDS em $CA."
[[ -x "$PYTHON" ]] || falhar "não achei o Python do venv em $PYTHON (defina PYTHON)."
# O binário instalado pelo npm ci, nunca `npx`: se faltasse, o npx baixaria
# e rodaria um pacote da internet na hora.
PRISMA="$REPO/node_modules/.bin/prisma"
[[ -x "$PRISMA" ]] || falhar "não achei o Prisma em $PRISMA (rode npm ci na raiz do repositório)."

exec 9>/tmp/reset-demo.lock
flock -n 9 || falhar "já existe outro reset do demo rodando."

# Daqui em diante, qualquer coisa que leia DATABASE_URL_MYSQL (Prisma CLI,
# dotenv) enxerga o demo: variável já exportada não é sobrescrita por .env.
export DATABASE_URL_MYSQL="$URL"
TMP="$(mktemp -d)"

# ------------------------------------------------------------ 2. para o demo
PARADO=0
religar() {
  local status=$?
  rm -rf "$TMP"
  if [[ "$PARADO" == 1 ]]; then
    etapa "6. Religando $PROCESSO_DEMO"
    pm2 restart "$PROCESSO_DEMO" >/dev/null && sleep 5 \
      && curl -fsS "http://localhost:$PORTA/api/health" && echo \
      || { echo "ATENÇÃO: $PROCESSO_DEMO não respondeu no health (porta $PORTA)." >&2; status=1; }
  fi
  if [[ "$status" == 0 ]]; then echo "✓ Reset do demo concluído."; else echo "Reset do demo FALHOU (status $status)." >&2; fi
  exit "$status"
}
trap religar EXIT

if pm2 describe "$PROCESSO_DEMO" >/dev/null 2>&1; then
  etapa "2. Parando $PROCESSO_DEMO"
  pm2 stop "$PROCESSO_DEMO" >/dev/null
  PARADO=1
else
  etapa "2. $PROCESSO_DEMO não existe no PM2 (primeira carga?): seguindo sem parar nada"
fi

# ---------------------------------------------------------- 3. recria schema
# A URL chega ao Prisma pela DATABASE_URL_MYSQL exportada (datasource do
# schema.mysql.prisma), nunca por --url: na linha de comando a senha ficaria
# visível no `ps`. O sslcert=rds-ca.pem relativo resolve na pasta do schema.
etapa "3. Recriando o schema do premium_demo"
cd "$REPO/backend"
SCHEMA=prisma/schema.mysql.prisma
"$PRISMA" migrate diff --from-schema-datasource "$SCHEMA" --to-empty --script > "$TMP/apagar.sql"
"$PRISMA" migrate diff --from-empty --to-schema-datamodel "$SCHEMA" --script > "$TMP/criar.sql"
if grep -qE '^(DROP|ALTER)' "$TMP/apagar.sql"; then
  "$PRISMA" db execute --schema "$SCHEMA" --file "$TMP/apagar.sql"
fi
"$PRISMA" db execute --schema "$SCHEMA" --file "$TMP/criar.sql"
echo "Tabelas criadas: $(grep -c '^CREATE TABLE' "$TMP/criar.sql")"

# ------------------------------------------------------------------ 4. seed
etapa "4. Seed"
DOTENV_CONFIG_PATH="$DEMO_ENV" node scripts/seed-demo.mjs --confirmo-apagar-demo

# -------------------------------------------------------------- 5. StockMind
etapa "5. StockMind (modo demonstração)"
cd "$REPO/stockmind"
# O usuário premium_demo exige SSL (REQUIRE SSL): o PyMySQL recebe o CA pela URL.
DATABASE_URL="${URL%%\?*}?ssl_ca=$CA" "$PYTHON" scripts/gerar_previsao_producao.py \
  --sem-excel --saida-dir "$(dirname "$PREVISAO")"
mkdir -p "$(dirname "$CHEGADAS")"
printf '{}\n' > "$CHEGADAS"
