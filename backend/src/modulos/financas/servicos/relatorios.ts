// Carrega os movimentos da casa e monta o relatório (a análise em si está em dominio/relatorio.ts).
import type { PoolClient } from 'pg';
import { competencia, diaNoMes, hojeSP, mesDe, somarMeses, ultimoDia } from '../../../core/datas.js';
import { montarRelatorio, type Gasto, type Receita } from '../dominio/relatorio.js';
import { contasComSaldo } from './consultas.js';
import { carregarInvestimentos, listarMetas, totaisInvestimentos } from './investimentos.js';
import { materializarMes } from './recorrencias.js';
import { listarDividas, listarInadimplencias } from '../rotas/pessoas.js';

const GASTOS = `
select to_char(date_trunc('month', l.data), 'YYYY-MM-DD') as competencia, l.data::text as data, l.valor_centavos::bigint as valor_centavos,
       l.descricao, l.categoria_id, cat.nome as categoria_nome, cat.cor as categoria_cor, cat.natureza, l.meio,
       l.id as lancamento_id, l.valor_centavos::bigint as valor_compra_centavos, l.parcelas_total::int as parcelas_total,
       (l.recorrencia_id is not null) as recorrente
  from lancamentos l left join categorias cat on cat.id = l.categoria_id
 where l.casa_id = $1 and l.tipo = 'despesa' and l.status = 'realizado' and l.meio <> 'credito' and l.data between $2 and $3
union all
select to_char(f.competencia, 'YYYY-MM-DD'), l.data::text, p.valor_centavos::bigint,
       l.descricao, l.categoria_id, cat.nome, cat.cor, cat.natureza, l.meio,
       l.id, l.valor_centavos::bigint, l.parcelas_total::int, (l.recorrencia_id is not null)
  from parcelas p
  join faturas f on f.id = p.fatura_id
  join lancamentos l on l.id = p.lancamento_id
  left join categorias cat on cat.id = l.categoria_id
 where l.casa_id = $1 and l.tipo = 'despesa' and l.status = 'realizado' and f.competencia between $2 and $3`;

/** Relatório dos últimos `meses` meses fechados + o ritmo do mês corrente. */
export async function relatorio(c: PoolClient, casaId: string, meses: number) {
  const hoje = hojeSP();
  const atual = mesDe(hoje);
  await materializarMes(c, casaId, atual);
  const lista = Array.from({ length: meses }, (_, i) => competencia(somarMeses(atual, i - meses)));
  const ini = lista[0];
  const fimAtual = diaNoMes(atual.ano, atual.mes, ultimoDia(atual.ano, atual.mes));
  const fimPeriodo = diaNoMes(somarMeses(atual, -1).ano, somarMeses(atual, -1).mes, ultimoDia(somarMeses(atual, -1).ano, somarMeses(atual, -1).mes));

  const num = (r: any) => ({ ...r, valor_centavos: Number(r.valor_centavos), valor_compra_centavos: Number(r.valor_compra_centavos) });
  const gastos: Gasto[] = (await c.query(GASTOS, [casaId, ini, fimPeriodo])).rows.map(num);
  const receitas: Receita[] = (await c.query(
    `select to_char(date_trunc('month', data), 'YYYY-MM-DD') as competencia, valor_centavos::bigint as valor_centavos,
            (recorrencia_id is not null) as recorrente
       from lancamentos where casa_id = $1 and tipo = 'receita' and status = 'realizado' and data between $2 and $3`,
    [casaId, ini, fimPeriodo],
  )).rows.map((r) => ({ ...r, valor_centavos: Number(r.valor_centavos) }));

  // mês corrente: o que já pesou + o que ainda está previsto (fixos, faturas que vencem no mês)
  const compAtual = competencia(atual);
  const doMes = (await c.query(GASTOS, [casaId, compAtual, fimAtual])).rows.map(num) as Gasto[];
  const prevMes = await c.query<{ despesas: string; receitas: string }>(
    `select coalesce(sum(valor_centavos) filter (where tipo = 'despesa' and meio <> 'credito' and status = 'previsto'), 0) as despesas,
            coalesce(sum(valor_centavos) filter (where tipo = 'receita' and status = 'realizado'), 0) as receitas
       from lancamentos where casa_id = $1 and data between $2 and $3`,
    [casaId, compAtual, fimAtual],
  );
  // a fatura que vence neste mês já é conhecida: entra inteira (não se projeta pelo ritmo diário)
  const cartaoNoMes = doMes.filter((g) => g.meio === 'credito').reduce((s, g) => s + g.valor_centavos, 0);

  const futuras = await c.query<{ s: string }>(
    `select coalesce(sum(p.valor_centavos), 0) as s from parcelas p join faturas f on f.id = p.fatura_id
      where f.casa_id = $1 and f.competencia > $2`,
    [casaId, compAtual],
  );

  // reserva: contas fora do disponível + investimentos + metas guardadas fora de investimentos
  const contas = await contasComSaldo(c, casaId);
  const invs = await carregarInvestimentos(c, casaId);
  const metas = (await listarMetas(c, casaId, invs)).filter((m) => !m.arquivada);
  const reserva = contas.filter((x) => x.ativa && !x.conta_no_disponivel).reduce((s, x) => s + x.saldo_centavos, 0)
    + totaisInvestimentos(invs).saldo_liquido_centavos
    + metas.reduce((s, m) => s + m.guardado_centavos - m.em_investimentos_centavos, 0);

  const dividas = (await listarDividas(c, casaId)).filter((d) => d.ativa && d.forma_pagamento !== 'folha');
  const inads = (await listarInadimplencias(c, casaId)).filter((i) => i.status === 'acordo' && i.acordo_proxima);
  const parcelasDividas = dividas.reduce((s, d) => s + d.valor_parcela_centavos, 0)
    + inads.reduce((s, i) => s + i.acordo_valor_parcela_centavos, 0);

  return montarRelatorio(lista, gastos, receitas, {
    hoje,
    mes_atual: compAtual,
    dias_no_mes_atual: ultimoDia(atual.ano, atual.mes),
    reserva_centavos: Math.max(0, reserva),
    saldo_contas_centavos: contas.filter((x) => x.ativa && x.conta_no_disponivel).reduce((s, x) => s + x.saldo_centavos, 0),
    parcelas_dividas_centavos: parcelasDividas,
    parcelas_futuras_centavos: Number(futuras.rows[0].s),
    mes_atual_gasto_centavos: doMes.reduce((s, g) => s + g.valor_centavos, 0),
    mes_atual_cartao_centavos: cartaoNoMes,
    mes_atual_previsto_centavos: Number(prevMes.rows[0].despesas),
    mes_atual_receitas_centavos: Number(prevMes.rows[0].receitas),
  });
}
