-- =====================================================================
-- Integração Meu Pluggy (Open Finance) + extrato geral. Dados da CASA, como o resto de finanças.
--
-- O lançamento continua sendo a única fonte de movimentação. A carga diária da Pluggy não cria
-- um mundo paralelo: cada transação do banco ou
--   (a) CONFERE algo que já existe no Vida: lançamento manual/previsto, aporte/resgate de investimento,
--       movimento de meta (mesma conta, valor e data próxima), ou
--   (b) vira um lançamento novo com origem = 'pluggy', ou
--   (c) é registrada como pagamento de fatura (sai da conta, abate a fatura), ou
--   (d) é ignorada com motivo (ex.: pagamento recebido no próprio cartão).
-- pluggy_transacoes guarda o JSON bruto e é o controle de idempotência: uma transação já vista
-- nunca é reimportada, mesmo que alguém apague ou edite o lançamento gerado.
-- =====================================================================

-- Conexões (itens) do Meu Pluggy. Cada banco conectado no meu.pluggy.ai vira um item.
create table pluggy_itens (
  id                 uuid primary key default gen_random_uuid(),
  casa_id            uuid not null references casas(id) on delete cascade,
  item_id            text not null,
  nome               text,                 -- nome do conector (banco)
  status             text,                 -- status do item na Pluggy (UPDATED, LOGIN_ERROR, ...)
  consentimento_ate  timestamptz,
  ultimo_sync_em     timestamptz,
  ultimo_erro        text,
  criado_por         uuid references usuarios(id) on delete set null,
  created_at         timestamptz not null default now(),
  unique (casa_id, item_id)
);

-- Contas que a Pluggy devolve para cada item, vinculadas (ou não) a uma conta/cartão do Vida.
create table pluggy_contas (
  id                    uuid primary key default gen_random_uuid(),
  casa_id               uuid not null references casas(id) on delete cascade,
  pluggy_item_id        uuid not null references pluggy_itens(id) on delete cascade,
  account_id            text not null,
  tipo                  text not null,     -- BANK | CREDIT
  subtipo               text,              -- CHECKING_ACCOUNT | SAVINGS_ACCOUNT | CREDIT_CARD
  nome                  text not null,
  numero                text,
  saldo_centavos        bigint,            -- BANK: saldo disponível; CREDIT: fatura em aberto
  limite_centavos       bigint,
  limite_livre_centavos bigint,
  saldo_em              timestamptz,       -- quando o saldo acima foi lido
  conta_id              uuid references contas(id) on delete set null,
  cartao_id             uuid references cartoes(id) on delete set null,
  importar_desde        date not null default (current_date - 30),
  ultima_transacao      date,              -- maior data importada (as próximas cargas voltam alguns dias daqui)
  created_at            timestamptz not null default now(),
  unique (casa_id, account_id),
  check (conta_id is null or cartao_id is null)
);
create unique index pluggy_contas_conta_uk on pluggy_contas (conta_id) where conta_id is not null;
create unique index pluggy_contas_cartao_uk on pluggy_contas (cartao_id) where cartao_id is not null;

create table pluggy_transacoes (
  id                        uuid primary key default gen_random_uuid(),
  casa_id                   uuid not null references casas(id) on delete cascade,
  pluggy_conta_id           uuid not null references pluggy_contas(id) on delete cascade,
  transaction_id            text not null,
  data                      date not null,
  descricao                 text not null,
  valor_centavos            bigint not null,   -- com sinal: + entra, - sai (do ponto de vista da casa)
  status_banco              text,              -- POSTED | PENDING
  resultado                 text not null check (resultado in ('importada','conciliada','pagamento_fatura','ignorada')),
  motivo                    text,
  lancamento_id             uuid references lancamentos(id) on delete set null,
  fatura_id                 uuid references faturas(id) on delete set null,
  investimento_movimento_id uuid references investimentos_movimentos(id) on delete set null,
  meta_movimento_id         uuid references metas_movimentos(id) on delete set null,
  bruto                     jsonb not null,
  created_at                timestamptz not null default now(),
  unique (casa_id, transaction_id)
);
create index on pluggy_transacoes (lancamento_id) where lancamento_id is not null;
create index on pluggy_transacoes (fatura_id) where fatura_id is not null;
create index on pluggy_transacoes (pluggy_conta_id, data);

alter table lancamentos
  add column origem text not null default 'manual' check (origem in ('manual','pluggy'));
