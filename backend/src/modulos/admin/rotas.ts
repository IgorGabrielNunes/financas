// Console SQL do administrador (produção). Liberado só para quem é admin da casa E está em ADMIN_SQL_EMAILS.
// Para os demais, as rotas respondem 404 (nem anunciam que existem).
//
// Modos:
//   leitura   BEGIN READ ONLY … ROLLBACK — nada é gravado, mesmo que o comando tente;
//   simular   BEGIN READ WRITE … ROLLBACK — roda de verdade e desfaz: mostra quantas linhas mudariam;
//   executar  BEGIN READ WRITE … COMMIT — exige confirmacao = "EXECUTAR".
// Tudo com limite de tempo e registrado em admin_sql_log.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { pool } from '../../core/db.js';
import { uid } from '../../core/auth.js';
import { emailsConsoleSql } from '../../core/env.js';
import { parse } from '../../core/validacao.js';
import { formatarResultado, prepararSql } from './sql.js';

const TEMPO_LIMITE_MS = 15_000;
const MAX_LINHAS = 500;

/** E-mail do usuário se ele puder usar o console; null se não. Confere no banco (papel e e-mail atuais). */
export async function podeUsarConsole(usuarioId: string): Promise<string | null> {
  const liberados = emailsConsoleSql();
  if (!liberados.size) return null;
  const r = await pool.query<{ email: string; papel: string; ativo: boolean }>('select email, papel, ativo from usuarios where id = $1', [usuarioId]);
  const u = r.rows[0];
  if (!u || !u.ativo || u.papel !== 'admin' || !liberados.has(u.email.toLowerCase())) return null;
  return u.email;
}

async function exigirConsole(req: FastifyRequest, reply: FastifyReply) {
  const email = await podeUsarConsole(uid(req));
  if (!email) return reply.code(404).send({ erro: 'Não encontrado' });
  (req as any).emailConsole = email;
}

export async function admin(app: FastifyInstance) {
  app.get('/admin/sql/historico', { onRequest: exigirConsole }, async () =>
    (await pool.query(
      `select id, email, modo, sql, ok, linhas, erro, duracao_ms, created_at from admin_sql_log order by created_at desc limit 50`)).rows);

  app.post('/admin/sql', { onRequest: exigirConsole, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({
      sql: z.string().min(1).max(100_000),
      modo: z.enum(['leitura', 'simular', 'executar']).default('leitura'),
      confirmacao: z.string().optional(),
    }), req.body);
    if (b.modo === 'executar' && b.confirmacao !== 'EXECUTAR') {
      return reply.code(400).send({ erro: 'Para gravar no banco, digite EXECUTAR na confirmação.' });
    }
    const email: string = (req as any).emailConsole;
    const modoLog = b.modo === 'leitura' ? 'leitura' : b.modo === 'simular' ? 'simulacao' : 'escrita';
    const prep = prepararSql(b.sql, b.modo === 'leitura' ? 'leitura' : 'escrita');
    const registrar = (ok: boolean, linhas: number | null, erro: string | null, ms: number | null) =>
      pool.query(
        'insert into admin_sql_log (usuario_id, email, modo, sql, ok, linhas, erro, duracao_ms) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [uid(req), email, modoLog, b.sql, ok, linhas, erro, ms]);
    if (prep.erro) {
      await registrar(false, null, prep.erro, null);
      return reply.code(400).send({ erro: prep.erro, removidos: prep.removidos });
    }

    const c = await pool.connect();
    const inicio = Date.now();
    try {
      await c.query(b.modo === 'leitura' ? 'begin read only' : 'begin read write');
      await c.query('select 1'); // depois do primeiro comando, o modo da transação não pode mais ser trocado
      await c.query(`set local statement_timeout = ${TEMPO_LIMITE_MS}`);
      await c.query('set local lock_timeout = 5000');
      const r = await c.query(prep.sql);
      const lista = Array.isArray(r) ? r : [r];
      if (b.modo === 'executar') await c.query('commit');
      else await c.query('rollback');
      const ms = Date.now() - inicio;
      const afetadas = lista.reduce((s, x) => s + (x.command === 'SELECT' ? 0 : x.rowCount ?? 0), 0);
      await registrar(true, afetadas, null, ms);
      return {
        modo: b.modo,
        gravado: b.modo === 'executar',
        duracao_ms: ms,
        removidos: prep.removidos,
        resultados: lista.map((x) => formatarResultado(x as any, MAX_LINHAS)),
      };
    } catch (e) {
      await c.query('rollback').catch(() => {});
      const err = e as { message: string; position?: string; code?: string };
      const ms = Date.now() - inicio;
      await registrar(false, null, err.message, ms);
      return reply.code(400).send({ erro: err.message, codigo: err.code ?? null, posicao: err.position ? Number(err.position) : null, removidos: prep.removidos, duracao_ms: ms });
    } finally {
      // conexão descartada: um SET de sessão feito no console não pode vazar para o resto do app
      c.release(true);
    }
  });
}
