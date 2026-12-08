-- Relatorios: natureza de cada categoria de despesa para a regra 50/30/20.
--   essencial   = necessidades (moradia, contas, mercado, saude, transporte, educacao)
--   estilo_vida = desejos (restaurante, lazer, assinaturas, compras)
--   null        = automatico, deduzido pelo nome da categoria
alter table categorias
  add column if not exists natureza text check (natureza in ('essencial', 'estilo_vida'));
