// Carga da Pluggy → finanças da casa.
//
// Para cada conta da Pluggy VINCULADA a uma conta/cartão do Vida:
//   1. busca as transações desde a última carga (com folga de dias, porque bancos postam atrasado);
//   2. descarta as já vistas (pluggy_transacoes é o livro de idempotência);
//   3. classifica (dominio.ts) e aplica, em ordem de data:
//      - conta: CONFERE o que já existe no Vida (lançamento manual/previsto, aporte/resgate de investimento,
//        movimento de meta: mesma conta e valor, data ±4 dias; fixos previstos aceitam ±10% e assumem o
//        valor real). Pagamento de fatura abate a fatura em aberto. Sem par → lançamento novo origem=pluggy.
//      - cartão: compra (à vista ou parcelada) vira UMA compra no crédito com todas as parcelas, como no
//        lançamento manual e na importação de fatura. Parcelas seguintes da mesma compra só são anotadas.
//
// Carga COMPLETA (botão "Atualizar do banco"): busca tudo desde "importar desde" e reprocessa o que já foi visto:
//   - ignoradas são reavaliadas (ex.: estava pendente e o banco confirmou);
//   - conferidas cujo lançamento do Vida foi apagado voltam como lançamento do banco;
//   - o que veio do banco tem data/valor/descrição atualizados e a categoria refeita pelos identificadores
//     (lançamento seu conferido pelo banco só ganha categoria se estiver sem).
// A carga automática (diária e ao abrir o painel) segue incremental.
import type { PoolClient } from 'pg';
import { pool, tx } from '../../../core/db.js';
import { hojeSP, somarDias } from '../../../core/datas.js';
import { normalizar } from '../importacao/leitor.js';
import { chaveDescricao, sugerirCategoria, type Categoria } from '../importacao/regras.js';
import { categoriaPorIdentificador } from '../dominio/identificadores.js';
import { carregarIdentificadores, type IdentificadorRow } from '../servicos/identificadores.js';
import { criarLancamento } from '../servicos/lancamentos.js';
import { classificar, palpiteCategoria, type TxPluggy } from './dominio.js';
import { pluggy, PluggyError, type PluggyAccount } from './client.js';

const FOLGA_DIAS = 10;

export type ResumoSync = {
  itens: number; contas: number; novas: number; importadas: number; conciliadas: number;
  pagamentos_fatura: number; ignoradas: number; reprocessadas: number; atualizadas: number; completa: boolean; erros: string[];
};
const resumoVazio = (completa = false): ResumoSync => ({
  itens: 0, contas: 0, novas: 0, importadas: 0, conciliadas: 0, pagamentos_fatura: 0, ignoradas: 0, reprocessadas: 0, atualizadas: 0, completa, erros: [],
});
const CONTADORES = ['contas', 'novas', 'importadas', 'conciliadas', 'pagamentos_fatura', 'ignoradas', 'reprocessadas', 'atualizadas'] as const;

const reais = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100));
type Db = PoolClient | typeof pool;

// ------------------------------------------------------------------ contas da Pluggy
export async function atualizarContasDoItem(c: Db, casaId: string, itemRowId: string, contas: PluggyAccount[]) {
  for (const a of contas) {
    await c.query(
      `insert into pluggy_contas (casa_id, pluggy_item_id, account_id, tipo, subtipo, nome, numero,
                                  saldo_centavos, limite_centavos, limite_livre_centavos, saldo_em)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
       on conflict (casa_id, account_id) do update set
         pluggy_item_id = excluded.pluggy_item_id, tipo = excluded.tipo, subtipo = excluded.subtipo,
         nome = excluded.nome, numero = excluded.numero, saldo_centavos = excluded.saldo_centavos,
         limite_centavos = excluded.limite_centavos, limite_livre_centavos = excluded.limite_livre_centavos, saldo_em = now()`,
      [casaId, itemRowId, a.id, a.type, a.subtype ?? null, (a.marketingName || a.name || 'Conta').slice(0, 80), a.number ?? null,
        reais(a.balance), reais(a.creditData?.creditLimit), reais(a.creditData?.availableCreditLimit)],
    );
  }
}

