// E2E do console SQL (Postgres real): quem acessa, modos leitura/simular/executar, proteções e histórico.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { pool } from './core/db.js';
import { migrate } from './core/migrate.js';
import { hashSenha } from './core/auth.js';

let app: Awaited<ReturnType<typeof buildApp>>;
let casaId: string;
const sufixo = Date.now();
type Cliente = (method: string, url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
let dono: Cliente, outroAdmin: Cliente, membroListado: Cliente;
const emailDono = `dono-sql-${sufixo}@teste.local`;
const emailMembro = `membro-sql-${sufixo}@teste.local`;
const tabela = `teste_console_${sufixo}`;

async function cliente(email: string): Promise<Cliente> {
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, senha: 'senha-de-teste-123' } });
  const h = { authorization: `Bearer ${JSON.parse(login.body).token}` };
  return async (method, url, payload) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: h });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  // membro listado também: o papel de admin é exigido além do e-mail
  process.env.ADMIN_SQL_EMAILS = ` ${emailDono.toUpperCase()} , ${emailMembro}`;
  await migrate();
  const senha = await hashSenha('senha-de-teste-123');
  casaId = (await pool.query('insert into casas (nome) values ($1) returning id', ['Casa console'])).rows[0].id;
  const u = 'insert into usuarios (casa_id, email, nome, senha_hash, papel) values ($1,$2,$3,$4,$5)';
  await pool.query(u, [casaId, emailDono, 'Dono', senha, 'admin']);
  await pool.query(u, [casaId, `admin-sql-${sufixo}@teste.local`, 'Outro admin', senha, 'admin']);
  await pool.query(u, [casaId, emailMembro, 'Membro', senha, 'membro']);
  await pool.query(`create table ${tabela} (id int primary key, nome text)`);
  await pool.query(`insert into ${tabela} values (1, 'a'), (2, 'b'), (3, 'c')`);
  app = await buildApp();
  dono = await cliente(emailDono);
  outroAdmin = await cliente(`admin-sql-${sufixo}@teste.local`);
  membroListado = await cliente(emailMembro);
});

afterAll(async () => {
  delete process.env.ADMIN_SQL_EMAILS;
  await pool.query(`drop table if exists ${tabela}`);
  await pool.query('delete from casas where id = $1', [casaId]);
  await app.close();
});

const contar = async () => Number((await pool.query(`select count(*) from ${tabela}`)).rows[0].count);

describe('console SQL', () => {
  it('só admin com e-mail liberado; os outros recebem 404', async () => {
    expect((await dono('GET', '/conta/eu')).body.console_sql).toBe(true);
    expect((await outroAdmin('GET', '/conta/eu')).body.console_sql).toBe(false);
    expect((await membroListado('GET', '/conta/eu')).body.console_sql).toBe(false);
    for (const c of [outroAdmin, membroListado]) {
      expect((await c('POST', '/admin/sql', { sql: 'select 1' })).status).toBe(404);
      expect((await c('GET', '/admin/sql/historico')).status).toBe(404);
    }
  });

  it('leitura: devolve linhas e não grava nada, nem se o comando tentar', async () => {
    const r = await dono('POST', '/admin/sql', { sql: `select id, nome from ${tabela} order by id` });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ modo: 'leitura', gravado: false });
    expect(r.body.resultados[0]).toMatchObject({ comando: 'SELECT', colunas: ['id', 'nome'], total_linhas: 3 });
    const tenta = await dono('POST', '/admin/sql', { sql: `delete from ${tabela}` });
    expect(tenta.status).toBe(400);
    expect(tenta.body.erro).toMatch(/read-only|somente leitura/i);
    expect((await dono('POST', '/admin/sql', { sql: `set transaction read write; delete from ${tabela}` })).status).toBe(400);
    expect(await contar()).toBe(3);
  });

  it('simular roda e desfaz; executar exige confirmação e grava', async () => {
    const sim = await dono('POST', '/admin/sql', { sql: `begin;\ndelete from ${tabela} where id > 1;\ncommit;`, modo: 'simular' });
    expect(sim.status).toBe(200);
    expect(sim.body).toMatchObject({ gravado: false, removidos: ['begin;', 'commit;'] });
    expect(sim.body.resultados[0]).toMatchObject({ comando: 'DELETE', linhas_afetadas: 2 });
    expect(await contar()).toBe(3);

    expect((await dono('POST', '/admin/sql', { sql: `delete from ${tabela} where id > 1`, modo: 'executar' })).status).toBe(400);
    expect(await contar()).toBe(3);
    const ex = await dono('POST', '/admin/sql', { sql: `delete from ${tabela} where id > 1`, modo: 'executar', confirmacao: 'EXECUTAR' });
    expect(ex.body).toMatchObject({ gravado: true });
    expect(await contar()).toBe(1);
  });

  it('erro de SQL desfaz tudo (nada pela metade)', async () => {
    const r = await dono('POST', '/admin/sql', {
      sql: `insert into ${tabela} values (10, 'x'); insert into ${tabela} values (10, 'duplicado');`, modo: 'executar', confirmacao: 'EXECUTAR',
    });
    expect(r.status).toBe(400);
    expect(r.body.codigo).toBe('23505');
    expect(await contar()).toBe(1);
  });

  it('commit no meio é recusado; SET de sessão não vaza para o app', async () => {
    expect((await dono('POST', '/admin/sql', { sql: `select 1; commit; delete from ${tabela}`, modo: 'simular' })).body.erro).toMatch(/transação/);
    expect(await contar()).toBe(1);
    await dono('POST', '/admin/sql', { sql: 'set search_path = nada_existe', modo: 'executar', confirmacao: 'EXECUTAR' });
    // várias chamadas para passar por conexões diferentes do pool: todas continuam vendo as tabelas
    for (let i = 0; i < 5; i++) expect((await dono('GET', '/categorias')).status).toBe(200);
  });

  it('histórico registra tudo, inclusive o recusado', async () => {
    const h = (await dono('GET', '/admin/sql/historico')).body as any[];
    const meus = h.filter((x) => x.sql.includes(tabela) || x.sql.includes('nada_existe'));
    expect(meus.length).toBeGreaterThanOrEqual(8);
    expect(meus.some((x) => x.modo === 'escrita' && x.ok && x.linhas === 2)).toBe(true);
    expect(meus.some((x) => !x.ok && /transação/.test(x.erro))).toBe(true);
    expect(meus.every((x) => x.email === emailDono)).toBe(true);
  });
});
