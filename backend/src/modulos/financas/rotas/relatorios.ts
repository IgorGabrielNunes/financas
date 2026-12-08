import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, tx } from '../../../core/db.js';
import { cid } from '../../../core/auth.js';
import { notFound } from '../../../core/errors.js';
import { id, parse } from './schemas.js';
import { relatorio } from '../servicos/relatorios.js';

export async function relatoriosRoutes(app: FastifyInstance) {
  // Como as finanças estão indo: nota, evolução, 50/30/20, principais gastos e o que cortar.
  app.get('/relatorios', async (req) => {
    const q = parse(z.object({ meses: z.coerce.number().int().refine((n) => [3, 6, 12].includes(n)).default(6) }), req.query);
    return tx((c) => relatorio(c, cid(req), q.meses));
  });

  // Natureza da categoria (essencial / estilo de vida) para a regra 50/30/20. null = automática pelo nome.
  app.patch('/categorias/:id', async (req) => {
    const b = parse(z.object({ natureza: z.enum(['essencial', 'estilo_vida']).nullable() }), req.body);
    const r = await pool.query(
      `update categorias set natureza = $3 where id = $1 and casa_id = $2 and tipo = 'despesa' returning *`,
      [parse(id, (req.params as any).id), cid(req), b.natureza],
    );
    if (!r.rowCount) throw notFound('Categoria');
    return r.rows[0];
  });
}
