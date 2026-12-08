# Vida — finanças, tarefas, estudos, saúde, projetos e carreira

Vue 3 + Vite (front) · Node 22 + Fastify + Postgres (API) · Deploy: Vercel + Render + Neon + R2.

Monólito modular: **um backend, um banco, um front**. Cada módulo é uma pasta (`backend/src/modulos/<mod>`,
`frontend/src/modulos/<mod>`) registrada numa lista (`modulos/index.ts` dos dois lados). Módulos conversam por
chamada de função/consulta no mesmo processo — sem fila e sem segundo backend (custo zero, transação única).

| Módulo | O que tem | Dono dos dados |
|---|---|---|
| Finanças | contas, cartões, faturas, fixos, lançamentos, comprovantes, pessoas/salários, CLT, dívidas | **casa** (compartilhado) |
| Tarefas | áreas, hoje/semana/algum dia, repetição diária/semanal/mensal, sequência, histórico | usuário; "tarefa da casa" é vista por todos |
| Anotações | notas com etiquetas, fixar, cores, busca | usuário |
| Estudos | cursos, disciplinas, avaliações (média ponderada e quanto falta), livros, horas | usuário |
| Saúde | academia (fichas, treino do dia, cargas e evolução), dieta (planos por tipo de dia, refeições, macros), consultas/exames, remédios e doses, peso/IMC | usuário |
| Projetos | pessoal/software/produto/profissional, kanban com arrastar, marcos, pontos, bugs, branch/PR, links, modelo de cobrança | usuário |
| Profissional | experiências, habilidades, metas, funil de vagas, entrevistas, currículo para imprimir/PDF | usuário |

## Casa e usuários

- Cada login pertence a uma **casa**. O primeiro usuário (`npm run user:create`) é **admin** e já ganha o perfil
  em Pessoas com o primeiro nome.
- Admin adiciona pessoas em **Usuários da casa** (menu lateral ou Mais): nome, e-mail, papel e senha temporária.
  O usuário é obrigado a trocar a senha no primeiro acesso. Ao criar, ele é ligado a um perfil de Pessoas
  (existente ou criado com o primeiro nome) — **é assim que cada um lança o próprio salário**.
- Não existe cadastro público (decisão: dados sensíveis). Desativar um usuário corta o acesso em até 60 s
  (checagem no banco com cache curto), sem esperar o token expirar.
- Após a migração 005, **sessões antigas pedem login de novo** (o token passou a carregar a casa).

## Migrations

Rodam sozinhas no boot da API (Render). 012 cria academia e dieta; 013 os avisos. 005 converte os dados financeiros de `user_id` para `casa_id` preservando
tudo (a casa recebe o mesmo id do usuário antigo); 006–011 criam os módulos novos.

A métrica central é o **disponível real até o próximo salário**:

```
disponível = saldo das contas
           + receitas previstas até o horizonte (mês corrente em diante)
           − despesas previstas fora do crédito até o horizonte (inclui atrasadas)
           − faturas em aberto que vencem até o horizonte (inclui vencidas)
```

Horizonte = data da próxima receita prevista (normalmente o salário); sem receita prevista, fim do mês.
"Pode passar no cartão" = `min(limite livre, disponível)` — limite não é dinheiro.

## Rodando local

```bash
# Postgres local (ou docker run -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16)
cd backend
cp .env.example .env           # ajuste DATABASE_URL e JWT_SECRET (>= 32 chars)
npm i
npm run user:create -- voce@email.com "Igor" "uma-senha-forte"   # migra + cria usuário e categorias
npm run dev                    # http://localhost:3333

cd ../frontend
cp .env.example .env           # VITE_API_URL=http://localhost:3333
npm i && npm run dev           # http://localhost:5173
```

Testes: `npm test` (regras de fatura, puro) e `npm run test:e2e` (fluxo completo contra o Postgres do `.env`;
cria um usuário descartável e apaga no final).

## Deploy em produção (custo zero)

