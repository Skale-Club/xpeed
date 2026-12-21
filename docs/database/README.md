# Banco de dados próprio e sincronização do desenvolvimento

Atualizado em 10/11/2026. **O corte (fase 5) já foi feito: desde 04/11/2026 o app em produção lê e grava no banco do Coolify (`xpeed-db`) e nos arquivos do volume `xpeed-files`.** O Supabase não recebe mais gravações do app. Em 04/11 as variáveis `DATA_BACKEND=own`, `XPEED_OAUTH_JWT_SECRET` e `VITE_DATA_API=true` foram criadas no app do Coolify (03:08), e a variável `VITE_DATA_API=true` também no GitHub. Os roteiros abaixo ficam como registro e para uma volta atrás.

## Como fica

| Ambiente | Banco | Quem aplica o esquema |
|---|---|---|
| Produção | PostgreSQL no Coolify (mesmo servidor do app) | O próprio servidor, ao iniciar (`RUN_MIGRATIONS=false` desliga) |
| Desenvolvimento | Projeto Supabase `drqmrddxlrlbqnydumjm` | `npm run dev` (script `predev`) |

As 58 migrações de `supabase/migrations` valem para os dois. Em um Postgres comum o migrador instala antes [db/compat.sql](../../db/compat.sql) (papéis `anon`, `authenticated`, `service_role` e os esquemas `auth` e `storage` mínimos). Em um projeto Supabase já migrado pelo CLI ele **adota** esse histórico e não roda nada duas vezes.

A regra de acesso (RLS) continua no banco. O servidor se comporta como o PostgREST: valida o token Google, abre uma transação como `authenticated` e entrega as claims ao banco (`server/db.ts`, `asIdentity`). Assim `current_app_user_id()` e todas as políticas funcionam sem mudança.

## O que `npm run dev` faz agora

1. Apply pending migrations to the development `DATABASE_URL`. Existing fake data is kept by default.
2. Copy production data only when `DEV_SYNC_COPY_PRODUCTION=true` is explicitly set for an intentional emergency copy. A source URL alone never enables copying. The source role must have `default_transaction_read_only=on`, no write privileges and no administrative capabilities; it is checked before connecting to or migrating development.
3. Start Vite.

For a direct read-only connection, set `PROD_DATABASE_URL`. For the optional SSH tunnel, set `DEV_SYNC_PROD=coolify`, `PROD_READONLY_DATABASE_URL` (a dedicated role, container hostname, port 5432), `DEV_SYNC_PROD_SSH` and `DEV_SYNC_PROD_DB_UUID`. This mode no longer reads Coolify tokens or fetches the application's database password. Credentials must be supplied locally; this change creates no production users and changes no production credentials.

The source tunnel binds only to `127.0.0.1:55433` by default. Both known tunnel ports (55432 and 55433), IPv6/localhost aliases and a configured `DEV_SYNC_TUNNEL_PORT` are protected as production destinations before any development connection or migration. Source and destination cannot be the same server, including loopback aliases/default ports. SSH startup failures and errors after acquisition close the tunnel; a process exit also stops its SSH child. Copying stays off in `.env.example`.

Made-up development data: `npm run db:seed:dev` runs every insert and rolls it back; `npm run db:seed:dev -- --apply` keeps it. It adds fictional people, vehicles, trips, problems, services and Virtual laps with fixed ids, never changes or removes existing rows, refuses production hosts, and a second run adds nothing. Lap files go to `.dev-files`, so run it once on each computer that needs to open the laps. `npm run test:dev-seed` checks the data offline.

Offline regression checks: `npm run test:dev-sync` (typically under one second). CI additionally runs `npm run test:readonly-source` against isolated PostgreSQL/WASM to verify real role and column privileges. No test reads production.

Se algo falhar, o script diz o motivo e o Vite sobe mesmo assim. `npm run dev:fast` ou `DEV_SYNC=off` pulam a sincronização.