// ------------------------------------------------------------------ sincronização
/** Sincroniza todos os itens da casa. Lock por casa: duas cargas simultâneas não duplicam nada. */
export async function sincronizarCasa(casaId: string, opts: { completa?: boolean } = {}): Promise<ResumoSync & { em_andamento?: boolean }> {
  const completa = !!opts.completa;
  const lockClient = await pool.connect();
  try {
    const lk = await lockClient.query<{ ok: boolean }>('select pg_try_advisory_lock(727002, hashtext($1)) as ok', [casaId]);
    if (!lk.rows[0].ok) return { ...resumoVazio(completa), em_andamento: true };
    try {
      const itens = await pool.query<{ id: string; item_id: string }>('select id, item_id from pluggy_itens where casa_id = $1 order by created_at', [casaId]);
      const total = resumoVazio(completa);
      for (const it of itens.rows) {
        const r = await sincronizarItem(casaId, it.id, it.item_id, completa);
        total.itens++;
        for (const k of CONTADORES) total[k] += r[k];
        total.erros.push(...r.erros);
      }
      return total;
    } finally {
      await lockClient.query('select pg_advisory_unlock(727002, hashtext($1))', [casaId]);
    }
  } finally {
    lockClient.release();
  }
}

/** Contexto de categorias carregado uma vez por carga: categorias da casa e o que já foi usado por descrição. */
type Contexto = { categorias: Categoria[]; historico: Record<'receita' | 'despesa', Map<string, string>>; identificadores: IdentificadorRow[] };

async function carregarContexto(casaId: string): Promise<Contexto> {
  const categorias = (await pool.query<Categoria>('select id, nome, tipo from categorias where casa_id = $1', [casaId])).rows;
  const hist = (await pool.query<{ descricao: string; categoria_id: string; tipo: 'receita' | 'despesa' }>(
    `select descricao, categoria_id, tipo from lancamentos where casa_id = $1 and categoria_id is not null
      order by created_at desc limit 5000`, [casaId])).rows;
  const historico = { receita: new Map<string, string>(), despesa: new Map<string, string>() };
  for (const l of hist) {
    const k = chaveDescricao(l.descricao);
    if (k && !historico[l.tipo].has(k)) historico[l.tipo].set(k, l.categoria_id);
  }
  return { categorias, historico, identificadores: await carregarIdentificadores(pool, casaId) };
}

/**
 * Primeiro os identificadores da casa (termo na descrição, depois a categoria que o banco mandou).
 * Despesa: mesma sugestão da importação de fatura (histórico da casa → categoria do banco → palavras-chave).
 * Receita: histórico da casa ou palpite pela categoria da Pluggy (ex.: Salary → Salário).
 */
function categoriaPara(ctx: Contexto, t: TxPluggy, descricao: string, tipo: 'receita' | 'despesa'): string | null {
  const porId = categoriaPorIdentificador(descricao, t.category, tipo, ctx.identificadores);
  if (porId) return porId.categoria_id;
  const palpite = palpiteCategoria(t.category);
  if (tipo === 'despesa') return sugerirCategoria(descricao, palpite ?? t.category ?? null, ctx.historico.despesa, ctx.categorias);
  const doHistorico = ctx.historico.receita.get(chaveDescricao(descricao));
  if (doHistorico) return doHistorico;
  if (!palpite) return null;
  return ctx.categorias.find((c) => c.tipo === 'receita' && normalizar(c.nome) === normalizar(palpite))?.id ?? null;
}

