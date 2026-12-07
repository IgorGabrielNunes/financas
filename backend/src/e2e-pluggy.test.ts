// E2E da integração Meu Pluggy (Postgres real, API da Pluggy simulada): vínculo de contas, conferência com o
// que já existe no Vida, compras parceladas, pagamento de fatura, investimentos, saldo do banco, extrato,
// permissões e isolamento entre casas.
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
let igor: Cliente, membro: Cliente, intruso: Cliente;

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
const iso = (x: string) => `${x}T00:00:00.000Z`;
const ITEM = `item-${sufixo}`;
const contasBanco: PluggyAccount[] = [
  { id: `cc-${sufixo}`, itemId: ITEM, type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta Corrente', number: '1234-5', balance: 1500.55 },
  {
    id: `card-${sufixo}`, itemId: ITEM, type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'Cartão Black', number: '4321', balance: 300,
    creditData: { creditLimit: 5000, availableCreditLimit: 4700, balanceCloseDate: null, balanceDueDate: null },
  },
];
const CC = contasBanco[0].id, CARD = contasBanco[1].id;
let transacoes: PluggyTransaction[] = [];

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  await migrate();
  const senha = await hashSenha('senha-de-teste-123');
  casaId = (await pool.query('insert into casas (nome) values ($1) returning id', ['Casa pluggy'])).rows[0].id;
  outraCasa = (await pool.query('insert into casas (nome) values ($1) returning id', ['Outra casa pluggy'])).rows[0].id;
  const u = 'insert into usuarios (casa_id, email, nome, senha_hash, papel) values ($1,$2,$3,$4,$5)';
  await pool.query(u, [casaId, `igor-plg-${sufixo}@teste.local`, 'Igor', senha, 'admin']);
  await pool.query(u, [casaId, `membro-plg-${sufixo}@teste.local`, 'Membro', senha, 'membro']);
  await pool.query(u, [outraCasa, `intruso-plg-${sufixo}@teste.local`, 'Intruso', senha, 'admin']);
  for (const [n, t] of [['Mercado', 'despesa'], ['Compras', 'despesa'], ['Salário', 'receita'], ['Reembolsos', 'receita']]) {
    await pool.query('insert into categorias (casa_id, nome, tipo) values ($1,$2,$3)', [casaId, n, t]);
  }
  usarPluggyFake({
    getItem: async (id) => ({ id, status: 'UPDATED', connector: { id: 200, name: 'MeuPluggy' }, consentExpiresAt: null }),
    listAccounts: async () => contasBanco,
    listTransactions: async (accountId, de, ate) =>
      transacoes.filter((t) => t.accountId === accountId && t.date.slice(0, 10) >= de && t.date.slice(0, 10) <= ate),
  });
  app = await buildApp();
  igor = await cliente(`igor-plg-${sufixo}@teste.local`);
  membro = await cliente(`membro-plg-${sufixo}@teste.local`);
  intruso = await cliente(`intruso-plg-${sufixo}@teste.local`);
});

afterAll(async () => {
  usarPluggyFake(null);
  await pool.query('delete from casas where id = any($1)', [[casaId, outraCasa]]);
  await app.close();
  await pool.end();
});