### O que é anonimizado

- Contas: e-mail, telefone e nome trocados. As contas listadas em `DEV_KEEP_EMAILS` / `DEV_KEEP_PHONES` ficam como estão, para você entrar e ver seus próprios dados.
- Carros: nome, chassi (VIN), foto e anotações removidos; marca, modelo e ano ficam.
- Viagens: nome e caminho do arquivo e o CSV original removidos; chaves de GPS, latitude e longitude somem das leituras.
- Conversas: títulos e mensagens substituídos.
- Não são copiados: tokens do MCP e OAuth, configurações do app, limites de uso, eventos de segurança, relatórios compartilhados e fotos de viagem.

### Travas de segurança

O sync **recusa** gravar quando `DATABASE_URL` aponta para o mesmo servidor da produção ou para um servidor que não seja do Supabase nem local. Para um banco de desenvolvimento em outro lugar, defina `DEV_SYNC_ALLOW_TARGET=host:porta`.

### Travas nos scripts destrutivos (desde 13/11/2026)

Depois do incidente de 10/11, todo script que esvazia, apaga ou substitui dados passa por `db/guard-destructive.mjs`: `scripts/cutover-copy.mjs`, `scripts/dev-sync.mjs` (via `db/sync.mjs`) e `scripts/recreate-admin.ts`.

- **Produção é recusada.** Os hosts de produção vêm de uma lista embutida (o `xpeed-db` do Coolify e seu container, o servidor, o volume `xpeed-files`, o túnel `127.0.0.1:55432`, `xpeed.skale.club` e `xpeed.app`) mais a variável `XPEED_PROD_HOSTS` (separada por vírgula; ela só acrescenta). O sync de desenvolvimento nunca grava em produção e não tem como forçar.
- **Sobrescrever produção de propósito** (quase nunca é certo) exige `--i-know-this-is-production` **e** digitar o host exato num terminal interativo; sem terminal, recusa.
- **Antes de apagar**, o script mostra o host, o banco e as tabelas ou pastas com contagens, e pede o nome do alvo digitado de volta (`--yes` pula essa pergunta, nunca para produção).
- **`cutover-copy` é ensaio (dry run) por padrão:** só `--apply` faz de verdade.
- Production copying requires `DEV_SYNC_COPY_PRODUCTION=true` and a dedicated read-only source role. `PROD_DATABASE_URL` alone does nothing. Tunnel ports 55432, 55433 and `DEV_SYNC_TUNNEL_PORT`, including equivalent loopback addresses, are always protected as production targets. The template contains no production credentials.
- Alertas de queda do site: `docs/operations/alerts.md`.

## Dados pelo servidor (`/api/db`)

O navegador e o app Android não falam mais com o PostgREST do Supabase quando `VITE_DATA_API=true`. O cliente (`src/lib/api-data.ts`) mantém as mesmas chamadas encadeadas (`from().select().eq()...`, `rpc()`), então nenhum dos ~16 arquivos de acesso a dados mudou. Com a mesma flag, arquivos e avisos de mudança também passam pelo servidor (seção abaixo). As edge functions seguem no Supabase até a fase 4.

- **Servidor** (`server/db-route.ts`, `server/db-query.ts`): recebe a consulta como dado (nunca SQL), confere tabela e coluna contra o esquema real, passa todos os valores como parâmetros e executa como `authenticated` com as claims do token verificado. A RLS do banco decide o acesso. Sem token roda como `anon` (páginas públicas, como o relatório compartilhado). Token inválido é recusado, não rebaixado.
- **Comportamento igual ao PostgREST:** teto de 1000 linhas por resposta, `single()` e `maybeSingle()` com o erro `PGRST116`, códigos do Postgres (`23505` etc.), `count`/`head`, `upsert`, relações embutidas por chave estrangeira e a expressão `or()` usada pela lista de viagens. `update` e `delete` sem filtro são recusados.
- **Dev:** `npm run dev` já serve `/api/db` pelo próprio Vite quando há `DATABASE_URL`. Para testar o app contra o banco de desenvolvimento, ponha `VITE_DATA_API=true` no `.env`.
- **Produção:** o app do Coolify tem `DATABASE_URL`, `FIREBASE_PROJECT_ID`, `DATA_BACKEND=own` e, no build, `VITE_DATA_API=true`. O corte foi feito em 04/11/2026.

