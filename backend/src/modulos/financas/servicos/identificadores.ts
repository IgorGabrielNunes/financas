// Identificadores de categoria: cadastro, sugestão, categorias vindas do banco e reaplicação nos lançamentos.
import type { PoolClient } from 'pg';
import {
  categoriaPorIdentificador, normalizarTermo, PACOTE_PADRAO, rotuloCategoriaBanco, sugestaoParaCategoriaBanco,
  type Campo, type Identificador, type Tipo,
} from '../dominio/identificadores.js';
import { chaveDescricao, sugerirCategoria } from '../importacao/regras.js';

export type IdentificadorRow = Identificador & { id: string; termo: string; campo: Campo };

export async function carregarIdentificadores(c: PoolClient | { query: PoolClient['query'] }, casaId: string) {
  return (await c.query<IdentificadorRow>(
    'select id, termo, termo_norm, categoria_id, tipo, campo from categoria_identificadores where casa_id = $1', [casaId])).rows;
}

/** Categoria do banco que veio junto de cada lançamento importado/conciliado pela Pluggy. */
const SQL_CAT_BANCO = `
  select distinct on (pt.lancamento_id) pt.lancamento_id, pt.bruto->>'category' as categoria_banco
    from pluggy_transacoes pt
   where pt.casa_id = $1 and pt.lancamento_id is not null and pt.bruto->>'category' is not null
   order by pt.lancamento_id, pt.created_at desc`;

/** Sugestão para um lançamento digitado: identificadores > histórico > palavras-chave. */
export async function sugerir(c: PoolClient, casaId: string, descricao: string, tipo: Tipo) {
  const ids = await carregarIdentificadores(c, casaId);
  const id = categoriaPorIdentificador(descricao, null, tipo, ids);
  if (id) return { categoria_id: id.categoria_id, origem: 'identificador' as const, termo: id.termo };
  const chave = chaveDescricao(descricao);
  const hist = chave ? (await c.query<{ categoria_id: string; descricao: string }>(
    `select categoria_id, descricao from lancamentos where casa_id = $1 and tipo = $2 and categoria_id is not null
      order by created_at desc limit 3000`, [casaId, tipo])).rows.find((l) => chaveDescricao(l.descricao) === chave) : undefined;
  if (hist) return { categoria_id: hist.categoria_id, origem: 'historico' as const, termo: null };
  if (tipo === 'despesa') {
    const categorias = (await c.query('select id, nome, tipo from categorias where casa_id = $1', [casaId])).rows;
    const auto = sugerirCategoria(descricao, null, new Map(), categorias);
    if (auto) return { categoria_id: auto, origem: 'automatica' as const, termo: null };
  }
  return { categoria_id: null, origem: null, termo: null };
}

/** Categorias que o banco já mandou (Pluggy), com quantidade, mapeamento atual e sugestão. */
export async function categoriasDoBanco(c: PoolClient, casaId: string) {
  const r = await c.query<{ categoria_banco: string; qtd: number; entradas: number; saidas: number; exemplo: string }>(
    `select bruto->>'category' as categoria_banco, count(*)::int as qtd,
            count(*) filter (where valor_centavos > 0)::int as entradas, count(*) filter (where valor_centavos < 0)::int as saidas,
            (array_agg(descricao order by data desc))[1] as exemplo
       from pluggy_transacoes where casa_id = $1 and bruto->>'category' is not null
      group by 1 order by 2 desc`, [casaId]);
  const ids = (await carregarIdentificadores(c, casaId)).filter((i) => i.campo === 'categoria_banco');
  const categorias = (await c.query('select id, nome, tipo from categorias where casa_id = $1', [casaId])).rows;
  return r.rows.map((x) => {
    const tipo: Tipo = x.entradas > x.saidas ? 'receita' : 'despesa';
    const n = normalizarTermo(x.categoria_banco);
    const atual = ids.find((i) => i.termo_norm === n && i.tipo === tipo) ?? null;
    return {
      categoria_banco: x.categoria_banco,
      rotulo: rotuloCategoriaBanco(x.categoria_banco),
      tipo,
      qtd: x.qtd,
      exemplo: x.exemplo,
      identificador_id: atual?.id ?? null,
      categoria_id: atual?.categoria_id ?? null,
      sugestao_categoria_id: sugestaoParaCategoriaBanco(x.categoria_banco, tipo, categorias),
    };
  });
}

/** Cria os identificadores do pacote padrão que tiverem categoria correspondente na casa. */
export async function criarPacotePadrao(c: PoolClient, casaId: string) {
  const categorias = (await c.query<{ id: string; nome: string; tipo: Tipo }>('select id, nome, tipo from categorias where casa_id = $1', [casaId])).rows;
  let criados = 0;
  const semCategoria: string[] = [];
  for (const g of PACOTE_PADRAO) {
    const cat = g.categorias.map((n) => categorias.find((x) => x.tipo === g.tipo && normalizarTermo(x.nome) === n)).find(Boolean);
    if (!cat) { semCategoria.push(g.categorias[0]); continue; }
    for (const termo of g.termos) {
      const r = await c.query(
        `insert into categoria_identificadores (casa_id, termo, termo_norm, categoria_id, tipo, campo)
         values ($1,$2,$3,$4,$5,'descricao') on conflict (casa_id, tipo, campo, termo_norm) do nothing`,
        [casaId, termo, normalizarTermo(termo), cat.id, g.tipo]);
      criados += r.rowCount ?? 0;
    }
  }
  return { criados, sem_categoria: [...new Set(semCategoria)] };
}

/**
 * Reaplica os identificadores nos lançamentos que já existem.
 *   sem_categoria: só preenche quem está sem categoria;
 *   todos: troca a categoria de todo lançamento que casar com um identificador (o cadastro manda).
 */
export async function aplicarIdentificadores(c: PoolClient, casaId: string, escopo: 'sem_categoria' | 'todos', simular: boolean) {
  const ids = await carregarIdentificadores(c, casaId);
  const lancs = (await c.query<{ id: string; descricao: string; tipo: Tipo; categoria_id: string | null }>(
    `select id, descricao, tipo, categoria_id from lancamentos where casa_id = $1 ${escopo === 'sem_categoria' ? 'and categoria_id is null' : ''}`,
    [casaId])).rows;
  const catBanco = new Map((await c.query<{ lancamento_id: string; categoria_banco: string }>(SQL_CAT_BANCO, [casaId])).rows
    .map((r) => [r.lancamento_id, r.categoria_banco]));
  const mudar: { id: string; categoria_id: string; descricao: string }[] = [];
  for (const l of lancs) {
    const i = categoriaPorIdentificador(l.descricao, catBanco.get(l.id), l.tipo, ids);
    if (i && i.categoria_id !== l.categoria_id) mudar.push({ id: l.id, categoria_id: i.categoria_id, descricao: l.descricao });
  }
  if (!simular && mudar.length) {
    await c.query(
      `update lancamentos l set categoria_id = m.cat from unnest($2::uuid[], $3::uuid[]) as m(id, cat)
        where l.id = m.id and l.casa_id = $1`,
      [casaId, mudar.map((m) => m.id), mudar.map((m) => m.categoria_id)]);
  }
  return { atualizados: mudar.length, exemplos: mudar.slice(0, 8).map((m) => m.descricao) };
}