Arquitetura: **Vercel** (front) → **Render** (API) → **Neon** (Postgres) + **Cloudflare R2** (comprovantes).

Por que não o Postgres free do Render: ele expira 30 dias após a criação (14 dias de carência e depois é apagado).
O free do Neon é permanente, 1 GB por projeto, sem cartão de crédito. O disco do Render é efêmero, por isso comprovantes vão
para o R2 (10 GB grátis, sem custo de saída).

### 1. Banco (Neon)
1. Crie o projeto em neon.com (região mais próxima disponível, ex.: São Paulo se houver).
2. Copie a *connection string* (formato `postgresql://usuario:senha@ep-xxx.neon.tech/neondb?sslmode=require`).
   Se a conexão falhar por `channel_binding`, remova `&channel_binding=require` do final.

### 2. Comprovantes (Cloudflare R2)
1. R2 → Create bucket → nome `caixa-comprovantes`. Deixe **privado** (não ative acesso público nem r2.dev).
2. R2 → Manage API tokens → Create token com permissão **Object Read & Write** restrita a esse bucket.
3. Guarde: *Access Key ID*, *Secret Access Key* e o endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
   Não precisa configurar CORS: o upload passa pela API e a visualização abre o link assinado (5 min) em nova aba.

### 3. Repositório
Suba esta pasta para um repositório **privado** no GitHub (`.env` já está no `.gitignore`).

### 4. API (Render)
1. New → **Blueprint** → selecione o repositório (usa o `render.yaml`).
2. Preencha: `DATABASE_URL` (Neon), `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
   `CORS_ORIGIN` pode ficar `http://localhost:5173` por enquanto. `JWT_SECRET` é gerado pelo Render.
3. Deploy. As migrations rodam no boot. Teste `https://caixa-api.onrender.com/health` → `{"ok":true}`.

### 5. Criar seu usuário (da sua máquina)
O plano free do Render não tem Shell, então o usuário é criado localmente apontando para o banco de produção:

```bash
cd backend
DATABASE_URL="<connection string do Neon>" DATABASE_SSL=true JWT_SECRET="qualquer-coisa-com-32-caracteres-ou-mais" \
  npm run user:create -- seu@email.com "Igor" "uma-senha-forte-de-verdade"
```

### 6. Front (Vercel)
1. New Project → mesmo repositório → **Root Directory: `frontend`** (framework Vite é detectado).
2. Variável `VITE_API_URL=https://caixa-api.onrender.com` (sem barra no fim). Ela entra no build: mudou, faça redeploy.
3. Deploy. O `vercel.json` faz o rewrite das rotas do SPA (F5 em `/cartoes` não dá 404).

### 7. Fechar o CORS
No Render, troque `CORS_ORIGIN` para o domínio da Vercel, exatamente como aparece no navegador
(`https://caixa-xxx.vercel.app`, sem barra). Para aceitar mais de um, separe por vírgula. Salve (redeploy automático).

### Checklist de validação
- [ ] Login funciona no celular e no computador.
- [ ] Lançar um gasto com **foto e PDF**; reabrir e abrir o comprovante (abre em nova aba).
- [ ] Bucket R2 mostra os arquivos em `<user_id>/<lancamento_id>/`.
- [ ] Excluir o lançamento remove os arquivos do bucket.
- [ ] Redeploy da API não apaga nada (dados no Neon, arquivos no R2).

### O que esperar do plano grátis
- **Primeiro acesso lento:** a API dorme após 15 min sem uso e leva ~1 min para acordar. O Neon também suspende após
  5 min, mas acorda em segundos.
- **Não use ping para manter acordado:** as 750 horas grátis do Render são **por workspace**, compartilhadas com o Pulse.
  Duas APIs sempre acordadas estouram o limite e o Render suspende **todos** os serviços grátis até o mês seguinte.
  Se o tempo de acordar incomodar, o plano Starter do Render resolve só para esta API.
- **Backup:** faça `pg_dump "<connection string>" > caixa-AAAA-MM-DD.sql` periodicamente (cliente `pg_dump` 16+).

