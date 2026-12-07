import { describe, expect, it } from 'vitest';
import { classificar, ehPagamentoDeFatura, palpiteCategoria, type TxPluggy } from './dominio.js';

const tx = (p: Partial<TxPluggy>): TxPluggy => ({
  id: 't1', date: '2026-12-05T00:00:00.000Z', description: 'Compra', amount: -10, type: 'DEBIT', status: 'POSTED', ...p,
});

describe('classificar: conta bancária', () => {
  it('usa a data civil do ISO (não converte fuso) e o valor absoluto em centavos', () => {
    const r = classificar(tx({ amount: -212.45 }), 'BANK');
    expect(r).toMatchObject({ acao: 'movimento', tipo: 'despesa', data: '2026-12-05', valorCentavos: 21245 });
  });
  it('CREDIT vira receita', () => {
    expect(classificar(tx({ amount: 2482.26, type: 'CREDIT', description: 'SALARIO' }), 'BANK'))
      .toMatchObject({ tipo: 'receita', valorCentavos: 248226 });
  });
  it('ignora pendentes da conta', () => {
    expect(classificar(tx({ status: 'PENDING' }), 'BANK').acao).toBe('ignorar');
  });
  it('detecta meio pelo operationType/descrição', () => {
    expect(classificar(tx({ operationType: 'PIX' }), 'BANK')).toMatchObject({ meio: 'pix' });
    expect(classificar(tx({ description: 'PAGTO BOLETO ENEL' }), 'BANK')).toMatchObject({ meio: 'boleto' });
  });
  it('marca pagamento de fatura', () => {
    expect(classificar(tx({ description: 'PAGAMENTO DE FATURA NUBANK' }), 'BANK')).toMatchObject({ pagamentoFatura: true });
    expect(ehPagamentoDeFatura({ description: 'x', category: 'Credit card payment' })).toBe(true);
    expect(ehPagamentoDeFatura({ description: 'Mercado Extra' })).toBe(false);
  });
});

describe('classificar: cartão', () => {
  it('compra à vista', () => {
    expect(classificar(tx({ amount: 59.9, description: 'IFOOD' }), 'CREDIT'))
      .toMatchObject({ acao: 'compra_credito', parcelas: 1, parcela: 1, valorTotalCentavos: 5990, dataExata: true });
  });
  it('parcela 3/10 usa a data e o total da compra', () => {
    const r = classificar(tx({
      amount: 100, description: 'LOJA X PARC 03/10',
      creditCardMetadata: { installmentNumber: 3, totalInstallments: 10, totalAmount: 1000, purchaseDate: '2026-09-20T00:00:00.000Z' },
    }), 'CREDIT');
    expect(r).toMatchObject({ parcela: 3, parcelas: 10, valorTotalCentavos: 100000, data: '2026-09-20', descricao: 'LOJA X', dataExata: true });
  });
  it('sem data da compra, estima recuando as parcelas', () => {
    const r = classificar(tx({ amount: 50, creditCardMetadata: { installmentNumber: 2, totalInstallments: 3 } }), 'CREDIT');
    expect(r).toMatchObject({ data: '2026-11-05', valorTotalCentavos: 15000, dataExata: false });
  });
  it('ignora pagamento/estorno no cartão', () => {
    expect(classificar(tx({ amount: -500, type: 'CREDIT' }), 'CREDIT').acao).toBe('ignorar');
  });
});

describe('categorias', () => {
  it('palpite a partir da categoria da Pluggy', () => {
    expect(palpiteCategoria('Groceries')).toBe('Mercado');
    expect(palpiteCategoria('Food and drinks')).toBe('Alimentação fora');
    expect(palpiteCategoria('Taxi and ride-hailing')).toBe('Transporte');
    expect(palpiteCategoria(null)).toBeNull();
  });
});
