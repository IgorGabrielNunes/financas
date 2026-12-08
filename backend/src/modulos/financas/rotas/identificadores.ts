import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, tx } from '../../../core/db.js';
import { cid } from '../../../core/auth.js';
import { badRequest, conflict, notFound } from '../../../core/errors.js';
import { id, parse } from './schemas.js';
import { normalizarTermo } from '../dominio/identificadores.js';
import {
  aplicarIdentificadores, categoriasDoBanco, criarPacotePadrao, sugerir,
} from '../servicos/identificadores.js';

const campo = z.enum(['descricao', 'categoria_banco']);
const corpo = z.object({ termo: z.string().trim().min(2).max(80), categoria_id: id, campo: campo.default('descricao') });

async function categoriaDaCasa(categoriaId: string, casaId: string) {
  const r = await pool.query<{ tipo: 'receita' | 'despesa' }>('select tipo from categorias where id = $1 and casa_id = $2', [categoriaId, casaId]);
  if (!r.rowCount) throw notFound('Categoria');
  return r.rows[0].tipo;
}

const duplicado = (e: unknown) => (e as { code?: string }).code === '23505';

/** Identificadores: termo na descrição ou categoria do banco -> categoria da casa. */
export async function identificadoresRoutes(app: FastifyInstance) {
  app.get('/identificadores', async (req) =>
    (await pool.query(
      `select i.id, i.termo, i.campo, i.tipo, i.categoria_id, c.nome as categoria_nome, c.cor as categoria_cor, i.created_at
         from categoria_identificadores i join categorias c on c.id = i.categoria_id
        where i.casa_id = $1 order by c.nome, i.termo`, [cid(req)])).rows);

  app.post('/identificadores', async (req, reply) => {
    const b = parse(corpo, req.body);
    const casaId = cid(req);
    const tipo = await categoriaDaCasa(b.categoria_id, casaId);
    const norm = normalizarTermo(b.termo);
    if (norm.length < 2) throw badRequest('Termo muito curto');
    try {
      const r = await pool.query(
        `insert into categoria_identificadores (casa_id, termo, termo_norm, categoria_id, tipo, campo)
         values ($1,$2,$3,$4,$5,$6) returning *`, [casaId, b.termo, norm, b.categoria_id, tipo, b.campo]);
      return reply.code(201).send(r.rows[0]);
    } catch (e) {
      if (duplicado(e)) throw conflict(`"${b.termo}" já está cadastrado`);
      throw e;
    }
  });

  app.patch('/identificadores/:id', async (req) => {
    const b = parse(corpo.partial().omit({ campo: true }), req.body);
    const casaId = cid(req);
    const atual = (await pool.query('select * from categoria_identificadores where id = $1 and casa_id = $2', [parse(id, (req.params as any).id), casaId])).rows[0];
    if (!atual) throw notFound('Identificador');
    const tipo = b.categoria_id ? await categoriaDaCasa(b.categoria_id, casaId) : atual.tipo;
    const termo = b.termo ?? atual.termo;
    try {
      return (await pool.query(
        `update categoria_identificadores set termo = $3, termo_norm = $4, categoria_id = $5, tipo = $6
          where id = $1 and casa_id = $2 returning *`,
        [atual.id, casaId, termo, normalizarTermo(termo), b.categoria_id ?? atual.categoria_id, tipo])).rows[0];
    } catch (e) {
      if (duplicado(e)) throw conflict(`"${termo}" já está cadastrado`);
      throw e;
    }
  });

  app.delete('/identificadores/:id', async (req, reply) => {
    const r = await pool.query('delete from categoria_identificadores where id = $1 and casa_id = $2', [parse(id, (req.params as any).id), cid(req)]);
    if (!r.rowCount) throw notFound('Identificador');
    return reply.code(204).send();
  });

  // pacote de termos comuns (supermercados, farmácias, lojas, salário…) para as categorias que a casa tiver
  app.post('/identificadores/padrao', async (req) => tx((c) => criarPacotePadrao(c, cid(req))));

  // sugestão enquanto digita um lançamento
  app.get('/identificadores/sugerir', async (req) => {
    const q = parse(z.object({ descricao: z.string().trim().min(2).max(120), tipo: z.enum(['receita', 'despesa']) }), req.query);
    return tx((c) => sugerir(c, cid(req), q.descricao, q.tipo));
  });

  // categorias que o banco (Pluggy) já mandou, para ligar cada uma a uma categoria da casa
  app.get('/identificadores/categorias-banco', async (req) => tx((c) => categoriasDoBanco(c, cid(req))));

  app.put('/identificadores/categorias-banco', async (req) => {
    const b = parse(z.object({
      itens: z.array(z.object({ categoria_banco: z.string().trim().min(1).max(80), categoria_id: id.nullable() })).min(1).max(200),
    }), req.body);
    const casaId = cid(req);
    return tx(async (c) => {
      let salvos = 0, removidos = 0;
      for (const it of b.itens) {
        const norm = normalizarTermo(it.categoria_banco);
        if (!it.categoria_id) {
          removidos += (await c.query(`delete from categoria_identificadores where casa_id = $1 and campo = 'categoria_banco' and termo_norm = $2`, [casaId, norm])).rowCount ?? 0;
          continue;
        }
        const cat = await c.query<{ tipo: string }>('select tipo from categorias where id = $1 and casa_id = $2', [it.categoria_id, casaId]);
        if (!cat.rowCount) throw notFound('Categoria');
        // uma categoria do banco aponta para uma só categoria da casa
        await c.query(`delete from categoria_identificadores where casa_id = $1 and campo = 'categoria_banco' and termo_norm = $2`, [casaId, norm]);
        await c.query(
          `insert into categoria_identificadores (casa_id, termo, termo_norm, categoria_id, tipo, campo)
           values ($1,$2,$3,$4,$5,'categoria_banco')`, [casaId, it.categoria_banco, norm, it.categoria_id, cat.rows[0].tipo]);
        salvos++;
      }
      return { salvos, removidos };
    });
  });

  // reaplica nos lançamentos que já existem (simular = só conta)
  app.post('/identificadores/aplicar', async (req) => {
    const b = parse(z.object({ escopo: z.enum(['sem_categoria', 'todos']).default('sem_categoria'), simular: z.boolean().default(false) }), req.body ?? {});
    return tx((c) => aplicarIdentificadores(c, cid(req), b.escopo, b.simular));
  });
}
