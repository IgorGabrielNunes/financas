import type { FastifyInstance } from 'fastify';
import { cadastrosRoutes } from './rotas/cadastros.js';
import { movimentoRoutes } from './rotas/movimento.js';
import { pessoasRoutes } from './rotas/pessoas.js';
import { trabalhoRoutes } from './rotas/trabalho.js';
import { importacaoRoutes } from './rotas/importacao.js';
import { investimentosRoutes } from './rotas/investimentos.js';
import { metasRoutes } from './rotas/metas.js';
import { extratoRoutes } from './rotas/extrato.js';
import { pluggyRoutes } from './pluggy/rotas.js';
import { relatoriosRoutes } from './rotas/relatorios.js';
import { identificadoresRoutes } from './rotas/identificadores.js';

/** Finanças: dados da CASA (todos os membros veem e editam). */
export async function financas(app: FastifyInstance) {
  await app.register(cadastrosRoutes);
  await app.register(movimentoRoutes);
  await app.register(pessoasRoutes);
  await app.register(trabalhoRoutes);
  await app.register(importacaoRoutes);
  await app.register(investimentosRoutes);
  await app.register(metasRoutes);
  await app.register(extratoRoutes);
  await app.register(pluggyRoutes);
  await app.register(relatoriosRoutes);
  await app.register(identificadoresRoutes);
}
