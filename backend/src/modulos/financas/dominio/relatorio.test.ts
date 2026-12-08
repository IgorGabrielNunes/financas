import { describe, expect, it } from 'vitest';
import { montarRelatorio, naturezaDe, type Contexto, type Gasto, type Receita } from './relatorio.js';

const MESES = ['2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'];
let seq = 0;
const g = (competencia: string, valor: number, descricao: string, cat: string | null, extra: Partial<Gasto> = {}): Gasto => ({
  competencia, data: competencia.slice(0, 8) + '10', valor_centavos: valor, descricao,
  categoria_id: cat ? `id-${cat}` : null, categoria_nome: cat, categoria_cor: '#000', natureza: null, meio: 'pix',
  lancamento_id: `l${++seq}`, valor_compra_centavos: valor, parcelas_total: 1, recorrente: false, ...extra,
});
const ctx = (o: Partial<Contexto> = {}): Contexto => ({
  hoje: '2026-12-10', mes_atual: '2026-12-01', dias_no_mes_atual: 31, reserva_centavos: 0, saldo_contas_centavos: 0,
  parcelas_dividas_centavos: 0, parcelas_futuras_centavos: 0, mes_atual_gasto_centavos: 0, mes_atual_cartao_centavos: 0,
  mes_atual_previsto_centavos: 0, mes_atual_receitas_centavos: 0, ...o,
});

/** 3 meses (set–nov): salário 5.000, aluguel 1.500, mercado 800, Netflix 55,90, iFood, IOF; restaurante dispara em nov. */
function cenario() {
  const m = ['2026-09-01', '2026-10-01', '2026-11-01'];
  const gastos: Gasto[] = [];
  const receitas: Receita[] = m.map((c) => ({ competencia: c, valor_centavos: 500000, recorrente: true }));
  for (const c of m) {
    gastos.push(g(c, 150000, 'Aluguel', 'Moradia', { recorrente: true }));
    gastos.push(g(c, 80000, 'Supermercado Bom Preço', 'Mercado'));
    gastos.push(g(c, 5590, 'NETFLIX.COM', 'Assinaturas', { meio: 'credito' }));
    for (let i = 0; i < 4; i++) gastos.push(g(c, 6500, 'IFOOD *Pedido 12345', 'Alimentação fora'));
    gastos.push(g(c, 1200, 'IOF compra internacional', null));
  }
  gastos.push(g('2026-09-01', 20000, 'Restaurante X', 'Alimentação fora'));
  gastos.push(g('2026-10-01', 20000, 'Restaurante X', 'Alimentação fora'));
  gastos.push(g('2026-11-01', 90000, 'Restaurante X', 'Alimentação fora'));
  gastos.push(g('2026-11-01', 40000, 'Notebook 3/10', 'Compras', { meio: 'credito', valor_compra_centavos: 400000, parcelas_total: 10 }));
  return { gastos, receitas };
}

describe('naturezaDe', () => {
  it('deduz pelo nome e respeita a escolha do usuário', () => {
    expect(naturezaDe('Moradia', null)).toBe('essencial');
    expect(naturezaDe('Mercado', null)).toBe('essencial');
    expect(naturezaDe('Alimentação fora', null)).toBe('estilo_vida');
    expect(naturezaDe('Assinaturas', null)).toBe('estilo_vida');
    expect(naturezaDe('Outros', null)).toBeNull();
    expect(naturezaDe('Lazer', 'essencial')).toBe('essencial');
  });
});

