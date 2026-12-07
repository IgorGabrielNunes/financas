// Regras puras de tradução Pluggy → Caixa. Sem banco, sem rede: testável.
import type { Meio } from '../servicos/lancamentos.js';
import { somarMesesData } from '../../../core/datas.js';

export type TxPluggy = {
  id: string;
  date: string;
  description: string;
  descriptionRaw?: string | null;
  amount: number;
  type: 'DEBIT' | 'CREDIT';
  status?: 'POSTED' | 'PENDING' | null;
  category?: string | null;
  operationType?: string | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    totalAmount?: number | null;
    purchaseDate?: string | null;
  } | null;
  merchant?: { name?: string | null; businessName?: string | null } | null;
};

export type Classificacao =
  | { acao: 'ignorar'; motivo: string }
  | {
      acao: 'movimento';
      tipo: 'receita' | 'despesa';
      meio: Meio;
      data: string;
      valorCentavos: number; // positivo
      descricao: string;
      pagamentoFatura: boolean;
    }
  | {
      acao: 'compra_credito';
      data: string; // data da COMPRA
      dataExata: boolean; // false = banco não informou a data da compra; estimada a partir da parcela
      valorTotalCentavos: number;
      valorParcelaCentavos: number;
      parcela: number; // 1..n
      parcelas: number; // n
      descricao: string;
    };

/** A Pluggy manda a data civil como meia-noite UTC ("2026-12-05T00:00:00.000Z"). Converter para SP voltaria um dia. */
export const dataDe = (iso: string) => iso.slice(0, 10);

export const centavos = (v: number) => Math.round(Math.abs(v) * 100);

const RE_PAG_FATURA = /pagamento\s+(de\s+)?fatura|pgto\.?\s*fat|pag\.?\s*fat|fatura\s+(do\s+)?cart|pagto\s+cartao|pagamento\s+cart[aã]o/i;

export function ehPagamentoDeFatura(t: Pick<TxPluggy, 'description' | 'category' | 'operationType'>): boolean {
  if (t.operationType === 'PAGAMENTO_FATURA') return true;
  if (t.category && /credit card payment/i.test(t.category)) return true;
  return RE_PAG_FATURA.test(t.description);
}

function meioBancario(t: TxPluggy, entrada: boolean): Meio {
  const op = (t.operationType ?? '').toUpperCase();
  if (op === 'PIX' || /\bpix\b/i.test(t.description)) return 'pix';
  if (op === 'BOLETO' || /boleto/i.test(t.description)) return 'boleto';
  if (['TED', 'DOC', 'TRANSFERENCIA_MESMA_INSTITUICAO', 'TEF'].includes(op) || /\b(ted|doc|transf)/i.test(t.description)) return 'transferencia';
  if (op === 'SAQUE') return 'dinheiro';
  return entrada ? 'transferencia' : 'debito';
}

/** Descrição legível: o nome do estabelecimento quando a Pluggy sabe, senão a descrição do banco. */
export function descricaoDe(t: TxPluggy): string {
  const m = t.merchant?.name || t.merchant?.businessName;
  const d = (m && m.length >= 3 ? m : t.description || t.descriptionRaw || 'Sem descrição').replace(/\s+/g, ' ').trim();
  return d.slice(0, 120);
}

export function classificar(t: TxPluggy, tipoConta: 'BANK' | 'CREDIT'): Classificacao {
  const descricao = descricaoDe(t);
  // amount 0 aparece em estornos de autorização e tarifas zeradas
  if (!t.amount) return { acao: 'ignorar', motivo: 'Valor zero' };

  if (tipoConta === 'BANK') {
    // Pendente na conta = agendado/bloqueado: só conta quando o banco efetivar.
    if (t.status === 'PENDING') return { acao: 'ignorar', motivo: 'Pendente no banco (agendado/bloqueado)' };
    const entrada = t.type ? t.type === 'CREDIT' : t.amount > 0;
    return {
      acao: 'movimento',
      tipo: entrada ? 'receita' : 'despesa',
      meio: meioBancario(t, entrada),
      data: dataDe(t.date),
      valorCentavos: centavos(t.amount),
      descricao,
      pagamentoFatura: !entrada && ehPagamentoDeFatura(t),
    };
  }

  // Cartão: valor positivo / DEBIT = compra. Negativo / CREDIT = pagamento recebido, estorno, cashback.
  const compra = t.type ? t.type === 'DEBIT' : t.amount > 0;
  if (!compra) {
    const op = (t.operationType ?? '').toUpperCase();
    const motivo = op === 'ESTORNO' ? 'Estorno no cartão (abata a compra original manualmente se quiser)'
      : op === 'CASHBACK' ? 'Cashback no cartão'
      : 'Pagamento/crédito na fatura (o pagamento é registrado pela saída da conta)';
    return { acao: 'ignorar', motivo };
  }
  const md = t.creditCardMetadata ?? {};
  const parcelas = Math.min(Math.max(md.totalInstallments ?? 1, 1), 48);
  const parcela = Math.min(Math.max(md.installmentNumber ?? 1, 1), parcelas);
  const valorParcela = centavos(t.amount);
  const valorTotal = parcelas > 1 ? (md.totalAmount ? centavos(md.totalAmount) : valorParcela * parcelas) : valorParcela;
  return {
    acao: 'compra_credito',
    data: md.purchaseDate ? dataDe(md.purchaseDate) : somarMesesData(dataDe(t.date), -(parcela - 1)),
    dataExata: !!md.purchaseDate || parcelas === 1,
    valorTotalCentavos: valorTotal,
    valorParcelaCentavos: valorParcela,
    parcela,
    parcelas,
    descricao: descricao.replace(/\s*-?\s*parc(ela)?\.?\s*\d{1,2}\s*\/\s*\d{1,2}\s*$/i, '').trim() || descricao,
  };
}

// Categoria da Pluggy (vem em inglês) → nome de categoria em português, no formato que a sugestão
// da importação de fatura entende (ela casa pelo nome com as categorias da casa).
const PALPITES: [RegExp, string][] = [
  [/salary|payroll|sal[aá]rio/i, 'Salário'],
  [/groceries|supermarket|mercado/i, 'Mercado'],
  [/food|restaurant|delivery|eating out|bars?\b/i, 'Alimentação fora'],
  [/transport|taxi|ride|gas station|fuel|parking|toll|public transport|vehicle|automotive/i, 'Transporte'],
  [/health|pharmac|drugstore|hospital|clinic|dentist|gym|fitness/i, 'Saúde'],
  [/education|school|university|course|books?/i, 'Educação'],
  [/digital services|streaming|subscription|software|video|music/i, 'Assinaturas'],
  [/leisure|entertainment|travel|tourism|lodging|hotel|airline|culture|sports|games/i, 'Lazer'],
  [/rent|housing|mortgage|condo/i, 'Moradia'],
  [/utilit|electricity|water|gas\b|telecom|internet|mobile|phone|tv/i, 'Contas da casa'],
  [/shopping|online shopping|clothing|electronics|department|retail|pet/i, 'Compras'],
];
export function palpiteCategoria(categoriaPluggy: string | null | undefined): string | null {
  if (!categoriaPluggy) return null;
  for (const [re, nome] of PALPITES) if (re.test(categoriaPluggy)) return nome;
  return null;
}

/** Dia do mês de uma data 'YYYY-MM-DD' (para criar cartão a partir dos dados da Pluggy). */
export const diaDe = (d: string | null | undefined) => (d ? Number(d.slice(8, 10)) : null);