describe('Meu Pluggy', () => {
  let contaId: string, cartaoId: string, manualId: string, pcConta: string, pcCartao: string, invMovId: string;

  it('só o administrador conecta; cadastra o item e lista as contas do banco', async () => {
    expect((await membro('POST', '/pluggy/itens', { item_id: ITEM })).status).toBe(403);
    expect((await igor('POST', '/pluggy/itens', { item_id: ITEM })).status).toBe(201);
    const s = await igor('GET', '/pluggy');
    expect(s.body.configurado).toBe(true);
    expect(s.body.itens).toHaveLength(1);
    pcConta = s.body.itens[0].contas.find((c: any) => c.tipo === 'BANK').id;
    pcCartao = s.body.itens[0].contas.find((c: any) => c.tipo === 'CREDIT').id;
    // membro vê; outra casa não
    expect((await membro('GET', '/pluggy')).body.itens).toHaveLength(1);
    expect((await intruso('GET', '/pluggy')).body.itens).toHaveLength(0);
    expect((await intruso('PUT', `/pluggy/contas/${pcConta}`, { criar: true })).status).toBe(404);
  });

  it('vincula conta existente e cria o cartão a partir do banco', async () => {
    contaId = (await igor('POST', '/contas', { nome: 'Corrente', tipo: 'corrente', saldo_inicial_centavos: 0 })).body.id;
    expect((await igor('PUT', `/pluggy/contas/${pcConta}`, { conta_id: contaId, importar_desde: somarDias(hoje, -30) })).status).toBe(200);
    expect((await igor('PUT', `/pluggy/contas/${pcCartao}`, { criar: true })).status).toBe(400); // banco não informou os dias
    const r = await igor('PUT', `/pluggy/contas/${pcCartao}`, { criar: true, dia_fechamento: 3, dia_vencimento: 10, importar_desde: somarDias(hoje, -30) });
    expect(r.status).toBe(200);
    cartaoId = r.body.cartao_id;
    await pool.query('update cartoes set conta_pagamento_id = $1 where id = $2', [contaId, cartaoId]);
  });

  it('carga confere o que já existe, importa o resto e não duplica parcelas', async () => {
    manualId = (await igor('POST', '/lancamentos', {
      tipo: 'despesa', descricao: 'Mercado (manual)', valor_centavos: 12345, data: somarDias(d, -1), meio: 'debito', conta_id: contaId,
    })).body.id;
    // aporte registrado no Vida (sai da corrente): a transação do banco deve conferir com ele, não virar despesa
    const invId = (await pool.query(
      `insert into investimentos (casa_id, nome, tipo, indexador, taxa, conta_id) values ($1,'CDB','cdb','cdi',100,$2) returning id`,
      [casaId, contaId])).rows[0].id;
    invMovId = (await pool.query(
      `insert into investimentos_movimentos (casa_id, investimento_id, tipo, data, valor_centavos, conta_id) values ($1,$2,'aporte',$3,20000,$4) returning id`,
      [casaId, invId, d, contaId])).rows[0].id;
    transacoes = [
      { id: `t1-${sufixo}`, accountId: CC, date: iso(d), description: 'SUPERMERCADO X', amount: -123.45, type: 'DEBIT', status: 'POSTED' },
      { id: `t2-${sufixo}`, accountId: CC, date: iso(d), description: 'PIX RECEBIDO FULANO', amount: 50, type: 'CREDIT', status: 'POSTED', operationType: 'PIX' },
      { id: `t3-${sufixo}`, accountId: CC, date: iso(hoje), description: 'AGENDADO', amount: -10, type: 'DEBIT', status: 'PENDING' },
      { id: `t4-${sufixo}`, accountId: CC, date: iso(d), description: 'APLICACAO CDB', amount: -200, type: 'DEBIT', status: 'POSTED' },
      {
        id: `t5-${sufixo}`, accountId: CARD, date: iso(d), description: 'LOJA TV PARC 01/03', amount: 100, type: 'DEBIT', status: 'POSTED',
        creditCardMetadata: { installmentNumber: 1, totalInstallments: 3, totalAmount: 300, purchaseDate: iso(d) },
      },
      {
        id: `t6-${sufixo}`, accountId: CARD, date: iso(somarDias(d, 30)), description: 'LOJA TV PARC 02/03', amount: 100, type: 'DEBIT', status: 'PENDING',
        creditCardMetadata: { installmentNumber: 2, totalInstallments: 3, totalAmount: 300, purchaseDate: iso(d) },
      },
      { id: `t7-${sufixo}`, accountId: CARD, date: iso(d), description: 'PAGAMENTO RECEBIDO', amount: -200, type: 'CREDIT', status: 'POSTED' },
    ];
    const r = await membro('POST', '/pluggy/sincronizar'); // qualquer um da casa pode atualizar
    expect(r.status).toBe(200);
    expect(r.body.erros).toEqual([]);
    expect(r.body).toMatchObject({ novas: 7, conciliadas: 3, importadas: 2, ignoradas: 2 });

    expect((await igor('GET', `/lancamentos/${manualId}`)).body.data).toBe(d); // data do banco prevalece
    const compras = (await igor('GET', `/lancamentos?cartao_id=${cartaoId}`)).body;
    expect(compras).toHaveLength(1);
    expect(compras[0]).toMatchObject({ valor_centavos: 30000, parcelas_total: 3, origem: 'pluggy' });
    // o aporte não virou despesa
    expect((await igor('GET', `/lancamentos?conta_id=${contaId}`)).body.map((l: any) => l.descricao).sort())
      .toEqual(['Mercado (manual)', 'PIX RECEBIDO FULANO']);
    const diario = (await igor('GET', '/pluggy/transacoes')).body;
    expect(diario.find((t: any) => t.transaction_id === `t4-${sufixo}`).motivo).toMatch(/Aporte/);

    expect((await igor('POST', '/pluggy/sincronizar')).body.novas).toBe(0); // idempotente
  });

  it('compra importada de arquivo de fatura (data estimada) não duplica', async () => {
    // geladeira cadastrada como na importação de fatura: data sintética, descrição do arquivo
    await igor('POST', '/lancamentos', {
      tipo: 'despesa', descricao: 'Geladeira - Parcela 2/12', valor_centavos: 120000, data: somarDias(d, -20), meio: 'credito',
      cartao_id: cartaoId, parcelas_total: 12, parcelas_pagas_antes: 1,
    });
    transacoes.push({
      id: `t8-${sufixo}`, accountId: CARD, date: iso(d), description: 'GELADEIRA', amount: 100, type: 'DEBIT', status: 'POSTED',
      creditCardMetadata: { installmentNumber: 3, totalInstallments: 12, totalAmount: 1200 },
    });
    const r = await igor('POST', '/pluggy/sincronizar');
    expect(r.body).toMatchObject({ novas: 1, conciliadas: 1, importadas: 0 });
  });

  it('saldo da conta conectada é o do banco', async () => {
    const c = (await igor('GET', '/contas')).body.find((x: any) => x.id === contaId);
    expect(c).toMatchObject({ sincronizada: true, saldo_banco_centavos: 150055, saldo_centavos: 150055 });
  });

  it('extrato geral: origem de cada linha, aporte e saldo corrido', async () => {
    const e = await igor('GET', `/extrato?de=${somarDias(hoje, -60)}&conta_id=${contaId}`);
    expect(e.status).toBe(200);
    const porDesc = Object.fromEntries(e.body.itens.map((i: any) => [i.descricao, i.fonte]));
    expect(porDesc).toMatchObject({ 'Mercado (manual)': 'conciliado', 'PIX RECEBIDO FULANO': 'banco', 'Aporte em CDB': 'conciliado' });
    expect(e.body.itens[0].saldo_apos_centavos).toBe(150055);
    const geral = await igor('GET', `/extrato?de=${somarDias(hoje, -60)}`);
    expect(geral.body.itens.some((i: any) => i.meio === 'credito')).toBe(true);
    expect((await intruso('GET', `/extrato?de=${somarDias(hoje, -60)}`)).body.itens).toHaveLength(0);
  });

  it('pagamento de fatura na conta abate a fatura em vez de virar despesa', async () => {
    const fat = (await igor('GET', `/cartoes/${cartaoId}/faturas`)).body.find((f: any) => f.em_aberto_centavos > 0);
    // garante uma fatura vencendo perto de hoje, para o teste não depender do dia em que roda
    await pool.query('update faturas set data_vencimento = $2 where id = $1', [fat.id, somarDias(hoje, 2)]);
    transacoes.push({
      id: `t9-${sufixo}`, accountId: CC, date: iso(hoje), description: 'PAGAMENTO DE FATURA', amount: -fat.em_aberto_centavos / 100,
      type: 'DEBIT', status: 'POSTED',
    });
    const r = await igor('POST', '/pluggy/sincronizar');
    expect(r.body.pagamentos_fatura).toBe(1);
    expect((await igor('GET', `/faturas/${fat.id}`)).body.valor_pago_centavos).toBe(fat.em_aberto_centavos);
  });

  it('categoria: o que a casa já usou para a mesma descrição vale para a próxima carga', async () => {
    const imp = (await igor('GET', '/pluggy/transacoes?resultado=importada')).body.find((t: any) => t.transaction_id === `t2-${sufixo}`);
    const reemb = (await igor('GET', '/categorias')).body.find((c: any) => c.nome === 'Reembolsos').id;
    expect((await igor('PATCH', `/lancamentos/${imp.lancamento_id}`, { categoria_id: reemb })).status).toBe(200);
    transacoes.push({ id: `t10-${sufixo}`, accountId: CC, date: iso(hoje), description: 'PIX RECEBIDO FULANO', amount: 75, type: 'CREDIT', status: 'POSTED' });
    await igor('POST', '/pluggy/sincronizar');
    const novo = (await igor('GET', '/pluggy/transacoes')).body.find((t: any) => t.transaction_id === `t10-${sufixo}`);
    expect((await igor('GET', `/lancamentos/${novo.lancamento_id}`)).body.categoria_id).toBe(reemb);
  });

  it('carga diária exige o token', async () => {
    const r = await app.inject({ method: 'POST', url: '/interno/pluggy/sincronizar', headers: { authorization: 'Bearer errado' } });
    expect(r.statusCode).toBe(401);
  });
});