async function sincronizarItem(casaId: string, itemRowId: string, itemId: string, completa: boolean): Promise<ResumoSync> {
  const res = resumoVazio(completa);
  const api = pluggy();
  try {
    const item = await api.getItem(itemId);
    await pool.query(
      'update pluggy_itens set nome = coalesce($3, nome), status = $4, consentimento_ate = $5 where id = $1 and casa_id = $2',
      [itemRowId, casaId, item.connector?.name ?? null, item.status, item.consentExpiresAt ?? null],
    );
    await atualizarContasDoItem(pool, casaId, itemRowId, await api.listAccounts(itemId));

    const vinculadas = await pool.query(
      'select * from pluggy_contas where pluggy_item_id = $1 and (conta_id is not null or cartao_id is not null) order by tipo, nome',
      [itemRowId],
    );
    const hoje = hojeSP();
    const ctx = vinculadas.rowCount ? await carregarContexto(casaId) : null;
    for (const pc of vinculadas.rows) {
      res.contas++;
      const de = !completa && pc.ultima_transacao ? somarDias(pc.ultima_transacao, -FOLGA_DIAS) : pc.importar_desde;
      // no cartão, parcelas futuras vêm com data à frente: olhamos um ciclo adiante
      const ate = pc.tipo === 'CREDIT' ? somarDias(hoje, 40) : hoje;
      const txs = await api.listTransactions(pc.account_id, de < pc.importar_desde ? pc.importar_desde : de, ate);
      const vistos = new Map((await pool.query<Registro>(
        `select id, transaction_id, resultado, lancamento_id, fatura_id, investimento_movimento_id, meta_movimento_id
           from pluggy_transacoes where casa_id = $1 and transaction_id = any($2)`,
        [casaId, txs.map((t) => t.id)],
      )).rows.map((r) => [r.transaction_id, r]));
      const ordenadas = [...txs].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      const contar = (r: Resultado) => {
        if (r === 'importada') res.importadas++;
        else if (r === 'conciliada') res.conciliadas++;
        else if (r === 'pagamento_fatura') res.pagamentos_fatura++;
        else res.ignoradas++;
      };
      for (const t of ordenadas) {
        const visto = vistos.get(t.id);
        if (visto && !completa) continue;
        try {
          if (!visto) {
            res.novas++;
            contar(await tx((c) => aplicarTransacao(c, casaId, pc, t, ctx!)));
          } else {
            const r = await tx((c) => reprocessar(c, casaId, pc, t, visto, ctx!));
            if (r === 'reaplicada') res.reprocessadas++;
            else if (r === 'atualizada') res.atualizadas++;
          }
        } catch (e) {
          res.erros.push(`${pc.nome}: ${t.description} (${t.date.slice(0, 10)}): ${(e as Error).message}`);
        }
      }
      const maior = txs.map((t) => t.date.slice(0, 10)).filter((d) => d <= hoje).sort().pop();
      if (maior) {
        await pool.query(
          'update pluggy_contas set ultima_transacao = greatest(coalesce(ultima_transacao, $2::date), $2::date) where id = $1', [pc.id, maior]);
      }
    }
    await pool.query('update pluggy_itens set ultimo_sync_em = now(), ultimo_erro = $2 where id = $1', [itemRowId, res.erros[0] ?? null]);
  } catch (e) {
    const msg = e instanceof PluggyError && e.status === 404 ? 'Item não encontrado na Pluggy (foi removido do Meu Pluggy?)' : (e as Error).message;
    res.erros.push(msg);
    await pool.query('update pluggy_itens set ultimo_sync_em = now(), ultimo_erro = $2 where id = $1', [itemRowId, msg]);
  }
  return res;
}

type Resultado = 'importada' | 'conciliada' | 'pagamento_fatura' | 'ignorada';
type Registro = {
  id: string; transaction_id: string; resultado: Resultado; lancamento_id: string | null; fatura_id: string | null;
  investimento_movimento_id: string | null; meta_movimento_id: string | null;
};

/**
 * Carga completa: transação do banco que já tinha sido vista.
 *   reaplicada  = estava ignorada, ou conferida com algo do Vida que foi apagado: processa de novo do zero;
 *   atualizada  = lançamento ligado a ela mudou (data/valor/descrição do banco ou categoria pelos identificadores);
 *   igual       = nada a fazer.
 */
