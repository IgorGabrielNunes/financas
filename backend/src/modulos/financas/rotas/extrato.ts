// Extrato geral: tudo que mexe com dinheiro, de todas as contas e cartões da casa, numa linha do tempo.
// Lançamentos (manuais, fixos previstos, vindos do banco), pagamentos de fatura, aportes/resgates de
// investimento e movimentos de meta que saem/voltam de uma conta.
//
// fonte de cada linha:
//   manual     — registrado no Vida e ainda não visto no banco (ou conta sem integração)
//   banco      — criado pela carga do Meu Pluggy
//   conciliado — registrado no Vida e confirmado por uma transação do banco
// sem_par_no_banco = lançamento manual realizado numa conta sincronizada, mais antigo que a última carga,
// que o banco não mostrou: provável duplicidade ou lançamento na conta errada.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx } from '../../../core/db.js';
import { cid } from '../../../core/auth.js';
import { competencia, hojeSP, mesDe } from '../../../core/datas.js';
import { data, id, parse } from '../../../core/validacao.js';
import { contasComSaldo } from '../servicos/consultas.js';
import { meio } from './schemas.js';

const vinculado = (col: string, ref: string) => `exists (select 1 from pluggy_transacoes pt where pt.${col} = ${ref})`;

const SQL = `
with base as (
  select 'lancamento'::text as kind, l.id, l.data, l.descricao, l.tipo, l.meio, l.status, l.valor_centavos,
         l.conta_id, ct.nome as conta_nome, l.cartao_id, ca.nome as cartao_nome,
         l.categoria_id, cat.nome as categoria_nome, cat.cor as categoria_cor,
         l.parcelas_total::int as parcelas_total, l.parcelas_pagas_antes::int as parcelas_pagas_antes,
         l.recorrencia_id, l.observacao, l.created_at,
         case when l.origem = 'pluggy' then 'banco' when ${vinculado('lancamento_id', 'l.id')} then 'conciliado' else 'manual' end as fonte,
         (l.origem = 'manual' and l.status = 'realizado' and l.meio <> 'credito' and pc.ultima_transacao is not null
            and l.data < pc.ultima_transacao - 4 and l.data >= pc.importar_desde
            and not ${vinculado('lancamento_id', 'l.id')}) as sem_par_no_banco,
         (select count(*)::int from comprovantes cp where cp.lancamento_id = l.id) as qtd_comprovantes,
         null::uuid as ref_id
    from lancamentos l
    left join contas ct on ct.id = l.conta_id
    left join cartoes ca on ca.id = l.cartao_id
    left join categorias cat on cat.id = l.categoria_id
    left join pluggy_contas pc on pc.conta_id = l.conta_id
   where l.casa_id = $1
  union all
  select 'pagamento_fatura', f.id, f.pago_em, 'Pagamento da fatura ' || ca.nome, 'despesa', null, 'realizado', f.valor_pago_centavos,
         f.conta_pagamento_id, ct.nome, f.cartao_id, ca.nome, null, null, null, 1, 0, null, null, f.created_at,
         case when ${vinculado('fatura_id', 'f.id')} then 'conciliado' else 'manual' end, false, 0, f.cartao_id
    from faturas f
    join cartoes ca on ca.id = f.cartao_id
    left join contas ct on ct.id = f.conta_pagamento_id
   where f.casa_id = $1 and f.valor_pago_centavos > 0 and f.pago_em is not null
  union all
  select 'investimento', m.id, m.data, case when m.tipo = 'aporte' then 'Aporte em ' else 'Resgate de ' end || i.nome,
         case when m.tipo = 'aporte' then 'despesa' else 'receita' end, 'transferencia', 'realizado', m.valor_centavos,
         m.conta_id, ct.nome, null, null, null, null, null, 1, 0, null, m.observacao, m.created_at,
         case when ${vinculado('investimento_movimento_id', 'm.id')} then 'conciliado' else 'manual' end, false, 0, i.id
    from investimentos_movimentos m
    join investimentos i on i.id = m.investimento_id
    join contas ct on ct.id = m.conta_id
   where m.casa_id = $1
  union all
  select 'meta', mm.id, mm.data, case when mm.valor_centavos > 0 then 'Guardado em ' else 'Retirado de ' end || me.nome,
         case when mm.valor_centavos > 0 then 'despesa' else 'receita' end, 'transferencia', 'realizado', abs(mm.valor_centavos),
         mm.conta_id, ct.nome, null, null, null, null, null, 1, 0, null, mm.descricao, mm.created_at,
         case when ${vinculado('meta_movimento_id', 'mm.id')} then 'conciliado' else 'manual' end, false, 0, me.id
    from metas_movimentos mm
    join metas me on me.id = mm.meta_id
    join contas ct on ct.id = mm.conta_id
   where mm.casa_id = $1
)
select * from base where %WHERE% order by data desc, created_at desc limit %LIMIT%`;

