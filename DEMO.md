# Ambiente de demonstração

Cópia do Estoque Premium + StockMind com **dados 100% fictícios**, para a avaliação do TCC. Roda na mesma EC2 e no mesmo RDS da produção, mas com banco, usuário MySQL, processo e subdomínio próprios.

## Índice

- [Como fica isolado da produção](#como-fica-isolado-da-produção)
- [Logins](#logins)
- [Reset (manual)](#reset-manual)
- [Ligar um cron depois](#ligar-um-cron-depois)
- [Registro: criação do banco e do usuário (02/12/2026)](#registro-criação-do-banco-e-do-usuário-02122026)
- [Implantação na EC2 (passo a passo)](#implantação-na-ec2-passo-a-passo)
- [Desfazer tudo](#desfazer-tudo)

---

## Como fica isolado da produção

| | Produção | Demonstração |
|---|---|---|
| Endereço | `premiumbateriasbv.com.br` (e `www.`) | `demo.premiumbateriasbv.com.br` |
| Processo PM2 / porta | `estoque-premium` / 3000 | `estoque-premium-demo` / 3001 |
| `.env` | `backend/.env` | `~/premium-demo/.env` (fora do repositório), via `DOTENV_CONFIG_PATH` |
| Banco (RDS) | `premium_baterias` | `premium_demo` |
| Usuário MySQL | o da produção | `premium_demo`, com permissão **só** em `premium_demo.*` |
| Previsão do StockMind | `stockmind/saida/previsao_atual.json` | pasta do demo, fora do repositório (`STOCKMIND_PREVISAO_PATH`) |
| Código e build do frontend | `/var/www/estoque-premium` | o **mesmo** (um deploy atualiza os dois) |

Mesmo que algo aponte errado, o usuário `premium_demo` não lê nem escreve na produção: o MySQL recusa (testado em 02/12/2026).

O frontend é o mesmo build. Ele sabe que está no demo pelo hostname (`demo.`): mostra o banner "Ambiente de demonstração — dados fictícios", manda `/` para `/login` e troca o texto do Dashboard Inteligente para "histórico fictício". Por ser o mesmo build, o `frontend/.env` da EC2 **não pode ter `VITE_API_URL`**: com ela, o demo chamaria a API da produção (ver o passo 2 da implantação).

O seed (`backend/scripts/seed-demo.mjs`) e o reset (`backend/scripts/reset-demo.sh`) recusam rodar se a URL do banco não for exatamente o usuário `premium_demo` no banco `premium_demo`. O seed confere de novo depois de conectar (`CURRENT_USER()` e `DATABASE()`).

## Logins

Todos com a mesma senha, a `DEMO_SENHA` do `.env` do demo.

| E-mail | Nome | Papel |
|---|---|---|
| `avaliador@example.com` | Avaliador (demonstração) | admin — **é o que vai para o avaliador** |
| `gustavo@example.com` | Gustavo | admin |
| `ismael@example.com` | Ismael | Baterias, com custo |
| `joel@example.com` | Joel | Som |

Os nomes batem com os vendedores das vendas e da comissão (Gustavo e Ismael nas Baterias, Joel na mão de obra do Som). Todo o resto é fictício: clientes, telefones `(00) 9XXXX-XXXX`, endereços marcados "(endereço fictício)", CPF vazio. O histórico cobre 3 anos até a véspera do reset e muda de data a cada reset, mantendo o mesmo desenho.

## Reset (manual)

Apaga tudo do `premium_demo` e recria do zero. **Só roda à mão**: não há entrada no crontab. Rodar antes de mandar o link para o avaliador e sempre que quiser limpar o que foi mexido (inclusive se a senha do avaliador tiver sido trocada).

```bash
cd /var/www/estoque-premium
bash backend/scripts/reset-demo.sh --confirmo-apagar-demo
```

O que ele faz:

1. confere a URL do `.env` do demo e se as saídas do StockMind estão fora do repositório;
2. para o `estoque-premium-demo` no PM2;
3. apaga as tabelas do `premium_demo` e cria de novo a partir do `schema.mysql.prisma`;
4. roda o seed (≈ 8 mil movimentações, 1,4 mil pedidos de Som, garantias, empréstimos, conferências, produtos parados);
5. gera a previsão do StockMind em modo demonstração (`--sem-excel`: só as movimentações do `premium_demo`, com os mesmos `.pkl` da produção) e zera as chegadas manuais do demo;
6. religa o processo (também se algo falhar) e confere `http://localhost:3001/api/health`.

O demo fica fora do ar durante o reset (alguns minutos). Se falhar no meio, basta rodar de novo.

Variáveis opcionais: `DEMO_ENV` (outro caminho para o `.env` do demo) e `PYTHON` (padrão `~/venv/bin/python`).

**Atenção — Prisma é `devDependency`.** O reset e o deploy usam o binário `node_modules/.bin/prisma`, instalado pelo `npm ci` na raiz. Se o shell da EC2 (ou do CI) passar a ter `NODE_ENV=production` ou `npm config set omit=dev`, o `npm ci` deixa de instalar o Prisma. Aí o reset recusa ("não achei o Prisma") e o `npx prisma generate` do deploy tentaria baixar o pacote da internet. Antes de mudar isso, mover o `prisma` para `dependencies` (commit próprio).

### Por que o schema vem do Prisma e não de um dump da produção

O plano era copiar o schema da produção com `mysqldump --no-data`, mas ele exige `SELECT` nas tabelas, e o usuário de leitura de schema não tinha (de propósito). Por isso o reset gera o DDL com `prisma migrate diff` a partir do `schema.mysql.prisma`, que é a fonte que o deploy usa.

Diferença conhecida: o Prisma cria as 16 tabelas com collation `utf8mb4_unicode_ci`. Na produção, 13 tabelas são `utf8mb4_unicode_ci` e 3 são `utf8mb4_0900_ai_ci`. Para os dados fictícios do demo isso não muda nada visível.

## Ligar um cron depois

Se um dia o reset tiver de ser automático (por exemplo, todo dia às 4h), na EC2:

```bash
crontab -e
```

e acrescentar (o cron não carrega o `PATH` do shell: ajuste para onde estão `node`, `npx` e `pm2`, que `which node` mostra):

```cron
PATH=/usr/local/bin:/usr/bin:/bin
0 4 * * * cd /var/www/estoque-premium && bash backend/scripts/reset-demo.sh --confirmo-apagar-demo >> /home/ubuntu/premium-demo/reset.log 2>&1
```

O script já tem trava contra duas execuções ao mesmo tempo. Para desligar, apague a linha com `crontab -e`.

## Registro: criação do banco e do usuário (02/12/2026)

Executado em 02/12/2026 pelo ritual de SQL (snapshot do RDS antes, `.sql` fora do repositório, hash SHA-256, guards, dry-run com ROLLBACK, execução real com `--confirmo-irreversivel <hash>` e aprovação do Gustavo). Os arquivos ficaram em `/tmp/premium-demo-setup/` na EC2. O `/tmp` some num reboot; o essencial está aqui.

**`02-criar-demo.sql`** (sha256 `79aaecdd065ba2cec8e570b1ca597294fe0cbe775402b0069232556bb3720a69`)

- `CREATE DATABASE premium_demo` (utf8mb4 / `utf8mb4_0900_ai_ci`);
- usuário `'premium_demo'@'172.31.40.217'` (IP privado da EC2), senha aleatória gerada pelo MySQL (`IDENTIFIED BY RANDOM PASSWORD`), `REQUIRE SSL`;
- `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES, LOCK TABLES ON premium_demo.*`;
- usuário temporário `premium_schema_ro` (só `REFERENCES` e `SHOW VIEW` em `premium_baterias.*`), criado para o teste do `mysqldump`.

Conferido depois: o `premium_demo` conecta com TLS 1.3, só enxerga o `premium_demo`, tem `SELECT` na produção recusado e conexão sem SSL recusada.

**`03-remover-schema-ro.sql`** (sha256 `a4bd468a7ca44714a2e3eb475b302f4ce33d15a6ac5f45bc33371a7a0dd08ba1`): `DROP USER premium_schema_ro`. O `mysqldump` precisava de `SELECT`, então o usuário deixou de servir. Executado no mesmo dia.

**Credenciais:** a senha do `premium_demo` está só em `~/.premium-demo-credenciais` na EC2 (permissão 0600), e é copiada para a `DATABASE_URL_MYSQL` do `~/premium-demo/.env`. Não vai para o repositório nem para nenhum log.

Esses `.sql` não ficam no repositório, então o guard de deploy não os enxerga e não há linha no `APLICADOS.md`. O registro é este.

## Implantação na EC2 (passo a passo)

Nesta ordem. Os passos 3 a 9 são manuais, com chave pessoal (a chave do CI só roda o deploy).

**1. Merge na `main`.** O deploy automático roda o forced command **antigo** (sem o demo). Tudo bem: o processo do demo ainda não existe.

**2. Tirar o `VITE_API_URL` do `frontend/.env` da EC2 e refazer o build.** Sem a variável, o frontend chama `https://<domínio de onde foi aberto>/api`: a produção chama a produção e o demo chama o demo.

```bash
cd /var/www/estoque-premium/frontend
cp .env ~/frontend-env-backup      # para voltar, se precisar
# apagar a linha VITE_API_URL do .env
npm run build
```

Testar a produção logo em seguida, em `https://premiumbateriasbv.com.br` **e** `https://www.premiumbateriasbv.com.br`: login, uma tela de estoque, uma de vendas.

**3. Criar o `.env` do demo** em `~/premium-demo/.env` (`chmod 600`). Só ele é lido: com `DOTENV_CONFIG_PATH`, nada vem do `.env` da produção.

| Variável | Valor |
|---|---|
| `NODE_ENV` | `production` (usa o client MySQL) |
| `PORT` | `3001` |
| `DATABASE_URL_MYSQL` | `mysql://premium_demo:<senha>@<host do RDS>:3306/premium_demo?sslaccept=strict&sslcert=rds-ca.pem&connection_limit=5` (senha de `~/.premium-demo-credenciais`, com caracteres especiais em percent-encoding) |
| `JWT_SECRET` | um segredo **novo**, diferente do da produção (`openssl rand -hex 32`), para um token de um ambiente não valer no outro |
| `FRONTEND_URL` | `https://demo.premiumbateriasbv.com.br` |
| `DEMO_SENHA` | a senha dos logins fictícios (mínimo 8 caracteres) |
| `STOCKMIND_PREVISAO_PATH` | `/home/ubuntu/premium-demo/stockmind/previsao_atual.json` |
| `STOCKMIND_CHEGADAS_PATH` | `/home/ubuntu/premium-demo/stockmind/chegadas_manuais.json` |

Sem `SMTP_*`: o demo não manda e-mail (o link de redefinição de senha só sai no log).

**4. Primeiro reset.** O processo ainda não existe; o script avisa e segue sem parar nada.

```bash
cd /var/www/estoque-premium
bash backend/scripts/reset-demo.sh --confirmo-apagar-demo
```

Na primeira vez, acompanhar a memória (`free -m` em outro terminal): a EC2 tem pouca RAM.

**5. Subir o processo.** Confira antes como a produção foi iniciada (`pm2 describe estoque-premium`: script e pasta) e repita igual, mudando só nome e `.env`:

```bash
cd /var/www/estoque-premium/backend
DOTENV_CONFIG_PATH=/home/ubuntu/premium-demo/.env pm2 start src/server.js --name estoque-premium-demo
pm2 save
curl -fsS http://localhost:3001/api/health
```

O PM2 guarda o `DOTENV_CONFIG_PATH` com o processo, e os `pm2 restart` do deploy e do reset o mantêm.

**6. DNS** (Gustavo): registro `A` de `demo.premiumbateriasbv.com.br` para o IP da EC2.

**7. Nginx.** Novo `server` para o subdomínio. Partir do bloco da produção (mesmos `location` do frontend e do `/api`), trocando o proxy para a porta 3001 e acrescentando o `noindex`. Referência:

```nginx
server {
    listen 80;
    server_name demo.premiumbateriasbv.com.br;

    root /var/www/estoque-premium/frontend/dist;
    index index.html;

    # Demo não aparece em buscador.
    add_header X-Robots-Tag "noindex, nofollow" always;
    location = /robots.txt { return 200 "User-agent: *\nDisallow: /\n"; }

    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Os dois `proxy_set_header` de IP são o que o `trust proxy` do Express espera: o rate limit vê o IP real de cada visitante. Se algum `location` tiver `add_header` próprio, repita nele o `X-Robots-Tag` (no nginx, `add_header` dentro de um `location` anula os de fora).

```bash
sudo nginx -t && sudo systemctl reload nginx
```

**8. Certificado** próprio para o subdomínio (não mexe no da produção):

```bash
sudo certbot --nginx -d demo.premiumbateriasbv.com.br
```

**9. Forced command.** **Só agora**, com o processo do demo respondendo na 3001: trocar o comando no `authorized_keys` pela linha do `script` do `deploy.yml`, caractere a caractere (ver `DEPLOY.md`). Antes disso, todo deploy terminaria com e-mail de falha.

**10. Conferir.**

- `curl -sI https://demo.premiumbateriasbv.com.br | grep -i x-robots-tag` mostra `noindex, nofollow`;
- `https://demo.premiumbateriasbv.com.br` abre no login, com o banner no rodapé;
- login com `avaliador@example.com`: vendas, estoque, comissões, garantias e StockMind com dados;
- a produção continua normal;
- o próximo deploy chega com e-mail "Deploy OK" (é ele que confirma o passo 9).

## Desfazer tudo

1. `pm2 delete estoque-premium-demo && pm2 save`;
2. voltar o forced command para a versão sem o demo e tirar do `deploy.yml` o trecho do demo (as duas cópias têm de ficar iguais);
3. remover o `server` do nginx, `sudo nginx -t && sudo systemctl reload nginx`, e `sudo certbot delete --cert-name demo.premiumbateriasbv.com.br`;
4. no RDS, pelo ritual de SQL, o `99-desfazer.sql` (sha256 `11df8caad3721b1cdf8d54ed9a692df8632abb7f4ad0f4f8d98d77727aa10d74`):

   ```sql
   DROP USER 'premium_demo'@'172.31.40.217';
   DROP DATABASE premium_demo;
   ```

   O hash acima vale para o arquivo exatamente como ficou na EC2. Se ele tiver sumido do `/tmp`, recriar com essas duas linhas e calcular o hash de novo antes do dry-run;
5. apagar `~/premium-demo/` e `~/.premium-demo-credenciais`;
6. remover o registro DNS.
