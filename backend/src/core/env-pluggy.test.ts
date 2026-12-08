import { describe, expect, it } from 'vitest';
import { conferirPluggy } from './env.js';

const ok = { PLUGGY_CLIENT_ID: 'id-123', PLUGGY_CLIENT_SECRET: 'segredo', PLUGGY_CRON_TOKEN: 'x'.repeat(40) };

describe('conferirPluggy (variáveis erradas não derrubam a API)', () => {
  it('tudo certo: ativa, sem avisos', () => {
    expect(conferirPluggy(ok)).toEqual({ ativo: true, apiUrl: 'https://api.pluggy.ai', cronToken: 'x'.repeat(40), avisos: [] });
  });

  it('sem nada: desligada e sem barulho', () => {
    expect(conferirPluggy({})).toMatchObject({ ativo: false, cronToken: undefined, avisos: [] });
  });

  it('token do cron curto: integração segue ativa, só a carga diária desliga, sem expor o valor', () => {
    const r = conferirPluggy({ ...ok, PLUGGY_CRON_TOKEN: 'TOKEN_CURTO_19_CHARS' });
    expect(r.ativo).toBe(true);
    expect(r.cronToken).toBeUndefined();
    expect(r.avisos).toHaveLength(1);
    expect(r.avisos[0]).toMatch(/PLUGGY_CRON_TOKEN tem 20 caracteres/);
    expect(r.avisos[0]).not.toContain('TOKEN_CURTO');
  });

  it('só uma das chaves: desligada com aviso', () => {
    const r = conferirPluggy({ PLUGGY_CLIENT_ID: 'id-123' });
    expect(r.ativo).toBe(false);
    expect(r.avisos[0]).toMatch(/Falta PLUGGY_CLIENT_SECRET/);
  });

  it('URL inválida: desligada; barra no fim é aceita', () => {
    expect(conferirPluggy({ ...ok, PLUGGY_API_URL: 'api.pluggy' }).ativo).toBe(false);
    expect(conferirPluggy({ ...ok, PLUGGY_API_URL: 'https://sandbox.pluggy.ai/' }).apiUrl).toBe('https://sandbox.pluggy.ai');
  });

  it('ativa sem token do cron: avisa que não há carga diária', () => {
    const r = conferirPluggy({ PLUGGY_CLIENT_ID: 'a', PLUGGY_CLIENT_SECRET: 'b' });
    expect(r.ativo).toBe(true);
    expect(r.avisos[0]).toMatch(/não configurado/);
  });
});