## Arquivos (`/api/storage`)

Os 5 buckets que o navegador usa passam pelo servidor quando `VITE_DATA_API=true`. `supabase.storage.from(bucket)` (`upload`, `remove`, `createSignedUrl`, `download`, `getPublicUrl`) é atendido por `src/lib/api-data.ts`.

- **Regras iguais às políticas antigas** (`server/files.ts`, `server/storage-route.ts`): em `session-csv`, `session-photos` e `car-photos` só a própria pessoa grava e lê, e o primeiro trecho do caminho tem de ser o id da conta. `app-icons` e `brand-assets` têm leitura pública e escrita de admin. `trip-checkpoints`, `vehicle-fuel-records` e `shared-trip-media` são só do servidor: nenhum navegador acessa. Limites de tamanho e tipos por bucket como antes.
- **Segurança:** caminhos com `..`, barras duplas, barra invertida ou caracteres de controle são recusados (e conferidos de novo contra a pasta do bucket); `upsert: false` nunca sobrescreve (a gravação é atômica); os arquivos são servidos com `nosniff` e `sandbox`, nunca como página.
- **Links assinados:** `POST /api/storage/sign` devolve um endereço com validade e assinatura HMAC (`STORAGE_SECRET`). Vale só para aquele arquivo, aceita `Range` (vídeo) e deixa de funcionar ao expirar.
- **Onde ficam os bytes:** em disco, atrás da interface `FileStore`, em `STORAGE_DIR` (`/data/files`, um volume persistente do Coolify). Trocar por S3/R2 depois é trocar uma classe. **O volume não entra no backup automático do banco**; a cópia dos arquivos é feita no corte (fase 5) e vale decidir antes um destino fora do servidor.
- **Avisos de mudança:** o Supabase realtime avisava "nova viagem" e mudanças em problemas. Agora o app consulta a contagem a cada 30 s com a página visível (`PollingChannel`), o que basta para esses dois avisos.
- **Dev:** `npm run dev` serve `/api/storage` em `.dev-files/` (ignorado pelo git).

## Handlers do servidor (`api/*`, `DATA_BACKEND`)

Combustível, cuidados do veículo, checkpoints de gravação, mídia compartilhada e sincronização de problemas rodam no servidor com a service role. Eles continuam escritos com as chamadas do supabase-js, e `api/_backend.ts` escolhe o que há por trás:

- `DATA_BACKEND` ausente: o Supabase, como sempre foi.
- `DATA_BACKEND=own` (com `DATABASE_URL`): o banco e os arquivos próprios. `server/service-client.ts` reaproveita o mesmo compilador de consultas de `/api/db` (papel `service` sem RLS, ou a pessoa verificada quando o handler age em nome dela) e o `FileStore`. `list()` devolve arquivos e pastas, e pastas vazias somem, como no Supabase.

Isso será ligado junto com a flag do cliente no corte. O teste `npm run test:handlers` roda os cinco handlers neste backend, com banco e pasta reais: recusas (sem token, token ruim, carro de outra pessoa), versão e conflito do cuidado do veículo, repetição e conflito por `Idempotency-Key` no combustível, e a gravação completa de uma viagem (checkpoints, reconstrução, finalização pela RPC `store_recorded_session` sob RLS, limpeza).

## Edge functions dentro do servidor (`/api/fn/<nome>`)

As 9 funções de `supabase/functions` rodam no servidor Node **sem mudar o código-fonte delas**. Na hora de empacotar (`scripts/esbuild-edge.mjs`), só quatro coisas que as prendiam ao Deno ou ao Supabase são trocadas por equivalentes em `server/functions/shims`:

- `serve()` do Deno: registra o manipulador em vez de abrir uma porta (`server/functions/registry.ts`);
- `createClient` do supabase-js: devolve o cliente de serviço do app. Com a chave de serviço, é o próprio servidor (sem RLS); com o cabeçalho `Authorization`, é a pessoa do token, verificada (RLS vale); sem nenhum dos dois, só o papel público;
- `npm:zod`: o pacote `zod` normal;
- `Deno.env`: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `SUPABASE_ANON_KEY` viram valores fixos que o `createClient` acima reconhece; `XPEED_APP_URL` cai em `PUBLIC_APP_URL`; o resto vem do ambiente.

Qualquer outro `https:`/`npm:` novo numa função **quebra o build** com uma mensagem dizendo onde pôr um adaptador, em vez de falhar só em produção. O mesmo código segue valendo no Supabase até o corte.

- O app chama `POST /api/fn/<nome>` (`supabase.functions.invoke` no `api-data.ts`, mesmo formato de erro: a resposta vai em `error.context`).
- `api/mcp` e `api/oauth/*` chamam a função dentro do processo quando `DATA_BACKEND=own`; `api/brand/manifest` lê o `brand_config` do banco próprio.
- Chave do provedor de IA, modelo e cotas já vivem no banco (`app_settings`, `consume_quota`), então vêm junto com os dados.
- **Segredos a levar no corte:** `XPEED_OAUTH_JWT_SECRET` (o mesmo valor do Supabase, para os tokens OAuth já emitidos continuarem válidos) e `XPEED_APP_URL` (ou `PUBLIC_APP_URL`).

`npm run test:functions` roda as funções reais com banco real e o provedor de IA simulado: login e corpo da requisição, chave e modelo vindos do banco, só o carro da própria pessoa no prompt, reembolso da cota quando o provedor falha, limite diário de 30 mensagens, funções aposentadas respondendo 410, registro OAuth gravado no banco, e os proxies chamando a função sem sair do processo.

## Corte (fase 5): roteiro (já executado em 04/11/2026)

> **Não rode `scripts/cutover-copy.mjs` contra a produção de novo.** Ele **esvazia** as tabelas do destino e **substitui** os arquivos do volume pelo que está no Supabase. Como o Supabase parou de receber gravações em 04/11, rodá-lo agora devolve o banco e os arquivos àquele dia e apaga o que o app gravou depois. Isso aconteceu em 10/11/2026, por engano (o banco ficou igual ao Supabase de 04/11; o dump das 04:00 daquele dia, de antes da cópia, existe no Coolify; os arquivos do volume não entram no backup). O script só serve para um novo ensaio em outro banco, ou para um novo corte planejado.

`scripts/cutover-copy.mjs` copia tudo do Supabase para o banco e o volume do Coolify. Lê o Supabase só pela API (chave de serviço do `.env`), abre um túnel SSH até o Coolify (o banco não tem porta pública) e **substitui** o conteúdo do destino, então pode ser repetido.

| Comando | O que faz |
|---|---|
| `node scripts/cutover-copy.mjs` | **Ensaio (dry run), o padrão:** só mostra o que seria esvaziado e substituído. Com `--apply` copia as 29 tabelas e os 154 arquivos, e compara contagem e chaves de cada tabela e bytes dos arquivos. |
| `... --backup .codex-local/backup-AAAAMMDD` | Também guarda uma cópia simples (um `.jsonl` por tabela e os arquivos) fora do Git. |
| `... --app` | Não copia nada: roda o código de consulta do servidor sobre a cópia, como o dono, e compara com o Supabase (conta, carros, viagens, leituras, problemas, painel, calendário, admin, estranho e anônimo sem ver nada, CSVs no volume). |
| `--data` / `--files` | Só o banco ou só os arquivos. |

