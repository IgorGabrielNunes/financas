import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { pool, tx } from '../../../core/db.js';
import { cid, exigirAdmin, uid } from '../../../core/auth.js';
import { env, pluggyAvisos } from '../../../core/env.js';
import { badRequest, conflict, HttpError, notFound } from '../../../core/errors.js';
import { hojeSP, somarDias } from '../../../core/datas.js';
import { data, id, paramId, parse } from '../../../core/validacao.js';
import { diaDe } from './dominio.js';
import { pluggy, pluggyDisponivel, PluggyError } from './client.js';
import { atualizarContasDoItem, sincronizarCasa } from './sync.js';

const vinculoBody = z.union([
  z.object({ desvincular: z.literal(true) }),
  z.object({
    conta_id: id.optional(),
    cartao_id: id.optional(),
    criar: z.boolean().optional(),                // cria a conta/cartão no Vida com os dados do banco
    dia_fechamento: z.number().int().min(1).max(31).optional(),
    dia_vencimento: z.number().int().min(1).max(31).optional(),
    importar_desde: data.optional(),
  }),
]);

/** Rotas autenticadas. Ver é de todos da casa; conectar/vincular é do administrador. */
export async function pluggyRoutes(app: FastifyInstance) {
  app.get('/pluggy', async (req) => {
    const casaId = cid(req);
    const itens = (await pool.query(
      `select id, item_id, nome, status, consentimento_ate, ultimo_sync_em, ultimo_erro, created_at
         from pluggy_itens where casa_id = $1 order by created_at`, [casaId])).rows;
    const contas = (await pool.query(
      `select pc.id, pc.pluggy_item_id, pc.account_id, pc.tipo, pc.subtipo, pc.nome, pc.numero, pc.saldo_centavos,
              pc.limite_centavos, pc.limite_livre_centavos, pc.saldo_em, pc.conta_id, pc.cartao_id, pc.importar_desde,
              pc.ultima_transacao, ct.nome as conta_nome, ca.nome as cartao_nome,
              (select count(*)::int from pluggy_transacoes pt where pt.pluggy_conta_id = pc.id) as qtd_transacoes
         from pluggy_contas pc
         left join contas ct on ct.id = pc.conta_id
         left join cartoes ca on ca.id = pc.cartao_id
        where pc.casa_id = $1 order by pc.tipo, pc.nome`, [casaId])).rows;
    return {
      configurado: pluggyDisponivel(),
      avisos: pluggyAvisos,
      itens: itens.map((i) => ({ ...i, contas: contas.filter((c) => c.pluggy_item_id === i.id) })),
    };
  });

  /** Cadastra um item do Meu Pluggy (o ID copiado do dashboard da Pluggy) e lê as contas dele. */
  app.post('/pluggy/itens', { onRequest: exigirAdmin }, async (req, reply) => {
    const b = parse(z.object({ item_id: z.string().trim().min(8).max(80) }), req.body);
    const casaId = cid(req);
    let item;
    try {
      item = await pluggy().getItem(b.item_id);
    } catch (e) {
      if (e instanceof PluggyError && (e.status === 404 || e.status === 400)) throw notFound('Item na Pluggy');
      throw e;
    }
    const contas = await pluggy().listAccounts(b.item_id);
    const row = await tx(async (c) => {
      const r = await c.query(
        `insert into pluggy_itens (casa_id, item_id, nome, status, consentimento_ate, criado_por) values ($1,$2,$3,$4,$5,$6)
         on conflict (casa_id, item_id) do update set nome = excluded.nome, status = excluded.status,
           consentimento_ate = excluded.consentimento_ate
         returning *`,
        [casaId, b.item_id, item.connector?.name ?? null, item.status, item.consentExpiresAt ?? null, uid(req)],
      );
      await atualizarContasDoItem(c, casaId, r.rows[0].id, contas);
      return r.rows[0];
    });
    return reply.code(201).send(row);
  });

  /** Remove a conexão do Vida. Os lançamentos importados ficam (viram histórico). */
  app.delete('/pluggy/itens/:id', { onRequest: exigirAdmin }, async (req, reply) => {
    const r = await pool.query('delete from pluggy_itens where id = $1 and casa_id = $2', [paramId(req), cid(req)]);
    if (!r.rowCount) throw notFound('Conexão');
    return reply.code(204).send();
  });

  /** Vincula uma conta do banco a uma conta/cartão do Vida (ou cria), ou desfaz o vínculo. */
  app.put('/pluggy/contas/:id', { onRequest: exigirAdmin }, async (req) => {
    const b = parse(vinculoBody, req.body);
    const casaId = cid(req);
    const pcId = paramId(req);
    return tx(async (c) => {
      const r = await c.query('select * from pluggy_contas where id = $1 and casa_id = $2 for update', [pcId, casaId]);
      if (!r.rowCount) throw notFound('Conta do banco');
      const pc = r.rows[0];

      if ('desvincular' in b) {
        await c.query('update pluggy_contas set conta_id = null, cartao_id = null where id = $1', [pcId]);
        return { ok: true };
      }

      let contaId: string | null = null;
      let cartaoId: string | null = null;
      if (pc.tipo === 'BANK') {
        if (b.cartao_id) throw badRequest('Conta bancária só pode ser vinculada a uma conta do Vida');
        if (b.criar) {
          contaId = (await c.query(
            `insert into contas (casa_id, nome, tipo, saldo_inicial_centavos) values ($1,$2,$3,0) returning id`,
            [casaId, pc.nome.slice(0, 60), pc.subtipo === 'SAVINGS_ACCOUNT' ? 'poupanca' : 'corrente'])).rows[0].id;
        } else {
          if (!b.conta_id) throw badRequest('Informe conta_id ou criar: true');
          if (!(await c.query('select 1 from contas where id = $1 and casa_id = $2', [b.conta_id, casaId])).rowCount) throw notFound('Conta');
          contaId = b.conta_id;
        }
      } else {
        if (b.conta_id) throw badRequest('Cartão de crédito do banco só pode ser vinculado a um cartão do Vida');
        if (b.criar) {
          // Open Finance costuma não informar o fechamento: sem ele, pedimos os dias
          const itemId = (await c.query('select item_id from pluggy_itens where id = $1', [pc.pluggy_item_id])).rows[0].item_id;
          const bruto = await pluggy().listAccounts(itemId).then((l) => l.find((a) => a.id === pc.account_id)).catch(() => undefined);
          const venc = b.dia_vencimento ?? diaDe(bruto?.creditData?.balanceDueDate);
          const fech = b.dia_fechamento ?? diaDe(bruto?.creditData?.balanceCloseDate);
          if (!venc || !fech) throw badRequest('O banco não informou fechamento/vencimento: informe dia_fechamento e dia_vencimento');
          cartaoId = (await c.query(
            `insert into cartoes (casa_id, nome, final, limite_centavos, dia_fechamento, dia_vencimento, bandeira)
             values ($1,$2,$3,$4,$5,$6,$7) returning id`,
            [casaId, pc.nome.slice(0, 60), /^\d{4}$/.test(pc.numero ?? '') ? pc.numero : null, pc.limite_centavos ?? 0, fech, venc,
              bruto?.creditData?.brand ?? null])).rows[0].id;
        } else {
          if (!b.cartao_id) throw badRequest('Informe cartao_id ou criar: true');
          if (!(await c.query('select 1 from cartoes where id = $1 and casa_id = $2', [b.cartao_id, casaId])).rowCount) throw notFound('Cartão');
          cartaoId = b.cartao_id;
        }
      }
      const dup = await c.query('select 1 from pluggy_contas where id <> $1 and (conta_id = $2 or cartao_id = $3)', [pcId, contaId, cartaoId]);
      if (dup.rowCount) throw conflict('Essa conta/cartão do Vida já está vinculada a outra conta do banco');
      const desde = b.importar_desde ?? pc.importar_desde ?? somarDias(hojeSP(), -30);
      // mudou a data de início: a próxima carga recomeça dela
      await c.query(
        `update pluggy_contas set conta_id = $2, cartao_id = $3, importar_desde = $4,
           ultima_transacao = case when importar_desde = $4::date then ultima_transacao else null end
          where id = $1`,
        [pcId, contaId, cartaoId, desde],
      );
      return { ok: true, conta_id: contaId, cartao_id: cartaoId };
    });
  });

  /** Atualiza agora (lê o que o Meu Pluggy já sincronizou com o banco). */
  app.post('/pluggy/sincronizar', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => {
    if (!pluggyDisponivel()) throw new HttpError(503, 'Integração Pluggy não configurada no servidor');
    // botão "Atualizar do banco": carga completa (rebusca tudo desde "importar desde" e reprocessa o que já existe)
    const b = parse(z.object({ completa: z.boolean().default(true) }), req.body ?? {});
    return sincronizarCasa(cid(req), { completa: b.completa });
  });

  /** Diário: o que veio do banco e o que o Vida fez com cada transação. */
  app.get('/pluggy/transacoes', async (req) => {
    const q = parse(z.object({
      resultado: z.enum(['importada', 'conciliada', 'pagamento_fatura', 'ignorada']).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }), req.query);
    return (await pool.query(
      `select pt.id, pt.transaction_id, pt.data, pt.descricao, pt.valor_centavos, pt.status_banco, pt.resultado, pt.motivo,
              pt.lancamento_id, pt.fatura_id, pt.created_at, pc.nome as conta_banco
         from pluggy_transacoes pt join pluggy_contas pc on pc.id = pt.pluggy_conta_id
        where pt.casa_id = $1 and ($2::text is null or pt.resultado = $2)
        order by pt.data desc, pt.created_at desc limit $3`,
      [cid(req), q.resultado ?? null, q.limit])).rows;
  });
}

