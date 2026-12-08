-- Identificadores de categoria, cadastrados pela casa:
--   campo = 'descricao'       termo encontrado na descricao (ex.: "drogasil" -> Saude, "salario" -> Salario)
--   campo = 'categoria_banco' categoria que o banco mandou (ex.: Pluggy "Groceries" -> Mercado)
-- Tem prioridade sobre o historico e as palavras-chave automaticas.
create table if not exists categoria_identificadores (
  id            uuid primary key default gen_random_uuid(),
  casa_id       uuid not null references casas(id) on delete cascade,
  campo         text not null default 'descricao' check (campo in ('descricao', 'categoria_banco')),
  termo         text not null,              -- como o usuario digitou / como o banco mandou
  termo_norm    text not null,              -- minusculo, sem acento e pontuacao (o que e comparado)
  categoria_id  uuid not null references categorias(id) on delete cascade,
  tipo          text not null check (tipo in ('receita', 'despesa')),
  created_at    timestamptz not null default now(),
  unique (casa_id, tipo, campo, termo_norm)
);
create index if not exists categoria_identificadores_casa on categoria_identificadores (casa_id);