As URLs de ícones salvas em `app_settings.brand_config` apontavam para o storage do Supabase; a cópia as reescreve para `/api/storage/object/...` do app.

**Ensaio feito em 04/11/2026:** 29 tabelas e 154 arquivos conferem; `--app` passa inteiro com a identidade Google real do dono.

### Virada (como foi feita; precisa do dono presente)

1. Parar de usar o app (as gravações precisam estar pausadas).
2. `node scripts/cutover-copy.mjs --backup .codex-local/backup-AAAAMMDD` e depois `--app`. Os dois têm de terminar em "Everything matches".
3. No app do Coolify: `DATA_BACKEND=own` (runtime), `XPEED_OAUTH_JWT_SECRET` novo (o valor do Supabase não pode ser lido de volta; os tokens de refresh ficam no banco e os clientes MCP renovam sozinhos) e `VITE_DATA_API=true` (**build**). Redeploy.
4. No GitHub: variável de repositório `VITE_DATA_API=true` e rodar o workflow do APK. Os dois APKs passam a usar o servidor de produção.
5. Conferir `/api/health` e testar no celular: entrar (Google e SMS), ver viagens, gravar e salvar uma viagem, foto do carro, conversa com a IA, leitura de recibo.

**Volta atrás:** apagar `DATA_BACKEND` e `VITE_DATA_API` (Coolify e GitHub) e fazer o redeploy; o Supabase não é tocado. O que for gravado depois da virada só existe no banco novo.

**Atenção:** o `xpeed-offline.apk` já instalado tem o código antigo embutido e continua gravando no Supabase; reinstale o APK novo. Depois de estável, as variáveis `VITE_SUPABASE_*` da produção podem sair. Os workflows `supabase-keepalive*` ficam: o Supabase é o banco de desenvolvimento.

## Estado da infraestrutura (criada em 04/11/2026)

- `xpeed-db` criado no Coolify (PostgreSQL 17, sem porta pública, 512 MB, backup diário às 04:00 mantendo 14, igual ao `xpot-db`).
- O servidor aplica as migrações ao subir. Em 04/11 o banco estava com o esquema completo e vazio; hoje é o banco de produção, com os dados reais.
- Volume `xpeed-files` montado em `/data/files`, mais `STORAGE_DIR` e `STORAGE_SECRET` (aleatório) no app do Coolify.
- No `.env` local: `DATABASE_URL` (string do Supabase de desenvolvimento) e, para a sincronização, um túnel até o banco de produção em `PROD_DATABASE_URL`.

## Testes

- `npm run test:db`: migrador, verificação de token, rota `/api/account`, RLS e o sync com dois bancos PostgreSQL reais em memória.
- `npm run test:dbapi`: as rotas `/api/db` e `/api/storage` contra o esquema migrado: isolamento entre pessoas pela RLS, filtros, paginação por cursor, relações, `upsert`, funções, tentativas de injeção de SQL, e nos arquivos: pastas por dono, travessia de caminho, tipos e tamanhos, links assinados adulterados ou expirados, `Range` e CORS.
- `npm run test:handlers`: os cinco handlers `api/*` no backend próprio (ver acima).
- `npm run test:functions`: as 9 edge functions hospedadas no servidor (ver acima).
- `npm run test:boot`: sobe o servidor empacotado contra um banco em memória e confere que migra sozinho (precisa de `npm run build:server` antes).

## Próximo passo

Com o corte feito, o que resta da saída do Supabase: reinstalar o APK novo nos aparelhos (o `xpeed-offline.apk` antigo ainda grava no Supabase), e, quando estável, retirar as variáveis `VITE_SUPABASE_*` da produção. Os workflows `supabase-keepalive*` ficam, porque o Supabase é o banco de desenvolvimento. Antes de qualquer operação que substitua dados, conferir o estado real da produção (variáveis do app no Coolify, `/api/health`, últimos deploys), e não só este documento.