## Avisos (WhatsApp, Telegram e e-mail) — custo zero

```
Cloudflare Worker (cron a cada 5 min) ──► Neon (lê o dia de cada um) ──► WhatsApp (CallMeBot) / Telegram / E-mail (Brevo)
API no Render ──► configuração, prévia, "enviar teste" e webhook do robô do Telegram
```

- **Pessoais**: cada usuário escolhe o canal (WhatsApp, Telegram, grupo da casa ou e-mail) e o que quer receber em **Avisos** (menu lateral → Avisos no WhatsApp):
  resumo do dia, hora do treino, remédios, consultas, entrevistas e refeições, com "não perturbe" e modo discreto.
- **Resumo da casa** (grupo no Telegram e/ou e-mail para todos): tarefas compartilhadas e contas/faturas vencendo.
  Cada pessoa também pode escolher o canal **Grupo** para os avisos pessoais: chegam no mesmo grupo com o nome no topo
  ("👤 Igor — hora do treino"). Como todos leem, o modo discreto é recomendado para remédios e consultas.
  WhatsApp grátis não envia para grupos (limite do CallMeBot), por isso o grupo é no Telegram.
- A regra fica em `backend/src/modulos/avisos` (função pura + coleta + disparo com deduplicação), testada com Postgres real;
  o Worker (`workers/avisos`) só liga o cron ao driver do Neon. **Não acorda a API no Render**: as horas grátis de lá
  ficam para quando você usa o app.
- Deduplicação por chave (`notif_enviadas`): cron duplicado/atrasado não repete mensagem; falha de envio volta no ciclo seguinte.

### 1. WhatsApp (cada pessoa, 1 minuto)
1. Salve **+34 621 331 709** nos contatos e mande `I allow callmebot to send me messages`.
2. Cole o número e a apikey recebida em **Avisos**, toque em **Salvar e testar** e depois **Ligar avisos**.

### 2. Robô do Telegram (opcional — para o grupo da casa ou quem preferir Telegram)
1. No Telegram, fale com **@BotFather** → `/newbot` → escolha nome e usuário (ex.: `VidaCasaIgorBot`). Guarde o token.
2. No Render (financas-api → Environment), adicione:
   `TELEGRAM_BOT_TOKEN` (o token), `TELEGRAM_BOT_USERNAME` (sem @) e `TELEGRAM_WEBHOOK_SECRET` (uma senha aleatória com 16+ caracteres).
