import { describe, expect, it } from 'vitest';
import {
  categoriaPorIdentificador, identificar, normalizarTermo, rotuloCategoriaBanco, sugestaoParaCategoriaBanco, type Identificador,
} from './identificadores.js';

const ids: Identificador[] = [
  { termo_norm: 'mercado', categoria_id: 'MERCADO', tipo: 'despesa' },
  { termo_norm: 'mercado livre', categoria_id: 'COMPRAS', tipo: 'despesa' },
  { termo_norm: 'raia', categoria_id: 'FARMACIA', tipo: 'despesa' },
  { termo_norm: 'tim', categoria_id: 'CONTAS', tipo: 'despesa' },
  { termo_norm: 'salario', categoria_id: 'SALARIO', tipo: 'receita' },
  { termo_norm: 'groceries', categoria_id: 'MERCADO', tipo: 'despesa', campo: 'categoria_banco' },
  { termo_norm: 'pharmacy', categoria_id: 'FARMACIA', tipo: 'despesa', campo: 'categoria_banco' },
];

describe('identificadores', () => {
  it('normaliza acento, caixa e pontuação', () => {
    expect(normalizarTermo('  Drogaria São-João* ')).toBe('drogaria sao joao');
  });

  it('casa no início de palavra e o mais específico vence', () => {
    expect(identificar('DROGA RAIA 1234 SAO PAULO', 'despesa', ids)?.categoria_id).toBe('FARMACIA');
    // prefixo: "mercado" casa com MERCADOLIVRE; por isso o pacote padrão traz "mercadolivre", que é mais longo e vence
    expect(identificar('MERCADOLIVRE*LOJA', 'despesa', ids)?.categoria_id).toBe('MERCADO');
    expect(identificar('MERCADOLIVRE*LOJA', 'despesa', [...ids, { termo_norm: 'mercadolivre', categoria_id: 'COMPRAS', tipo: 'despesa' }])?.categoria_id).toBe('COMPRAS');
    expect(identificar('MERCADO LIVRE *Pedido', 'despesa', ids)?.categoria_id).toBe('COMPRAS');
    expect(identificar('Supermercado Bom Preço', 'despesa', ids)).toBeNull(); // "mercado" no meio da palavra não casa
    expect(identificar('Mercado do Zé', 'despesa', ids)?.categoria_id).toBe('MERCADO');
    expect(identificar('Restaurante Ótimo', 'despesa', ids)).toBeNull(); // "tim" não casa com "otimo"
  });

  it('respeita o tipo (receita x despesa)', () => {
    expect(identificar('PAGTO SALARIO EMPRESA X', 'receita', ids)?.categoria_id).toBe('SALARIO');
    expect(identificar('PAGTO SALARIO EMPRESA X', 'despesa', ids)).toBeNull();
  });

  it('categoria do banco: exata, e a descrição tem prioridade', () => {
    expect(categoriaPorIdentificador('PAG*JoseDaSilva', 'Groceries', 'despesa', ids)?.categoria_id).toBe('MERCADO');
    expect(categoriaPorIdentificador('DROGA RAIA', 'Groceries', 'despesa', ids)?.categoria_id).toBe('FARMACIA');
    expect(categoriaPorIdentificador('PAG*Fulano', 'Groceries and more', 'despesa', ids)).toBeNull();
    expect(identificar('groceries', 'despesa', ids)).toBeNull(); // regra de categoria do banco não olha a descrição
  });

  it('rótulos e sugestões para categorias da Pluggy', () => {
    const cats = [
      { id: 'm', nome: 'Mercado', tipo: 'despesa' }, { id: 's', nome: 'Saúde', tipo: 'despesa' },
      { id: 'c', nome: 'Compras', tipo: 'despesa' }, { id: 'sal', nome: 'Salário', tipo: 'receita' },
    ];
    expect(rotuloCategoriaBanco('Groceries')).toBe('Supermercado');
    expect(rotuloCategoriaBanco('Pharmacy')).toBe('Farmácia');
    expect(rotuloCategoriaBanco('Categoria Nova')).toBe('Categoria Nova');
    expect(sugestaoParaCategoriaBanco('Groceries', 'despesa', cats)).toBe('m');
    expect(sugestaoParaCategoriaBanco('Pharmacy', 'despesa', cats)).toBe('s');     // sem "Farmácia": cai em Saúde
    expect(sugestaoParaCategoriaBanco('Electronics', 'despesa', cats)).toBe('c');
    expect(sugestaoParaCategoriaBanco('Salary', 'receita', cats)).toBe('sal');
    expect(sugestaoParaCategoriaBanco('Transfer - PIX', 'despesa', cats)).toBeNull();
    expect(sugestaoParaCategoriaBanco('Credit card payment', 'despesa', cats)).toBeNull();
  });
});