/** Soma com sinal de tudo que mexeu no saldo da conta depois de uma data (para recuar o saldo corrido). */
const SQL_DEPOIS = `
select coalesce(sum(v), 0) as s from (
  select case when tipo = 'receita' then valor_centavos else -valor_centavos end as v from lancamentos
   where conta_id = $1 and status = 'realizado' and meio <> 'credito' and data > $2
  union all select -valor_pago_centavos from faturas where conta_pagamento_id = $1 and pago_em > $2
  union all select case when tipo = 'aporte' then -valor_centavos else valor_centavos end from investimentos_movimentos where conta_id = $1 and data > $2
  union all select -valor_centavos from metas_movimentos where conta_id = $1 and data > $2
) x`;

const sinal = (i: { tipo: string; valor_centavos: number }) => (i.tipo === 'receita' ? i.valor_centavos : -i.valor_centavos);

export async function extratoRoutes(app: FastifyInstance) {
  app.get('/extrato', async (req) => {
    const hoje = hojeSP();
    const q = parse(
      z.object({
        de: data.default(competencia(mesDe(hoje))),
        ate: data.optional(),
        conta_id: id.optional(),
        cartao_id: id.optional(),
        tipo: z.enum(['receita', 'despesa']).optional(),
        meio: meio.optional(),
        categoria_id: id.optional(),
        fonte: z.enum(['manual', 'banco', 'conciliado']).optional(),
        status: z.enum(['previsto', 'realizado']).optional(),
        sem_par: z.enum(['true', 'false']).optional(),
        q: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(2000).default(1000),
      }),
      req.query,
    );
    const casaId = cid(req);
    const where = ['data >= $2'];
    const params: unknown[] = [casaId, q.de];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (q.ate) add('data <= ?', q.ate);
    if (q.conta_id) add(`conta_id = ? and meio is distinct from 'credito'`, q.conta_id);
    if (q.cartao_id) add('cartao_id = ?', q.cartao_id);
    if (q.tipo) add('tipo = ?', q.tipo);
    if (q.meio) add('meio = ?', q.meio);
    if (q.categoria_id) add('categoria_id = ?', q.categoria_id);
    if (q.fonte) add('fonte = ?', q.fonte);
    if (q.status) add('status = ?', q.status);
    if (q.sem_par === 'true') where.push('sem_par_no_banco');
    if (q.q) add('descricao ilike ?', `%${q.q}%`);

    return tx(async (c) => {
      const r = await c.query(SQL.replace('%WHERE%', where.join(' and ')).replace('%LIMIT%', String(q.limit)), params);
      const itens: any[] = r.rows.map((i) => ({ ...i, valor_assinado_centavos: sinal(i) }));

      // Saldo corrido (só faz sentido olhando UMA conta, sem outros filtros): ancorado no saldo atual
      // (o do banco, se sincronizada) e recuado linha a linha — é assim que o banco monta o extrato.
      let conta: any = null;
      if (q.conta_id && !q.tipo && !q.meio && !q.categoria_id && !q.fonte && !q.status && !q.q && !q.sem_par) {
        conta = (await contasComSaldo(c, casaId)).find((x) => x.id === q.conta_id) ?? null;
        if (conta) {
          const depois = await c.query<{ s: number }>(SQL_DEPOIS, [q.conta_id, q.ate ?? '9999-12-31']);
          let saldo = conta.saldo_centavos - depois.rows[0].s;
          for (const i of itens) {
            if (i.status !== 'realizado') { i.saldo_apos_centavos = null; continue; }
            i.saldo_apos_centavos = saldo;
            saldo -= i.valor_assinado_centavos;
          }
        }
      }

      const soma = (f: (i: any) => boolean) => itens.filter(f).reduce((s, i) => s + i.valor_centavos, 0);
      const caixa = (i: any) => i.meio !== 'credito' && i.kind !== 'investimento' && i.kind !== 'meta';
      return {
        de: q.de,
        ate: q.ate ?? null,
        conta: conta && {
          id: conta.id, nome: conta.nome, saldo_centavos: conta.saldo_centavos, sincronizada: conta.sincronizada,
          saldo_banco_centavos: conta.saldo_banco_centavos, saldo_banco_em: conta.saldo_banco_em,
        },
        totais: {
          entradas_centavos: soma((i) => caixa(i) && i.status === 'realizado' && i.tipo === 'receita'),
          saidas_centavos: soma((i) => caixa(i) && i.status === 'realizado' && i.tipo === 'despesa'),
          entradas_previstas_centavos: soma((i) => caixa(i) && i.status === 'previsto' && i.tipo === 'receita'),
          saidas_previstas_centavos: soma((i) => caixa(i) && i.status === 'previsto' && i.tipo === 'despesa'),
          compras_credito_centavos: soma((i) => i.meio === 'credito'),
          guardado_centavos: soma((i) => (i.kind === 'investimento' || i.kind === 'meta') && i.tipo === 'despesa')
            - soma((i) => (i.kind === 'investimento' || i.kind === 'meta') && i.tipo === 'receita'),
          sem_par_no_banco: itens.filter((i) => i.sem_par_no_banco).length,
        },
        itens,
        truncado: itens.length >= q.limit,
      };
    });
  });
}
