// Cliente mínimo da API da Pluggy (fetch nativo do Node; sem SDK para não acoplar versão).
// Docs: https://docs.pluggy.ai — auth por clientId/secret → apiKey (2h), enviada no header X-API-KEY.
import { env, pluggyAtivo } from '../../../core/env.js';
import { HttpError } from '../../../core/errors.js';

export type PluggyItem = {
  id: string;
  status: string; // UPDATED | UPDATING | LOGIN_ERROR | OUTDATED | ...
  executionStatus?: string;
  connector?: { id: number; name: string } | null;
  consentExpiresAt?: string | null;
  lastUpdatedAt?: string | null;
  error?: { code?: string; message?: string } | null;
};

export type PluggyAccount = {
  id: string;
  itemId: string;
  type: 'BANK' | 'CREDIT';
  subtype: string | null;
  name: string;
  marketingName?: string | null;
  number?: string | null;
  balance: number | null;
  currencyCode?: string;
  creditData?: {
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
    creditLimit?: number | null;
    availableCreditLimit?: number | null;
    brand?: string | null;
  } | null;
};

export type PluggyTransaction = {
  id: string;
  accountId: string;
  date: string; // ISO8601 UTC
  description: string;
  descriptionRaw?: string | null;
  amount: number;
  currencyCode?: string;
  type: 'DEBIT' | 'CREDIT';
  status?: 'POSTED' | 'PENDING' | null;
  category?: string | null;
  categoryId?: string | null;
  operationType?: string | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    totalAmount?: number | null;
    purchaseDate?: string | null;
    billId?: string | null;
  } | null;
  merchant?: { name?: string | null; businessName?: string | null } | null;
};

export class PluggyError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export interface PluggyApi {
  getItem(itemId: string): Promise<PluggyItem>;
  listAccounts(itemId: string): Promise<PluggyAccount[]>;
  listTransactions(accountId: string, de: string, ate: string): Promise<PluggyTransaction[]>;
}

let apiKey: { valor: string; expira: number } | null = null;

async function obterApiKey(): Promise<string> {
  if (apiKey && apiKey.expira > Date.now()) return apiKey.valor;
  const r = await fetch(`${env.PLUGGY_API_URL}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: env.PLUGGY_CLIENT_ID, clientSecret: env.PLUGGY_CLIENT_SECRET }),
  });
  if (!r.ok) throw new PluggyError(r.status, 'Pluggy recusou o Client ID/Secret. Confira PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET.');
  const j = (await r.json()) as { apiKey: string };
  apiKey = { valor: j.apiKey, expira: Date.now() + 100 * 60 * 1000 }; // vale 2h; renova com folga
  return j.apiKey;
}

async function get<T>(path: string, tentativa = 0): Promise<T> {
  const r = await fetch(`${env.PLUGGY_API_URL}${path}`, { headers: { 'X-API-KEY': await obterApiKey(), Accept: 'application/json' } });
  if (r.status === 401 && tentativa === 0) { apiKey = null; return get(path, 1); }
  if (r.status === 429 && tentativa < 2) {
    const espera = Math.min(Number(r.headers.get('retry-after') ?? 10), 60) * 1000;
    await new Promise((ok) => setTimeout(ok, espera));
    return get(path, tentativa + 1);
  }
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { message?: string; code?: string };
    throw new PluggyError(r.status, j.message ?? `Pluggy respondeu ${r.status} em ${path.split('?')[0]}`, j.code);
  }
  return r.json() as Promise<T>;
}

export const pluggyHttp: PluggyApi = {
  getItem: (itemId) => get<PluggyItem>(`/items/${encodeURIComponent(itemId)}`),

  async listAccounts(itemId) {
    const j = await get<{ results: PluggyAccount[] }>(`/accounts?itemId=${encodeURIComponent(itemId)}`);
    return j.results;
  },

  /** Todas as transações da conta no intervalo [de, ate] (datas YYYY-MM-DD). Usa a listagem por cursor (v2). */
  async listTransactions(accountId, de, ate) {
    try {
      return await listarV2(accountId, de, ate);
    } catch (e) {
      if (!(e instanceof PluggyError && e.status === 404)) throw e;
      return listarV1(accountId, de, ate); // ambiente sem a rota v2: cai para a paginada
    }
  },
};

async function listarV1(accountId: string, de: string, ate: string) {
  const out: PluggyTransaction[] = [];
  for (let page = 1; page <= 100; page++) {
    const qs = new URLSearchParams({ accountId, from: de, to: ate, pageSize: '500', page: String(page) });
    const j: { results: PluggyTransaction[]; totalPages: number } = await get(`/transactions?${qs}`);
    out.push(...j.results);
    if (page >= j.totalPages) break;
  }
  return out;
}

async function listarV2(accountId: string, de: string, ate: string) {
  {
    const out: PluggyTransaction[] = [];
    let after: string | null = null;
    for (let i = 0; i < 100; i++) { // trava de segurança: 50 mil transações
      const qs = new URLSearchParams({ accountId, dateFrom: de, dateTo: ate });
      if (after) qs.set('after', after);
      const j: { results: PluggyTransaction[]; next?: string | null } = await get(`/v2/transactions?${qs}`);
      out.push(...j.results);
      if (!j.next) break;
      after = j.next;
    }
    return out;
  }
}

// Permite trocar por um fake nos testes.
let impl: PluggyApi = pluggyHttp;
export function pluggy(): PluggyApi {
  if (!pluggyAtivo && impl === pluggyHttp) throw new HttpError(503, 'Integração Pluggy não configurada no servidor (PLUGGY_CLIENT_ID/SECRET).');
  return impl;
}
export function usarPluggyFake(fake: PluggyApi | null) {
  impl = fake ?? pluggyHttp;
}
/** Integração utilizável: chaves configuradas (ou fake de teste instalado). */
export const pluggyDisponivel = () => pluggyAtivo || impl !== pluggyHttp;
