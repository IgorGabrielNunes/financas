// E2E dos relatórios (Postgres real): gasto de caixa + parcelas de cartão por mês, natureza das categorias,
// parcelas futuras, isolamento entre casas e validação.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { pool } from './core/db.js';
import { migrate } from './core/migrate.js';
import { hashSenha } from './core/auth.js';
import { competencia, hojeSP, mesDe, somarMeses } from './core/datas.js';

let app: Awaited<ReturnType<typeof buildApp>>;
const sufixo = Date.now();
type Cliente = (method: string, url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
let eu: Cliente, intruso: Cliente;
const cat: Record<string, string> = {};
let contaId: string, cartaoId: string;

async function cliente(email: string): Promise<Cliente> {
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, senha: 'senha-de-teste-123' } });
  const h = { authorization: `Bearer ${JSON.parse(login.body).token}` };
  return async (method, url, payload) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: h });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
}

const atual = mesDe(hojeSP());
const mes = (n: number) => competencia(somarMeses(atual, n)); // YYYY-MM-01
const dia = (n: number, d: number) => mes(n).slice(0, 8) + String(d).padStart(2, '0');

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  await migrate();
  const senha = await hashSenha('senha-de-teste-123');
  const casa = (await pool.query('insert into casas (nome) values ($1) returning id', ['Casa relatórios'])).rows[0].id;
  const outra = (await pool.query('insert into casas (nome) values ($1) returning id', ['Outra casa relatórios'])).rows[0].id;
  const u = 'insert into usuarios (casa_id, email, nome, senha_hash, papel) values ($1,$2,$3,$4,$5)';
  await pool.query(u, [casa, `eu-rel-${sufixo}@teste.local`, 'Eu', senha, 'admin']);
  await pool.query(u, [outra, `intruso-rel-${sufixo}@teste.local`, 'Intruso', senha, 'admin']);
  for (const [n, t] of [['Moradia', 'despesa'], ['Alimentação fora', 'despesa'], ['Outros', 'despesa'], ['Salário', 'receita']]) {
    cat[n] = (await pool.query('insert into categorias (casa_id, nome, tipo) values ($1,$2,$3) returning id', [casa, n, t])).rows[0].id;
  }
  app = await buildApp();
  eu = await cliente(`eu-rel-${sufixo}@teste.local`);
  intruso = await cliente(`intruso-rel-${sufixo}@teste.local`);

  contaId = (await eu('POST', '/contas', { nome: 'Corrente', tipo: 'corrente', saldo_inicial_centavos: 100000 })).body.id;
  cartaoId = (await eu('POST', '/cartoes', { nome: 'Cartão', limite_centavos: 1000000, dia_fechamento: 1, dia_vencimento: 10, conta_pagamento_id: contaId })).body.id;
  const lanc = (b: object) => eu('POST', '/lancamentos', { conta_id: contaId, meio: 'pix', ...b });
  for (const n of [-3, -2, -1]) {
    await lanc({ tipo: 'receita', descricao: 'Salário', valor_centavos: 400000, data: dia(n, 5), categoria_id: cat['Salário'] });
    await lanc({ tipo: 'despesa', descricao: 'Aluguel', valor_centavos: 150000, data: dia(n, 6), categoria_id: cat['Moradia'] });
    await lanc({ tipo: 'despesa', descricao: 'Tarifa pacote de serviços', valor_centavos: 3990, data: dia(n, 7), categoria_id: cat['Outros'] });
  }
  await lanc({ tipo: 'despesa', descricao: 'Restaurante caro', valor_centavos: 80000, data: dia(-1, 12), categoria_id: cat['Alimentação fora'] });
  // previsto não entra no realizado
  await lanc({ tipo: 'despesa', descricao: 'Conta prevista', valor_centavos: 99900, data: dia(-1, 20), status: 'previsto', categoria_id: cat['Outros'] });
  // compra no cartão em 6x no mês -2: parcelas pesam nas faturas, algumas no futuro
  const r = await eu('POST', '/lancamentos', {
    tipo: 'despesa', descricao: 'Geladeira', valor_centavos: 300000, data: dia(-2, 15), meio: 'credito', cartao_id: cartaoId,
    parcelas_total: 6, categoria_id: cat['Outros'],
  });
  expect(r.status).toBe(201);
});

afterAll(async () => {
  await app?.close();
});

describe('relatórios', () => {
  it('monta o relatório com caixa + parcelas e sem previstos', async () => {
    const r = await eu('GET', '/relatorios?meses=3');
    expect(r.status).toBe(200);
    const b = r.body;
    expect(b.periodo).toMatchObject({ de: mes(-3), ate: mes(-1), meses: 3 });
    expect(b.totais.receita_media_centavos).toBe(400000);
    // parcelas da geladeira (50.000 cada) caem nas faturas que vencem nos meses seguintes à compra
    const parcelasNoPeriodo = b.mensal.reduce((s: number, m: any) => s + m.gastos_cartao_centavos, 0);
    expect(parcelasNoPeriodo % 50000).toBe(0);
    const caixa = 3 * (150000 + 3990) + 80000;
    expect(b.totais.gastos_centavos).toBe(caixa + parcelasNoPeriodo);
    expect(b.totais.parcelas_futuras_centavos).toBe(300000 - parcelasNoPeriodo - (b.mes_atual.cartao_centavos ?? 0));
    expect(b.maiores_compras[0]).toMatchObject({ descricao: 'Geladeira', valor_centavos: 300000, parcelas_total: 6 });
    expect(b.tarifas.media_mensal_centavos).toBe(3990);
    expect(b.sugestoes.map((s: any) => s.tipo)).toContain('tarifas');
    expect(b.saude.nota).toBeGreaterThan(0);
    expect(b.resumo.length).toBeGreaterThan(0);
    const moradia = b.categorias.find((c: any) => c.nome === 'Moradia');
    expect(moradia).toMatchObject({ natureza: 'essencial', natureza_definida: null, media_mensal_centavos: 150000 });
  });

  it('usuário define a natureza da categoria e o 50/30/20 muda', async () => {
    const antes = (await eu('GET', '/relatorios?meses=3')).body.regra_50_30_20;
    const p = await eu('PATCH', `/categorias/${cat['Outros']}`, { natureza: 'essencial' });
    expect(p.status).toBe(200);
    expect(p.body.natureza).toBe('essencial');
    const depois = (await eu('GET', '/relatorios?meses=3')).body;
    expect(depois.regra_50_30_20.essencial_media_centavos).toBeGreaterThan(antes.essencial_media_centavos);
    expect(depois.categorias.find((c: any) => c.nome === 'Outros').natureza_definida).toBe('essencial');
    expect((await eu('PATCH', `/categorias/${cat['Outros']}`, { natureza: null })).body.natureza).toBeNull();
    // receita não tem natureza
    expect((await eu('PATCH', `/categorias/${cat['Salário']}`, { natureza: 'essencial' })).status).toBe(404);
  });

  it('isola casas e valida parâmetros', async () => {
    const r = await intruso('GET', '/relatorios?meses=3');
    expect(r.status).toBe(200);
    expect(r.body.periodo.meses).toBe(0);
    expect((await intruso('PATCH', `/categorias/${cat['Moradia']}`, { natureza: 'estilo_vida' })).status).toBe(404);
    expect((await eu('GET', '/relatorios?meses=5')).status).toBe(400);
  });
});