async function reprocessar(c: PoolClient, casaId: string, pc: any, t: TxPluggy, v: Registro, ctx: Contexto): Promise<'reaplicada' | 'atualizada' | 'igual'> {
  const orfa = v.resultado === 'conciliada' && !v.lancamento_id && !v.fatura_id && !v.investimento_movimento_id && !v.meta_movimento_id;
  if (v.resultado === 'ignorada' || orfa) {
    await c.query('delete from pluggy_transacoes where id = $1', [v.id]);
    const r = await aplicarTransacao(c, casaId, pc, t, ctx);
    return r === 'ignorada' && v.resultado === 'ignorada' ? 'igual' : 'reaplicada';
  }
  // o banco pode corrigir status/descrição: o registro guarda a versão mais recente
  await c.query('update pluggy_transacoes set status_banco = $2, bruto = $3 where id = $1', [v.id, t.status ?? null, JSON.stringify(t)]);
  if (!v.lancamento_id) return 'igual';

  const l = (await c.query<{ id: string; origem: string; tipo: 'receita' | 'despesa'; meio: string; data: string; valor_centavos: string; descricao: string; categoria_id: string | null; parcelas_total: number }>(
    `select id, origem, tipo, meio, data::text, valor_centavos, descricao, categoria_id, parcelas_total from lancamentos where id = $1 and casa_id = $2`,
    [v.lancamento_id, casaId])).rows[0];
  if (!l) return 'igual';
  const cl = classificar(t, pc.tipo);
  const descricao = cl.acao === 'movimento' || cl.acao === 'compra_credito' ? cl.descricao : (t.description || l.descricao);
  const mud: Record<string, unknown> = {};

  // categoria: no que veio do banco, o identificador manda; sem identificador, mantém a atual (pode ter sido
  // ajustada à mão) ou sugere se estiver vazia. Lançamento seu conferido pelo banco: só preenche se vazio.
  const porId = categoriaPorIdentificador(descricao, t.category, l.tipo, ctx.identificadores)?.categoria_id ?? null;
  const cat = l.origem === 'pluggy'
    ? porId ?? l.categoria_id ?? categoriaPara(ctx, t, descricao, l.tipo)
    : l.categoria_id ?? porId ?? categoriaPara(ctx, t, descricao, l.tipo);
  if (cat && cat !== l.categoria_id) mud.categoria_id = cat;

  // dados do banco: só no que veio do banco e fora do cartão (compra parcelada tem parcelas já distribuídas)
  if (l.origem === 'pluggy' && cl.acao === 'movimento' && l.meio !== 'credito') {
    if (cl.data !== l.data) mud.data = cl.data;
    if (cl.valorCentavos !== Number(l.valor_centavos)) mud.valor_centavos = cl.valorCentavos;
    if (descricao && descricao !== l.descricao) mud.descricao = descricao.slice(0, 120);
  }
  const campos = Object.keys(mud);
  if (!campos.length) return 'igual';
  await c.query(
    `update lancamentos set ${campos.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and casa_id = $2`,
    [l.id, casaId, ...campos.map((k) => mud[k])]);
  return 'atualizada';
}
type Vinculo = { motivo?: string | null; lancamento_id?: string | null; fatura_id?: string | null; investimento_movimento_id?: string | null; meta_movimento_id?: string | null };

async function registrar(c: PoolClient, casaId: string, pc: { id: string }, t: TxPluggy, resultado: Resultado, v: Vinculo) {
  const sinal = t.type === 'CREDIT' ? 1 : t.type === 'DEBIT' ? -1 : Math.sign(t.amount);
  await c.query(
    `insert into pluggy_transacoes (casa_id, pluggy_conta_id, transaction_id, data, descricao, valor_centavos, status_banco,
                                    resultado, motivo, lancamento_id, fatura_id, investimento_movimento_id, meta_movimento_id, bruto)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (casa_id, transaction_id) do nothing`,
    [casaId, pc.id, t.id, t.date.slice(0, 10), (t.description || '').slice(0, 200), sinal * Math.round(Math.abs(t.amount) * 100),
      t.status ?? null, resultado, v.motivo ?? null, v.lancamento_id ?? null, v.fatura_id ?? null,
      v.investimento_movimento_id ?? null, v.meta_movimento_id ?? null, JSON.stringify(t)],
  );
  return resultado;
}

/** Já ligado a alguma transação do banco: não pode ser conferido de novo. */
const SEM_VINCULO = 'not exists (select 1 from pluggy_transacoes pt where pt.lancamento_id = l.id)';

