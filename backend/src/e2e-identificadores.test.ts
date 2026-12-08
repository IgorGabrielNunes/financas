// E2E dos identificadores de categoria (Postgres real, Pluggy simulada): cadastro, pacote padrão, sugestão,
// categoria do banco (Groceries/Pharmacy), carga da Pluggy já categorizando, reaplicar e isolamento.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { pool } from './core/db.js';
import { migrate } from './core/migrate.js';
import { hashSenha } from './core/auth.js';
import { hojeSP, somarDias } from './core/datas.js';
import { usarPluggyFake, type PluggyAccount, type PluggyTransaction } from './modulos/financas/pluggy/client.js';

let app: Awaited<ReturnType<typeof buildApp>>;
let casaId: string, outraCasa: string;
const sufixo = Date.now();
type Cliente = (method: string, url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
let eu: Cliente, intruso: Cliente;
const cat: Record<string, string> = {};

async function cliente(email: string): Promise<Cliente> {
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, senha: 'senha-de-teste-123' } });
  const h = { authorization: `Bearer ${JSON.parse(login.body).token}` };
  return async (method, url, payload) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: h });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
}

const hoje = hojeSP();
const d = somarDias(hoje, -3);
const ITEM = `item-id-${sufixo}`;
const CC = `cc-id-${sufixo}`;
const contasBanco: PluggyAccount[] = [
  { id: CC, itemId: ITEM, type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta', number: '1', balance: 1000 },
];
const tx = (id: string, description: string, amount: number, category: string | null): PluggyTransaction => ({
  id: `${id}-${sufixo}`, accountId: CC, date: `${d}T00:00:00.000Z`, description, amount, type: amount < 0 ? 'DEBIT' : 'CREDIT', status: 'POSTED', category,
});
const transacoes: PluggyTransaction[] = [
  tx('a', 'PAG*JOSEDASILVA', -80, 'Groceries'),        // só a categoria do banco diz que é mercado
  tx('b', 'DROGA RAIA 123', -45, 'Groceries'),         // descrição vence a categoria do banco
  tx('c', 'TED EMPRESA X LTDA', 5000, 'Transfer - TED'), // identificador cadastrado: salário
  tx('d', 'PIX ENVIADO FULANO', -30, 'Transfer - PIX'),  // sem regra: fica sem categoria
];

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  await migrate();
  const senha = await hashSenha('senha-de-teste-123');
  casaId = (await pool.query('insert into casas (nome) values ($1) returning id', ['Casa identificadores'])).rows[0].id;
  outraCasa = (await pool.query('insert into casas (nome) values ($1) returning id', ['Outra casa identificadores'])).rows[0].id;
  const u = 'insert into usuarios (casa_id, email, nome, senha_hash, papel) values ($1,$2,$3,$4,$5)';
  await pool.query(u, [casaId, `eu-idt-${sufixo}@teste.local`, 'Eu', senha, 'admin']);
  await pool.query(u, [outraCasa, `intruso-idt-${sufixo}@teste.local`, 'Intruso', senha, 'admin']);
  for (const [n, t] of [['Mercado', 'despesa'], ['Saúde', 'despesa'], ['Compras', 'despesa'], ['Salário', 'receita']]) {
    cat[n] = (await pool.query('insert into categorias (casa_id, nome, tipo) values ($1,$2,$3) returning id', [casaId, n, t])).rows[0].id;
  }
  usarPluggyFake({
    getItem: async (id) => ({ id, status: 'UPDATED', connector: { id: 200, name: 'MeuPluggy' }, consentExpiresAt: null }),
    listAccounts: async () => contasBanco,
    listTransactions: async (accountId) => transacoes.filter((t) => t.accountId === accountId),
  });
  app = await buildApp();
  eu = await cliente(`eu-idt-${sufixo}@teste.local`);
  intruso = await cliente(`intruso-idt-${sufixo}@teste.local`);
});

afterAll(async () => {
  usarPluggyFake(null);
  await pool.query('delete from casas where id = any($1)', [[casaId, outraCasa]]);
  await app.close();
});

