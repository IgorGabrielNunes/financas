-- Console SQL do administrador: historico de tudo que foi executado pelo sistema (quem, quando, o que, resultado).
create table if not exists admin_sql_log (
  id           uuid primary key default gen_random_uuid(),
  usuario_id   uuid references usuarios(id) on delete set null,
  email        text not null,
  modo         text not null check (modo in ('leitura', 'simulacao', 'escrita')),
  sql          text not null,
  ok           boolean not null,
  linhas       integer,
  erro         text,
  duracao_ms   integer,
  created_at   timestamptz not null default now()
);
create index if not exists admin_sql_log_data on admin_sql_log (created_at desc);