const parecidas = (a: string, b: string) => {
  const x = chaveDescricao(a), y = chaveDescricao(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
};
const distDias = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

export async function aplicarTransacao(c: PoolClient, casaId: string, pc: any, t: TxPluggy, ctx: Contexto): Promise<Resultado> {
  const cl = classificar(t, pc.tipo);
  if (cl.acao === 'ignorar') return registrar(c, casaId, pc, t, 'ignorada', { motivo: cl.motivo });

  // ------------------------------------------------------------------ cartão de crédito
  if (cl.acao === 'compra_credito') {
    if (!pc.cartao_id) return registrar(c, casaId, pc, t, 'ignorada', { motivo: 'Conta de crédito vinculada a uma conta corrente' });
    // candidatos: mesma quantidade de parcelas e mesmo total (tolerância de arredondamento), data próxima
    // (sem a data da compra, a estimada pode errar em meses: janela maior). Escolha: data a até 4 dias;
    // senão, descrição parecida (compras vindas de arquivo de fatura têm data estimada).
    const janela = cl.dataExata ? 35 : 31 * cl.parcela + 10;
    const cands = (await c.query<{ id: string; origem: string; data: string; descricao: string; vinculado: boolean }>(
      `select l.id, l.origem, l.data, l.descricao,
              exists (select 1 from pluggy_transacoes pt where pt.lancamento_id = l.id) as vinculado
         from lancamentos l
        where l.casa_id = $1 and l.cartao_id = $2 and l.meio = 'credito' and l.parcelas_total = $3
          and abs(l.valor_centavos - $4::bigint) <= $5 and l.data between $6::date - $7::int and $6::date + $7::int`,
      [casaId, pc.cartao_id, cl.parcelas, cl.valorTotalCentavos, cl.parcelas, cl.data, janela],
    )).rows.filter((l) => cl.parcela > 1 || !l.vinculado);
    const porData = cl.dataExata
      ? cands.filter((l) => distDias(l.data, cl.data) <= 4).sort((a, b) => distDias(a.data, cl.data) - distDias(b.data, cl.data))[0]
      : undefined;
    const par = porData ?? cands.find((l) => parecidas(l.descricao, cl.descricao));
    if (par) {
      await c.query(`update lancamentos set status = 'realizado' where id = $1 and status = 'previsto'`, [par.id]);
      return registrar(c, casaId, pc, t, 'conciliada', {
        lancamento_id: par.id,
        motivo: cl.parcela > 1 ? `Parcela ${cl.parcela}/${cl.parcelas} de compra já registrada` : par.origem === 'manual' ? 'Bateu com compra já lançada' : null,
      });
    }
    const id = await criarLancamento(c, casaId, {
      tipo: 'despesa', descricao: cl.descricao, valor_centavos: cl.valorTotalCentavos, data: cl.data, meio: 'credito',
      cartao_id: pc.cartao_id, categoria_id: categoriaPara(ctx, t, cl.descricao, 'despesa'),
      parcelas_total: cl.parcelas, parcelas_pagas_antes: cl.parcela - 1, status: 'realizado',
    }, { origem: 'pluggy' });
    return registrar(c, casaId, pc, t, 'importada', {
      lancamento_id: id,
      motivo: cl.parcela > 1 ? `Compra anterior à carga: parcelas 1 a ${cl.parcela - 1} consideradas já pagas` : null,
    });
  }

  // ------------------------------------------------------------------ conta corrente / poupança
  if (!pc.conta_id) return registrar(c, casaId, pc, t, 'ignorada', { motivo: 'Conta bancária vinculada a um cartão' });

  if (cl.pagamentoFatura) {
    // fatura em aberto (de preferência de cartão pago por esta conta) com saldo mais próximo do valor
    const f = await c.query<{ id: string }>(
      `select f.id from faturas f join cartoes ca on ca.id = f.cartao_id
         cross join lateral (select coalesce(sum(p.valor_centavos), 0) as total from parcelas p where p.fatura_id = f.id) s
        where f.casa_id = $1 and s.total - f.valor_pago_centavos > 0
          and f.data_vencimento between $2::date - 20 and $2::date + 15
        order by (ca.conta_pagamento_id = $3) desc nulls last, abs((s.total - f.valor_pago_centavos) - $4::bigint), f.data_vencimento
        limit 1`,
      [casaId, cl.data, pc.conta_id, cl.valorCentavos],
    );
    if (f.rowCount) {
      await c.query(
        'update faturas set valor_pago_centavos = valor_pago_centavos + $2, pago_em = $3, conta_pagamento_id = $4 where id = $1',
        [f.rows[0].id, cl.valorCentavos, cl.data, pc.conta_id],
      );
      return registrar(c, casaId, pc, t, 'pagamento_fatura', { fatura_id: f.rows[0].id });
    }
    // sem fatura correspondente: segue como despesa comum (aparece no extrato para alguém decidir)
  }

  // aporte/resgate de investimento ou guardar/retirar de meta já registrado no Vida
  const inv = await c.query<{ id: string; tipo: string }>(
    `select m.id, m.tipo from investimentos_movimentos m
      where m.casa_id = $1 and m.conta_id = $2 and m.tipo = $3 and m.valor_centavos = $4
        and m.data between $5::date - 4 and $5::date + 4
        and not exists (select 1 from pluggy_transacoes pt where pt.investimento_movimento_id = m.id)
      order by abs(m.data - $5::date) limit 1`,
    [casaId, pc.conta_id, cl.tipo === 'despesa' ? 'aporte' : 'resgate', cl.valorCentavos, cl.data],
  );
  if (inv.rowCount) {
    return registrar(c, casaId, pc, t, 'conciliada', {
      investimento_movimento_id: inv.rows[0].id, motivo: inv.rows[0].tipo === 'aporte' ? 'Aporte em investimento já registrado' : 'Resgate de investimento já registrado',
    });
  }
  const meta = await c.query<{ id: string }>(
    `select m.id from metas_movimentos m
      where m.casa_id = $1 and m.conta_id = $2 and m.valor_centavos = $3
        and m.data between $4::date - 4 and $4::date + 4
        and not exists (select 1 from pluggy_transacoes pt where pt.meta_movimento_id = m.id)
      order by abs(m.data - $4::date) limit 1`,
    [casaId, pc.conta_id, cl.tipo === 'despesa' ? cl.valorCentavos : -cl.valorCentavos, cl.data],
  );
  if (meta.rowCount) {
    return registrar(c, casaId, pc, t, 'conciliada', { meta_movimento_id: meta.rows[0].id, motivo: 'Movimento de meta já registrado' });
  }

  // 1) lançamento com o mesmo valor exato
  const exato = await c.query<{ id: string }>(
    `select l.id from lancamentos l
      where l.casa_id = $1 and l.meio <> 'credito' and l.tipo = $2 and l.valor_centavos = $3
        and (l.conta_id = $4 or (l.conta_id is null and l.status = 'previsto'))
        and l.data between $5::date - 4 and $5::date + 4 and l.origem = 'manual' and ${SEM_VINCULO}
      order by abs(l.data - $5::date), (l.status = 'previsto') desc limit 1`,
    [casaId, cl.tipo, cl.valorCentavos, pc.conta_id, cl.data],
  );
  // 2) fixo previsto (salário, conta de luz) com valor parecido: confirma com o valor real (só se o par for único)
  const aprox = exato.rowCount ? null : await c.query<{ id: string }>(
    `select l.id from lancamentos l
      where l.casa_id = $1 and l.meio <> 'credito' and l.tipo = $2 and l.status = 'previsto' and l.recorrencia_id is not null
        and (l.conta_id = $4 or l.conta_id is null)
        and abs(l.valor_centavos - $3::bigint) <= greatest($3::bigint / 10, 100)
        and l.data between $5::date - 5 and $5::date + 5 and ${SEM_VINCULO}
      order by abs(l.valor_centavos - $3::bigint), abs(l.data - $5::date) limit 2`,
    [casaId, cl.tipo, cl.valorCentavos, pc.conta_id, cl.data],
  );
  const par = exato.rowCount ? exato.rows[0] : aprox?.rowCount === 1 ? aprox.rows[0] : null;
  if (par) {
    await c.query(
      `update lancamentos set status = 'realizado', data = $2, valor_centavos = $3, conta_id = $4 where id = $1`,
      [par.id, cl.data, cl.valorCentavos, pc.conta_id],
    );
    return registrar(c, casaId, pc, t, 'conciliada', { lancamento_id: par.id });
  }

  const id = await criarLancamento(c, casaId, {
    tipo: cl.tipo, descricao: cl.descricao, valor_centavos: cl.valorCentavos, data: cl.data, meio: cl.meio,
    conta_id: pc.conta_id, categoria_id: categoriaPara(ctx, t, cl.descricao, cl.tipo), status: 'realizado',
    observacao: cl.pagamentoFatura ? 'Pagamento de fatura sem fatura correspondente no Vida' : null,
  }, { origem: 'pluggy' });
  return registrar(c, casaId, pc, t, 'importada', { lancamento_id: id });
}

/** Carga "preguiçosa": se a última tem mais de 12h, dispara em segundo plano (o Render free dorme; o cron pode falhar). */
export async function sincronizarSeAtrasado(casaId: string, log: { warn: (o: unknown, m: string) => void }) {
  const r = await pool.query<{ atrasado: boolean }>(
    `select coalesce(bool_or(ultimo_sync_em is null or ultimo_sync_em < now() - interval '12 hours'), false) as atrasado
       from pluggy_itens where casa_id = $1`,
    [casaId],
  );
  if (!r.rows[0].atrasado) return;
  sincronizarCasa(casaId).catch((e) => log.warn({ err: e }, 'carga Pluggy em segundo plano falhou'));
}