describe('montarRelatorio', () => {
  it('período começa no primeiro mês com dados e calcula médias', () => {
    const { gastos, receitas } = cenario();
    const r = montarRelatorio(MESES, gastos, receitas, ctx());
    expect(r.periodo).toEqual({ de: '2026-09-01', ate: '2026-11-01', meses: 3 });
    expect(r.totais.receita_media_centavos).toBe(500000);
    const total = gastos.reduce((s, x) => s + x.valor_centavos, 0);
    expect(r.totais.gastos_centavos).toBe(total);
    expect(r.mensal).toHaveLength(3);
    expect(r.mensal[2].gastos_cartao_centavos).toBe(5590 + 40000);
    expect(r.categorias[0].nome).toBe('Moradia');
  });

  it('detecta alta de categoria, assinatura, tarifas e sugere cortes', () => {
    const { gastos, receitas } = cenario();
    const r = montarRelatorio(MESES, gastos, receitas, ctx());
    const alim = r.categorias.find((c) => c.nome === 'Alimentação fora')!;
    expect(alim.ultimo_mes_centavos).toBe(90000 + 26000);
    expect(alim.media_anterior_centavos).toBe(46000);
    expect(alim.variacao_pct).toBeGreaterThan(100);

    expect(r.assinaturas.map((a) => a.descricao)).toContain('NETFLIX.COM');
    expect(r.assinaturas.find((a) => a.descricao === 'NETFLIX.COM')!.custo_anual_centavos).toBe(5590 * 12);
    expect(r.assinaturas.some((a) => a.descricao.startsWith('Notebook'))).toBe(false); // parcela não é assinatura
    expect(r.assinaturas.some((a) => a.descricao === 'Aluguel')).toBe(false);          // essencial não é corte

    expect(r.tarifas.media_mensal_centavos).toBe(1200);
    const tipos = r.sugestoes.map((s) => s.tipo);
    expect(tipos).toContain('tarifas');
    expect(tipos).toContain('alta_categoria');
    expect(tipos).toContain('assinaturas');
    expect(tipos).toContain('reserva');
    expect(r.sugestoes[0].prioridade).toBe('alta');
    expect(r.economia_potencial_mensal_centavos).toBeGreaterThan(0);
    // estabelecimentos agrupam variações da descrição
    const ifood = r.estabelecimentos.find((e) => e.chave.includes('ifood'))!;
    expect(ifood.qtd).toBe(12);
    // maior compra mostra o valor cheio do parcelado
    expect(r.maiores_compras[0]).toMatchObject({ descricao: 'Notebook 3/10', valor_centavos: 400000 });
    expect(r.maiores_compras.some((c) => c.descricao === 'Aluguel' || c.descricao.startsWith('Supermercado'))).toBe(false); // repetidas ficam fora
    expect(r.assinaturas.some((a) => a.descricao.startsWith('IOF'))).toBe(false);
  });

  it('nota de saúde: boa poupança e reserva somam pontos; déficit derruba', () => {
    const { gastos, receitas } = cenario();
    const boa = montarRelatorio(MESES, gastos, receitas, ctx({ reserva_centavos: 2_000_000 }));
    expect(boa.saude.indicadores.find((i) => i.chave === 'reserva')!.status).toBe('ok');
    expect(boa.saude.nota).toBeGreaterThanOrEqual(60);

    const pobre = montarRelatorio(MESES, gastos, receitas.map((r) => ({ ...r, valor_centavos: 200000 })), ctx());
    expect(pobre.saude.indicadores.find((i) => i.chave === 'poupanca')!.status).toBe('critico');
    expect(pobre.sugestoes[0].tipo).toBe('deficit');
    expect(pobre.saude.nota!).toBeLessThan(boa.saude.nota!);
  });

  it('50/30/20 conta o que não tem classificação como desejo', () => {
    const { gastos, receitas } = cenario();
    const r = montarRelatorio(MESES, gastos, receitas, ctx());
    const rg = r.regra_50_30_20;
    expect(rg.essencial_media_centavos).toBe(230000);
    expect(rg.sem_classificacao_media_centavos).toBe(1200);
    expect(rg.essencial_pct! + rg.estilo_vida_pct! + rg.poupanca_pct!).toBeCloseTo(100, 0);
  });

  it('sem receitas: indicadores de renda ficam sem nota e a frase pede para lançar receitas', () => {
    const r = montarRelatorio(MESES, [g('2026-11-01', 1000, 'Café', 'Lazer')], [], ctx());
    expect(r.saude.indicadores.find((i) => i.chave === 'poupanca')!.status).toBeNull();
    expect(r.resumo[0]).toMatch(/Lance as receitas/);
  });

  it('sem dados nenhum', () => {
    const r = montarRelatorio(MESES, [], [], ctx());
    expect(r.periodo.meses).toBe(0);
    expect(r.saude.nota).toBeNull();
    expect(r.resumo[0]).toMatch(/Ainda não há/);
  });

  it('mês atual: à vista pelo ritmo, fatura do mês inteira', () => {
    const { gastos, receitas } = cenario();
    const r = montarRelatorio(MESES, gastos, receitas, ctx({ mes_atual_gasto_centavos: 150000, mes_atual_cartao_centavos: 50000 }));
    // 100.000 à vista em 10 dias → 310.000 no mês + 50.000 da fatura
    expect(r.mes_atual.projecao_centavos).toBe(360000);
  });
});
