import { describe, expect, it } from 'vitest';
import { formatarResultado, prepararSql } from './sql.js';

describe('prepararSql', () => {
  it('remove begin/commit em linha própria e avisa', () => {
    const r = prepararSql('begin;\ndelete from x where id = 1;\ncommit;', 'escrita');
    expect(r).toMatchObject({ erro: null, sql: 'delete from x where id = 1;', removidos: ['begin;', 'commit;'] });
  });

  it('aceita "on commit drop", CASE ... END e palavras dentro de textos e comentários', () => {
    expect(prepararSql('create temp table t on commit drop as select 1;', 'escrita').erro).toBeNull();
    expect(prepararSql('select case when 1=1 then 1 end;', 'leitura').erro).toBeNull();
    expect(prepararSql("select 'commit; rollback' as x; -- commit\n/* begin */ select 2", 'leitura').erro).toBeNull();
    expect(prepararSql('do $$ begin raise notice $x$; commit $x$; end $$;', 'escrita').erro).toBeNull();
  });

  it('recusa controle de transação no meio do texto', () => {
    expect(prepararSql('select 1; commit; delete from x', 'leitura').erro).toMatch(/transação/);
    expect(prepararSql('update x set a = 1; rollback', 'escrita').erro).toMatch(/transação/);
    expect(prepararSql('savepoint a; select 1', 'escrita').erro).toMatch(/transação/);
    expect(prepararSql('select 1; end; delete from x', 'leitura').erro).toMatch(/transação/);
  });

  it('modo leitura recusa trocar o modo da transação/sessão', () => {
    expect(prepararSql('set transaction read write; delete from x', 'leitura').erro).toMatch(/modo leitura/);
    expect(prepararSql('set session characteristics as transaction read write', 'leitura').erro).toMatch(/modo leitura/);
    expect(prepararSql("select set_config('default_transaction_read_only','off',false)", 'leitura').erro).toMatch(/modo leitura/);
    expect(prepararSql('set role postgres', 'leitura').erro).toMatch(/modo leitura/);
  });

  it('vazio', () => {
    expect(prepararSql('begin;\ncommit;', 'escrita').erro).toMatch(/Nada/);
  });
});

describe('formatarResultado', () => {
  it('limita as linhas', () => {
    const r = formatarResultado({ command: 'SELECT', rowCount: 3, fields: [{ name: 'a' }], rows: [{ a: 1 }, { a: 2 }, { a: 3 }] }, 2);
    expect(r).toMatchObject({ comando: 'SELECT', colunas: ['a'], total_linhas: 3, truncado: true });
    expect(r.linhas).toHaveLength(2);
  });
});