describe('identificadores de categoria', () => {
  it('pacote padrão usa as categorias que a casa tem e avisa as que faltam', async () => {
    const r = await eu('POST', '/identificadores/padrao');
    expect(r.status).toBe(200);
    expect(r.body.criados).toBeGreaterThan(50);
    expect(r.body.sem_categoria).toContain('transporte');
    const lista = (await eu('GET', '/identificadores')).body;
    expect(lista.find((i: any) => i.termo === 'drogasil')).toMatchObject({ categoria_nome: 'Saúde', campo: 'descricao', tipo: 'despesa' });
    expect(lista.find((i: any) => i.termo === 'salario')).toMatchObject({ categoria_nome: 'Salário', tipo: 'receita' });
    // rodar de novo não duplica
    expect((await eu('POST', '/identificadores/padrao')).body.criados).toBe(0);
  });

  it('cadastro manual, duplicado e isolamento', async () => {
    const r = await eu('POST', '/identificadores', { termo: 'Empresa X', categoria_id: cat['Salário'] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ termo_norm: 'empresa x', tipo: 'receita', campo: 'descricao' });
    expect((await eu('POST', '/identificadores', { termo: 'EMPRESA  x', categoria_id: cat['Salário'] })).status).toBe(409);
    expect((await intruso('POST', '/identificadores', { termo: 'abc', categoria_id: cat['Mercado'] })).status).toBe(404);
    expect((await intruso('GET', '/identificadores')).body).toHaveLength(0);
    expect((await intruso('DELETE', `/identificadores/${r.body.id}`)).status).toBe(404);
  });

  it('sugere enquanto digita: identificador > histórico > automático', async () => {
    expect((await eu('GET', '/identificadores/sugerir?descricao=DROGASIL%20LOJA%2012&tipo=despesa')).body)
      .toMatchObject({ categoria_id: cat['Saúde'], origem: 'identificador', termo: 'drogasil' });
    expect((await eu('GET', '/identificadores/sugerir?descricao=Coisa%20sem%20regra&tipo=despesa')).body.categoria_id).toBeNull();
  });

  it('carga da Pluggy categoriza pela descrição e pela categoria do banco', async () => {
    expect((await eu('POST', '/pluggy/itens', { item_id: ITEM })).status).toBe(201);
    const pc = (await eu('GET', '/pluggy')).body.itens[0].contas[0].id;
    const conta = (await eu('POST', '/contas', { nome: 'Corrente', tipo: 'corrente', saldo_inicial_centavos: 0 })).body.id;
    expect((await eu('PUT', `/pluggy/contas/${pc}`, { conta_id: conta, importar_desde: somarDias(hoje, -30) })).status).toBe(200);
    expect((await eu('PUT', '/identificadores/categorias-banco', { itens: [{ categoria_banco: 'Groceries', categoria_id: cat['Mercado'] }] })).body.salvos).toBe(1);

    expect((await eu('POST', '/pluggy/sincronizar')).body.importadas).toBe(4);
    const l = (await pool.query<{ descricao: string; categoria_id: string | null }>(
      `select descricao, categoria_id from lancamentos where casa_id = $1`, [casaId])).rows;
    const catDe = (desc: string) => l.find((x) => x.descricao.startsWith(desc))?.categoria_id ?? null;
    expect(catDe('PAG*JOSE')).toBe(cat['Mercado']);
    expect(catDe('DROGA RAIA')).toBe(cat['Saúde']);
    expect(catDe('TED EMPRESA X')).toBe(cat['Salário']);
    expect(catDe('PIX ENVIADO')).toBeNull();

    // categorias que o banco mandou: quantidade, rótulo, mapeamento atual e sugestão
    const cb = (await eu('GET', '/identificadores/categorias-banco')).body;
    expect(cb.find((x: any) => x.categoria_banco === 'Groceries')).toMatchObject({ rotulo: 'Supermercado', qtd: 2, tipo: 'despesa', categoria_id: cat['Mercado'] });
    expect(cb.find((x: any) => x.categoria_banco === 'Transfer - PIX')).toMatchObject({ categoria_id: null, sugestao_categoria_id: null });
  });

  it('reaplicar: simula, aplica sem categoria e depois sobrescreve tudo', async () => {
    const manual = (await eu('POST', '/lancamentos', { tipo: 'despesa', descricao: 'Panvel Centro', valor_centavos: 1000, data: d, meio: 'pix' })).body.id;
    const errado = (await eu('POST', '/lancamentos', { tipo: 'despesa', descricao: 'Drogasil 22', valor_centavos: 1000, data: d, meio: 'pix', categoria_id: cat['Compras'] })).body.id;
    const sim = await eu('POST', '/identificadores/aplicar', { escopo: 'sem_categoria', simular: true });
    expect(sim.body.atualizados).toBe(1);
    expect((await pool.query('select categoria_id from lancamentos where id = $1', [manual])).rows[0].categoria_id).toBeNull();
    expect((await eu('POST', '/identificadores/aplicar', { escopo: 'sem_categoria' })).body.atualizados).toBe(1);
    expect((await pool.query('select categoria_id from lancamentos where id = $1', [manual])).rows[0].categoria_id).toBe(cat['Saúde']);
    expect((await pool.query('select categoria_id from lancamentos where id = $1', [errado])).rows[0].categoria_id).toBe(cat['Compras']);
    expect((await eu('POST', '/identificadores/aplicar', { escopo: 'todos' })).body.atualizados).toBe(1);
    expect((await pool.query('select categoria_id from lancamentos where id = $1', [errado])).rows[0].categoria_id).toBe(cat['Saúde']);

    // remover o mapeamento de categoria do banco
    expect((await eu('PUT', '/identificadores/categorias-banco', { itens: [{ categoria_banco: 'Groceries', categoria_id: null }] })).body.removidos).toBe(1);
  });

  it('carga completa (botão) reprocessa: pendente confirmada, conferida apagada, identificador novo e valor corrigido', async () => {
    const conta = (await pool.query<{ conta_id: string }>('select conta_id from pluggy_contas where casa_id = $1', [casaId])).rows[0].conta_id;
    const lanc = (desc: string) => pool.query<{ id: string; categoria_id: string | null; valor_centavos: string; origem: string }>(
      'select id, categoria_id, valor_centavos, origem from lancamentos where casa_id = $1 and descricao like $2', [casaId, desc + '%']).then((r) => r.rows);

    // 1) chegou pendente: ignorada
    transacoes.push({ ...tx('p', 'ACADEMIA FIT', -99, null), status: 'PENDING' });
    // 2) lançamento meu conferido pelo banco e depois apagado
    const meu = (await eu('POST', '/lancamentos', { tipo: 'despesa', descricao: 'Feira de sábado', valor_centavos: 4321, data: d, meio: 'pix', conta_id: conta })).body.id;
    transacoes.push(tx('f', 'PIX FEIRANTE JOAO', -43.21, 'Transfer - PIX'));
    const r1 = (await eu('POST', '/pluggy/sincronizar', { completa: false })).body;
    expect(r1).toMatchObject({ completa: false, novas: 2, conciliadas: 1, ignoradas: 1 });
    expect((await eu('DELETE', `/lancamentos/${meu}`)).status).toBe(204);

    // o banco confirma a pendente, corrige um valor, e a casa cadastra um identificador novo
    transacoes.find((t) => t.id === `p-${sufixo}`)!.status = 'POSTED';
    transacoes.find((t) => t.id === `d-${sufixo}`)!.amount = -31;
    const pix = (await eu('POST', '/identificadores', { termo: 'pix enviado fulano', categoria_id: cat['Compras'] })).body.id;

    // incremental (automática) não mexe no que já viu
    const inc = (await eu('POST', '/pluggy/sincronizar', { completa: false })).body;
    expect(inc).toMatchObject({ novas: 0, reprocessadas: 0, atualizadas: 0 });
    expect(await lanc('ACADEMIA')).toHaveLength(0);

    // botão: completa (padrão)
    const r2 = (await eu('POST', '/pluggy/sincronizar')).body;
    expect(r2).toMatchObject({ completa: true, novas: 0, reprocessadas: 2 });
    expect(r2.atualizadas).toBeGreaterThanOrEqual(1);
    expect(await lanc('ACADEMIA FIT')).toHaveLength(1);                           // pendente confirmada virou lançamento
    expect((await lanc('PIX FEIRANTE'))[0]).toMatchObject({ origem: 'pluggy' });  // conferida apagada voltou na versão do banco
    const p = (await lanc('PIX ENVIADO FULANO'))[0];
    expect(p.categoria_id).toBe(cat['Compras']);                                  // identificador novo aplicado
    expect(Number(p.valor_centavos)).toBe(3100);                                  // valor corrigido pelo banco

    // categoria ajustada à mão sem identificador que case é preservada
    const jose = (await lanc('PAG*JOSE'))[0];
    await pool.query('update lancamentos set categoria_id = $2 where id = $1', [jose.id, cat['Compras']]);
    await pool.query("delete from categoria_identificadores where casa_id = $1 and campo = 'categoria_banco'", [casaId]);

    // de novo: nada muda (idempotente)
    const r3 = (await eu('POST', '/pluggy/sincronizar')).body;
    expect(r3).toMatchObject({ novas: 0, reprocessadas: 0, atualizadas: 0, erros: [] });
    expect((await lanc('PAG*JOSE'))[0].categoria_id).toBe(cat['Compras']);
    expect((await eu('DELETE', `/identificadores/${pix}`)).status).toBe(204);
  });
});