/**
 * Carga diária de todas as casas. Fora do JWT, protegida por PLUGGY_CRON_TOKEN (Bearer).
 * Chamada pelo GitHub Actions (.github/workflows/pluggy-diario.yml): o Render free não tem cron.
 */
export async function pluggyPublico(app: FastifyInstance) {
  app.post('/interno/pluggy/sincronizar', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const recebido = Buffer.from(req.headers.authorization ?? '');
    const esperado = Buffer.from(`Bearer ${env.PLUGGY_CRON_TOKEN ?? ''}`);
    if (!env.PLUGGY_CRON_TOKEN || recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) {
      return reply.code(401).send({ erro: 'não autorizado' });
    }
    if (!pluggyDisponivel()) return reply.code(503).send({ erro: 'Integração Pluggy não configurada' });
    const casas = await pool.query<{ casa_id: string }>('select distinct casa_id from pluggy_itens');
    // resposta só com contagens: ela aparece no log do GitHub Actions
    const total = { casas: casas.rowCount, novas: 0, importadas: 0, conciliadas: 0, pagamentos_fatura: 0, ignoradas: 0, erros: 0 };
    for (const { casa_id } of casas.rows) {
      const r = await sincronizarCasa(casa_id);
      for (const k of ['novas', 'importadas', 'conciliadas', 'pagamentos_fatura', 'ignoradas'] as const) total[k] += r[k];
      total.erros += r.erros.length;
      if (r.erros.length) req.log.warn({ erros: r.erros }, 'carga Pluggy com erros');
    }
    return total;
  });
}