3. Depois do deploy, registre o webhook uma vez. Mais simples: abra no navegador (troque os 3 valores):
   `https://api.telegram.org/bot<TOKEN>/setWebhook?url=<URL_DA_API>/telegram/webhook&secret_token=<SEGREDO>&allowed_updates=["message"]`
   — deve responder `"Webhook was set"`. Alternativa: na sua máquina, com `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
   e `PUBLIC_API_URL` (de produção) no `backend/.env`, rode `npm run telegram:webhook`.
4. Em **Avisos**: "Gerar link de vínculo" (pessoal) e, como admin, "Gerar código do grupo" (adicione o robô ao grupo pelo link).

### 3. E-mail (opcional — Brevo, grátis até 300 e-mails/dia)
1. Crie a conta em brevo.com (plano Free). Em **Senders & IP → Senders**, adicione e confirme o e-mail remetente
   (pode ser o seu Gmail; sem domínio próprio).
2. Em **SMTP & API → API Keys**, gere uma chave.
3. Render (financas-api → Environment): `BREVO_API_KEY`, `EMAIL_REMETENTE` (o e-mail confirmado) e, opcional,
   `APP_URL` (endereço do front, para o link "Abrir o Vida" nos e-mails).
4. No Worker, adicione os mesmos `BREVO_API_KEY`, `EMAIL_REMETENTE` e `APP_URL` como **Secret** (passo 4 abaixo).
5. Em **Avisos**: canal **E-mail** (pessoal) e/ou "Também por e-mail para todos da casa" (resumo da casa).

Como o remetente é um Gmail enviado por outro servidor, os primeiros e-mails podem cair no spam: marque "não é spam"
uma vez. Com um domínio próprio verificado no Brevo isso some (um .com.br custa por volta de R$ 40 por ano).

### 4. Worker na Cloudflare (dispara os avisos)
1. Crie uma conta grátis em cloudflare.com (não precisa de cartão para Workers).
2. **My Profile → API Tokens → Create Token → modelo "Edit Cloudflare Workers"**. Copie o token e o **Account ID**
   (aparece na página inicial de Workers & Pages).
3. No GitHub: **Settings → Secrets and variables → Actions** → crie `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`.
4. **Actions → Worker de avisos → Run workflow**. Ele roda os testes da regra e publica o `vida-avisos`.
5. Na Cloudflare: **Workers & Pages → vida-avisos → Settings → Variables and Secrets**, adicione **sempre como Secret**
   (variável comum criada no painel é apagada a cada deploy): `DATABASE_URL` (a mesma connection string do Neon da API),
   e conforme os canais que usar: `TELEGRAM_BOT_TOKEN`, `BREVO_API_KEY`, `EMAIL_REMETENTE`, `APP_URL`.
6. Acompanhe em **vida-avisos → Logs**: a cada 5 minutos aparece `{"enviados":N,"erros":[...]}`.

Limites do plano grátis que importam: Workers 100 mil requisições/dia e 5 crons por conta (usamos 1);
o Worker abre **uma** conexão WebSocket com o Neon por execução (o modo HTTP faria uma chamada externa por consulta e
estouraria o limite de 50 por execução). Alternativa sem Cloudflare: qualquer cron externo chamando
`POST /interno/avisos/disparar` com `Authorization: Bearer $AVISOS_TOKEN` (mas aí acorda a API no Render).

## Importar fatura do cartão (CSV, OFX ou JSON)

Finanças → **Importar fatura** (ou o botão na tela do cartão/fatura). Escolha o cartão e o mês da fatura, solte o arquivo, revise a prévia e confirme.

| Banco | Onde baixar | Formato |
|---|---|---|
| Nubank | App → Fatura → ⋯ → Exportar fatura (chega por e-mail) | CSV |
| Inter, C6 | App/Internet Banking → Cartão → Fatura → Exportar | CSV |
| Itaú, BB, Bradesco, Santander | Internet Banking → Cartão → Fatura → Salvar como OFX/Money | OFX |
| Qualquer outro | Monte um JSON `[{"data":"2026-10-05","descricao":"...","valor":12.5,"parcela":"2/10"}]` | JSON |

- **Nada é gravado na prévia.** Dá para editar descrição e categoria, desmarcar linhas e aplicar uma categoria em massa.
- **Parcelas:** a linha "Loja 3/10" vira uma compra de 10× com 2 parcelas já pagas, ou seja, só entra da parcela 3 em diante. No mês seguinte, o "4/10" é reconhecido como **duplicado** e não lança em dobro.
- **Duplicados:** reimportar o mesmo arquivo não cria nada. À vista: mesmo dia e valor. Parcelada: mesma quantidade de parcelas, descrição parecida e valor da parcela.
- **Categorias:** sugeridas pelo seu histórico (descrição igual já categorizada), depois pela categoria do banco, depois por palavras-chave.
- **Fatura errada:** se as compras caem em outra fatura pelo dia de fechamento cadastrado, a prévia sugere a fatura certa.
- **Pagamentos e estornos** (valores negativos) são ignorados. Registre o pagamento da fatura normalmente.
- **Desfazer:** cada importação é um lote e o histórico mostra o botão *Desfazer*. Ele fica bloqueado se alguma fatura do lote já tiver pagamento registrado.
- PDF não é suportado. O texto de fatura em PDF varia demais entre bancos para ser confiável.

## Bancos conectados (Meu Pluggy / Open Finance) e extrato geral

O **Extrato** (Finanças → Extrato) junta numa linha do tempo tudo que mexe com dinheiro em todas as contas e cartões da casa: lançamentos, pagamentos de fatura, aportes/resgates e movimentos de metas. Cada linha mostra a origem: *Manual* (registrado no Vida), *Banco* (veio da carga) ou *Conciliado* (registrado à mão e confirmado pelo banco). Filtrando uma conta só, aparece o saldo após cada linha, ancorado no saldo atual.

Você continua lançando à mão; uma vez por dia o Vida busca as transações no Meu Pluggy e concilia.

### Configurar (uma vez)
1. Crie uma conta em [dashboard.pluggy.ai](https://dashboard.pluggy.ai) e uma *Application*; copie o **Client ID** e o **Client Secret**.
2. No app/site **Meu Pluggy** (meu.pluggy.ai) conecte seus bancos e cartões com o login do Open Finance. Copie o **Item ID** de cada conexão.
3. No Render (API → Environment): `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e `PLUGGY_CRON_TOKEN` (24+ caracteres; o render.yaml gera um).
4. No Vida, **Bancos conectados** (admin da casa): cole o Item ID, depois ligue cada conta do banco a uma conta/cartão do Vida (ou crie um novo) e escolha a data a partir da qual importar.
5. Carga diária: no GitHub, Settings → Secrets → Actions, crie `API_URL` (ex.: https://sua-api.onrender.com) e `PLUGGY_CRON_TOKEN` (o mesmo do Render). O workflow `pluggy-diario.yml` chama `POST /interno/pluggy/sincronizar` todo dia às 7h. Além disso, abrir o painel dispara uma carga se a última tiver mais de 12 h, e qualquer membro pode clicar em *Atualizar do banco*.

### Como cada transação do banco é tratada
| Transação do banco | O que o Vida faz |
|---|---|
| Já vista antes (mesmo id) | nada — a carga é idempotente |
| Pendente em conta corrente, valor zero | ignorada |
| Pagamento de fatura (conta) | soma no pago da fatura aberta do cartão |
| Aporte/resgate ou meta com mesmo valor (±4 dias) | concilia com o movimento |
| Lançamento manual com mesmo valor (±4 dias) | concilia (vira *Conciliado*) |
| Fixo previsto parecido (±10%, ±5 dias, único) | marca como realizado com data e valor do banco |
| Compra no cartão já importada de fatura/registrada | concilia pela data/valor/parcelas |
| Compra parcelada nova | cria a compra com as parcelas já pagas antes |
| Estorno/cashback/pagamento no cartão | ignorado (o pagamento entra pela conta) |
| Qualquer outra | novo lançamento *Banco*, categoria pelo histórico |

- **Saldo**: conta ligada usa o saldo informado pelo banco + o que você lançou à mão depois da leitura. A Carteira mostra "pelos registros" quando o cálculo do Vida diverge.
- **Revisar**: lançamento manual antigo que o banco não mostrou fica marcado no extrato (provável duplicidade ou conta errada).
- **Atualizar do banco** (botão) faz a carga **completa**: busca tudo desde "importar desde" e reprocessa o que já foi visto. Pendentes que o banco confirmou entram, conferidas cujo lançamento foi apagado voltam na versão do banco, e o que veio do banco tem data/valor/descrição atualizados e a categoria refeita pelos **Identificadores**. As cargas automáticas (diária e ao abrir o painel) são incrementais.
- **Identificadores** (Finanças → Identificadores): termo na descrição ou categoria do banco (Groceries, Pharmacy…) → categoria da casa. Valem na carga do banco, na importação de fatura e no formulário de lançamento.
- Limites do Meu Pluggy: uso pessoal, até 5 conexões, consentimento de 12 meses (renove no app quando vencer). As conexões se atualizam sozinhas a cada 24 h.
- Sem as variáveis `PLUGGY_*` a integração fica desligada e tudo funciona como antes.

## Console SQL (área restrita do admin)

Tela **Console SQL** no menu (`/conta/sql`): cola um comando e roda direto no banco de produção.
- **Quem vê:** só quem é *admin* da casa **e** tem o e-mail em `ADMIN_SQL_EMAILS` (Render → Environment; vários separados por vírgula). Para todos os outros, a rota responde 404 e o link nem aparece. Sem a variável, o console fica desligado.
- **Leitura** (padrão): roda numa transação *read only* e desfaz no fim. Nada é gravado, nem se o comando tentar.
- **Escrita**: primeiro **Simular** (roda de verdade e desfaz, mostrando quantas linhas mudariam). Depois é preciso digitar `EXECUTAR` para gravar. Se der erro no meio, nada fica pela metade.
- O console controla a transação: linhas que são só `begin;`/`commit;` são ignoradas; `COMMIT`/`ROLLBACK`/`SAVEPOINT` no meio do texto são recusados.
- Limites: 15 s por execução, 5 s esperando lock, 500 linhas exibidas por resultado, 20 execuções por minuto.
- Tudo (inclusive o que foi recusado ou deu erro) fica em `admin_sql_log`, visível no "Ver histórico" da tela.

## Relatórios (Finanças → Relatórios)

Como as finanças estão indo nos últimos 3, 6 ou 12 meses fechados (o mês corrente fica fora das médias):
- **Nota de saúde (0–100)** somando 6 indicadores: quanto sobra da renda (meta 20%), gastos essenciais (até 50%), reserva de emergência (6 meses de essenciais), parcelas de dívidas (até 15%), gasto do último mês contra a média e parcelas futuras no cartão.
- **O que cortar ou melhorar**, por prioridade e com a economia estimada: juros/tarifas, categorias que subiram, estilo de vida acima de 30%, assinaturas e cobranças repetidas, delivery, gastos pequenos (< R$ 30), excesso de parcelas, dívidas, reserva e meta de guardar 20%.
- **Mês a mês**, **regra 50/30/20**, **principais gastos** por categoria (média, último mês × média, % da renda), **onde mais gasta** (agrupa variações da descrição), **cobranças recorrentes** com custo anual e **maiores compras avulsas**.
- Ritmo do **mês atual**: quanto já foi, o que está previsto e onde deve fechar.

Gasto conta no mês em que pesou no caixa: à vista pela data, cartão pelas parcelas no mês da fatura. Pagamento de fatura, aplicações e metas não são gasto. Cada categoria de despesa é classificada como *essencial* ou *estilo de vida* pelo nome; dá para trocar na própria tela (`PATCH /categorias/:id`). A análise fica em `backend/src/modulos/financas/dominio/relatorio.ts` (testada).

## Metas e investimentos

**Metas** (Finanças → Metas): viagem, cofrinho, reserva, compra… com o nome, ícone e cor que quiser, valor alvo e data opcional.
- *Guardar* tira o valor do saldo da conta escolhida (sai do disponível) **sem virar despesa**; *Retirar* devolve. Dá para registrar valor que já estava separado sem mexer em conta.
- Investimentos ligados à meta somam no progresso. O "guarde R$ X/mês" considera o rendimento líquido deles.

**Investimentos** (Finanças → Investimentos): CDB, LCI/LCA, Tesouro Selic/IPCA+/Prefixado, poupança, caixinha, fundo DI, ações/FII/cripto.
- Cada aplicação fica **ligada à conta onde o dinheiro está** (banco/corretora). Na Carteira aparece como "+ R$ X investido", **sem somar no saldo nem no disponível**. Contas do tipo *investimento/reserva* também ficam fora do disponível.
- Aporte sai de uma conta e resgate volta para uma conta (ou nenhuma). Nada disso vira receita ou despesa do mês.
- Rendimento estimado pelo modelo atual de cada aplicação: % do CDI/Selic sobre a taxa diária, IPCA + taxa, prefixado, regra da poupança. Usa dias úteis (feriados nacionais), IR regressivo por aporte (22,5% → 15%) e IOF nos primeiros 30 dias. Resgates saem dos aportes mais antigos.
- *Informar saldo* (o que o app do banco mostra) corrige a estimativa. A partir dali o rendimento é o real e segue estimado.
- **Simulador**: valor inicial + aporte mensal + prazo, comparando 8 opções típicas (editáveis, dá para criar as suas) contra o seu modelo atual. Mostra o valor líquido, a taxa líquida ao ano e a diferença em reais.
- Taxas de referência (CDI, Selic, IPCA 12m, TR) vêm da API pública do Banco Central (SGS, séries 4389/432/13522/226), atualizadas a cada 12 h, com fallback para o último valor. Também podem ser ajustadas à mão.
- Limitações: aplica as taxas de hoje ao período todo (é estimativa). Não considera a taxa de custódia da B3, o come-cotas de fundos nem a marcação a mercado de títulos vendidos antes do vencimento. Renda variável não tem projeção, só o saldo informado.

## Regras de domínio (backend/src/domain/fatura.ts — testadas)

| Regra | Decisão |
|---|---|
| Ciclo da compra | Compra **no dia do fechamento ou depois** vai para a fatura seguinte. Único ponto a mudar se seu banco divergir. |
| Vencimento | `dia_venc > dia_fech` → vence no mesmo mês do fechamento; senão no mês seguinte. |
| Mês curto | Dia 31 em fevereiro vira 28/29 (fechamento e vencimento). |
| Parcelas | Centavos inteiros; a diferença de arredondamento vai na 1ª parcela. Soma sempre bate. |
| Limite usado | Tudo que está em aberto em faturas atuais **e futuras** (uma compra 10x consome o limite inteiro). |
| Fatura | Total **derivado** das parcelas; a tabela só guarda datas e pagamento. |
| Compra antiga em andamento | `parcelas_pagas_antes`: as N primeiras parcelas não geram fatura nem consomem limite. |
| Fatura paga | Bloqueia criar/alterar/excluir parcelas nela (409). Desfaça o pagamento antes. |
| Pagamento sem conta | "Pago fora do Caixa": registra o pagamento sem mexer em saldo (útil no onboarding). |
| Recorrências | Regra ≠ instância. Instâncias geradas sob demanda por mês, idempotentes (índice único + savepoint). Editar a regra regenera as **previstas** do mês atual em diante; realizadas nunca mudam. |
| Mudar dia de fechamento | Vale para compras novas; faturas existentes mantêm as datas. |

## Pessoas, dívidas e inadimplência

| Regra | Decisão |
|---|---|
| Perfil | Cada pessoa tem cargo e **salário líquido**. Contas e cartões têm **titular**; daí saem maior limite, soma dos limites e quantidade de cartões de crédito/débito. |
| Salário → fixo | Vira uma recorrência **vinculada** (`origem = 'salario'`). Edita-se no perfil; a tela de fixos recusa editar (409). Se o dia do salário deste mês já passou, a previsão começa no mês seguinte (o valor já está no saldo). |
| Dívida parcelada | Parcelas pagas/restantes **derivadas das datas** (supõe pagamento em dia). Débito/boleto/pix geram as parcelas restantes como fixo com data de fim. **Desconto em folha não gera saída de caixa** (o salário cadastrado já é o líquido). |
| Quitação estimada | Valor presente das restantes pela taxa mensal informada (Price). É estimativa: peça o valor oficial ao banco. |
| Inadimplência | Credor, origem, **motivo**, valor original e atual, desde quando, negativado. Em acordo, as parcelas viram fixo vinculado (`origem = 'acordo'`). |
| Negativação | Mostra a data-limite de 5 anos a partir do vencimento informado. Sair do cadastro não extingue a dívida. |
| Receita prevista vencida | Não entra no disponível (pode ter caído sem confirmação ou ter atrasado); aparece como pendência para confirmar. |
| Fixos retroativos | Uma regra nunca gera "previsto" em mês anterior ao seu cadastro, evitando contas fantasmas atrasadas. |

## Salário, 13º, férias e rescisão (CLT)

Motor em `backend/src/domain/clt.ts`, funções puras e testadas. As tabelas ficam em `TABELAS` por ano; para um ano
sem tabela, usa a mais recente e a tela avisa. **Todo janeiro, atualize as faixas de INSS e IR.**

| Tema | Regra implementada |
|---|---|
| Histórico | Salário **bruto** por data de vigência (aumento, dissídio, promoção). O líquido é bruto − INSS − IR − descontos fixos − consignado em folha, ou o valor exato do holerite, se informado. |
| Mês do pagamento | `paga_mes_seguinte`: o salário que cai em novembro é o de outubro; um aumento vigente em novembro aparece em dezembro. A previsão de cada mês usa o histórico. |
| INSS 2026 | Progressivo de 7,5% a 14%, teto R$ 8.475,55. |
| IRRF 2026 | Tabela progressiva com a dedução mais vantajosa (INSS + dependentes ou simplificado de R$ 607,20), mais o redutor da Lei 15.270/2025: zera até R$ 5.000 e reduz até R$ 7.350. Vale também para o 13º. |
| 13º | Avos com 15+ dias no mês. 1ª parcela (30/11) sem desconto; 2ª (20/12) com INSS e IR exclusivo. Vira fixo previsto em nov/dez. |
| Férias | Períodos aquisitivos desde a admissão; férias registradas abatem o mais antigo (FIFO). Prazo de gozo e alerta de pagamento em dobro (art. 137). Venda de até 10 dias (abono + 1/3) sem INSS e IR. Faltas não são consideradas. |
| Rescisão sem justa causa | Aviso indenizado proporcional (30 + 3 por ano, até 90), com projeção para 13º e férias. FGTS 8% sobre as verbas e multa de 40%. Com saque-aniversário, só a multa é liberada. |
| Pedido de demissão | Aviso de 30 dias trabalhado (saída 30 dias depois do aviso); 13º e férias proporcionais; sem saque, sem multa. |
| Justa causa | Só saldo de salário e férias vencidas + 1/3. |
| Isenções | Aviso indenizado, férias indenizadas + 1/3 e multa do FGTS sem IR; férias indenizadas sem INSS. |
| FGTS estimado | 8% do salário de cada mês + 8% do 13º, a partir do saldo informado. Ignora a remuneração da conta, então o saldo real tende a ser maior. |

Fora do escopo: horas extras, adicionais, médias de variáveis, faltas, PLR, seguro-desemprego (só sinalizado).

## Decisões técnicas

- **Dinheiro em centavos (`bigint`)**, parse para `number` no driver (seguro até 2^53).
- **DATE como string `YYYY-MM-DD`** em todo o caminho (parser do `pg` + formatação por string no front): elimina o
  bug clássico de "voltar um dia" entre servidor UTC e cliente -03:00. "Hoje" é calculado em `America/Sao_Paulo`.
- **Isolamento por dono**: finanças filtram por `casa_id`, módulos pessoais por `user_id`; FKs de outro dono são
  recusadas no CRUD genérico (`core/crud.ts`). Testes e2e cobrem isolamento entre casas e entre membros.
- **Comprovantes**: tipo validado por magic bytes (não confia no Content-Type), 10 MB, compressão no navegador
  (lado maior 1600 px, JPEG 0.82), chave no banco, arquivo no storage, remoção do arquivo só após commit.
- **Auth**: scrypt nativo (sem binário nativo para quebrar build), JWT 30 dias, rate limit no login, sem cadastro público.
- **Migrations SQL puras** com `pg_advisory_lock`, aplicadas no boot.

## Próximos passos sugeridos

1. Metas por categoria (teto mensal) com alerta na tela de lançamento.
2. Importação de OFX/CSV do banco e conciliação com os lançamentos.
3. Plano de saída do cartão: meta de % no crédito por mês e gráfico de evolução da dívida.
4. PWA (instalar na tela inicial + lançamento offline com fila).
5. Refresh token / sessão revogável (hoje o JWT vale 30 dias e não é revogável).
