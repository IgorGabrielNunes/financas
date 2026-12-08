// Identificadores de categoria, cadastrados pela casa. Dois jeitos de reconhecer:
//   descricao       termo no INÍCIO de uma palavra da descrição, sem acento/maiúsculas/pontuação
//                   ("raia" casa com "DROGA RAIA 123", "tim" não casa com "otimo"). Vários casando: vence
//                   o mais longo, ex.: "mercado livre" (Compras) ganha de "mercado" (Mercado).
//   categoria_banco a categoria que o banco mandou, igual (Pluggy "Groceries", "Pharmacy"; arquivo de fatura).
// Ordem: descrição (mais específica) > categoria do banco. Só depois entram histórico e palpites automáticos.
import { normalizar } from '../importacao/leitor.js';

export type Tipo = 'receita' | 'despesa';
export type Campo = 'descricao' | 'categoria_banco';
export type Identificador = { termo_norm: string; categoria_id: string; tipo: Tipo; campo?: Campo };

export function normalizarTermo(t: string) {
  return normalizar(t).replace(/[*#_.\-–|()/\\,;:'"&]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Identificador que casa com a descrição (o mais específico), ou null. */
export function identificar<T extends Identificador>(descricao: string, tipo: Tipo, ids: T[]): T | null {
  const d = ` ${normalizarTermo(descricao)} `;
  let melhor: T | null = null;
  for (const i of ids) {
    if (i.tipo !== tipo || !i.termo_norm || (i.campo ?? 'descricao') !== 'descricao') continue;
    if (d.includes(` ${i.termo_norm}`) && (!melhor || i.termo_norm.length > melhor.termo_norm.length)) melhor = i;
  }
  return melhor;
}

/** Identificador da categoria do banco (comparação exata, normalizada). */
export function identificarPorCategoriaBanco<T extends Identificador>(categoriaBanco: string | null | undefined, tipo: Tipo, ids: T[]): T | null {
  if (!categoriaBanco) return null;
  const n = normalizarTermo(categoriaBanco);
  return ids.find((i) => i.tipo === tipo && i.campo === 'categoria_banco' && i.termo_norm === n) ?? null;
}

/** Categoria pelos identificadores da casa: descrição primeiro, depois a categoria do banco. */
export function categoriaPorIdentificador<T extends Identificador>(descricao: string, categoriaBanco: string | null | undefined, tipo: Tipo, ids: T[]): T | null {
  return identificar(descricao, tipo, ids) ?? identificarPorCategoriaBanco(categoriaBanco, tipo, ids);
}

// ----------------------------------------------------------------------------- categorias do banco (Pluggy)
// Rótulo em português e sugestão de categoria da casa (primeiro nome que a casa tiver).
// null em sugestões = transferências e afins, que não devem virar categoria de gasto automaticamente.
const BANCO: [RegExp, string, string[] | null][] = [
  [/^salary$|payroll/, 'Salário', ['salario', 'salarios', 'renda']],
  [/^income$|non-recurring income|entrepreneurial/, 'Renda', ['extra', 'renda', 'outras receitas']],
  [/retirement|pension/, 'Aposentadoria / previdência', ['aposentadoria', 'previdencia', 'renda']],
  [/government aid/, 'Benefício do governo', ['beneficios', 'renda', 'extra']],
  [/proceeds|dividends|interests? earned|yield/, 'Rendimentos', ['rendimentos', 'investimentos', 'extra']],
  [/^groceries$/, 'Supermercado', ['mercado', 'supermercado']],
  [/eating out|restaurant/, 'Restaurantes', ['alimentacao fora', 'restaurantes', 'restaurante', 'alimentacao']],
  [/food delivery/, 'Delivery', ['delivery', 'alimentacao fora', 'alimentacao']],
  [/food and drinks|^food/, 'Alimentação', ['alimentacao fora', 'alimentacao', 'mercado']],
  [/pharmacy|drugstore/, 'Farmácia', ['farmacia', 'farmacias', 'saude']],
  [/dentist/, 'Dentista', ['dentista', 'saude']],
  [/optometry/, 'Ótica', ['saude']],
  [/hospital|clinic|labs?|healthcare|health insurance/, 'Saúde', ['saude']],
  [/gym|fitness|wellness|sports practice/, 'Academia e bem-estar', ['academia', 'saude', 'lazer']],
  [/electronics/, 'Eletrônicos', ['eletronicos', 'eletronico', 'compras']],
  [/clothing/, 'Roupas', ['vestuario', 'roupas', 'compras']],
  [/pet supplies|vet/, 'Pet', ['pet', 'pets', 'compras']],
  [/kids and toys/, 'Infantil e brinquedos', ['filhos', 'compras']],
  [/bookstore/, 'Livraria', ['educacao', 'compras']],
  [/online shopping|^shopping$|department|sports goods|office supplies/, 'Compras', ['compras', 'loja', 'lojas']],
  [/video streaming|music streaming|digital services|gaming|software/, 'Serviços digitais', ['assinaturas', 'servicos']],
  [/telecommunications|^internet$|^mobile$|^tv$/, 'Telefone e internet', ['contas da casa', 'contas', 'moradia']],
  [/^electricity$|^water$|^gas$|utilities/, 'Contas de consumo', ['contas da casa', 'contas', 'moradia']],
  [/^rent$|^housing$|urban land|condo/, 'Moradia', ['moradia']],
  [/education|online courses|university|school|kindergarten/, 'Educação', ['educacao']],
  [/taxi|ride-hailing/, 'Táxi e apps', ['transporte']],
  [/gas stations?|fuel/, 'Combustível', ['transporte', 'combustivel']],
  [/public transport|bus tickets|bicycle|car rental|parking|tolls|vehicle|automotive|traffic|transportation/, 'Transporte', ['transporte']],
  [/airport|airline|accomodation|accommodation|travel|mileage/, 'Viagem', ['viagem', 'viagens', 'lazer']],
  [/tickets|stadium|museum|cinema|theater|concert|leisure/, 'Lazer', ['lazer']],
  [/insurance/, 'Seguros', ['seguros', 'seguro']],
  [/bank fees|account fees|atm fees|credit card fees|late payment|overdraft|interests charged/, 'Tarifas e juros', ['tarifas', 'tarifas bancarias', 'outros']],
  [/taxes|tax on/, 'Impostos', ['impostos', 'outros']],
  [/donation/, 'Doações', ['doacoes', 'outros']],
  [/gambling|lottery|online bet/, 'Apostas', ['apostas', 'lazer']],
  [/alimony/, 'Pensão', ['pensao', 'filhos']],
  [/transfer|pix|ted|doc|credit card payment|same person|investments?|automatic investment|fixed income|mutual funds|variable income|loans?|financing|blocked/, 'Transferências e investimentos', null],
];

/** Rótulo em português de uma categoria da Pluggy (ou o próprio texto). */
export function rotuloCategoriaBanco(cat: string) {
  const n = cat.toLowerCase();
  return BANCO.find(([re]) => re.test(n))?.[1] ?? cat;
}

/** Categoria da casa sugerida para uma categoria do banco (null = melhor não categorizar sozinho). */
export function sugestaoParaCategoriaBanco(cat: string, tipo: Tipo, categorias: { id: string; nome: string; tipo: string }[]) {
  const n = cat.toLowerCase();
  const nomes = BANCO.find(([re]) => re.test(n))?.[2];
  if (!nomes) return null;
  const doTipo = categorias.filter((c) => c.tipo === tipo);
  for (const nome of nomes) { const c = doTipo.find((x) => normalizarTermo(x.nome) === nome); if (c) return c.id; }
  return null;
}

/**
 * Pacote inicial: termos comuns -> nomes de categoria aceitos (o primeiro que a casa tiver).
 * Só entra o que tiver categoria correspondente; nada é criado sem a casa pedir.
 */
export const PACOTE_PADRAO: { tipo: Tipo; categorias: string[]; termos: string[] }[] = [
  { tipo: 'receita', categorias: ['salario', 'salarios', 'renda'], termos: ['salario', 'pagto salario', 'pagamento salario', 'folha de pagamento', 'proventos', 'remuneracao', 'adiantamento salarial', '13 salario', 'ferias'] },
  { tipo: 'despesa', categorias: ['mercado', 'supermercado'], termos: ['supermercado', 'supermercados', 'mercado', 'mercearia', 'atacadao', 'atacadista', 'assai', 'carrefour', 'pao de acucar', 'hortifruti', 'sacolao', 'acougue', 'zaffari', 'bistek', 'condor', 'muffato', 'savegnago', 'giassi', 'angeloni', 'big bompreco', 'dia supermercado', 'oba hortifruti'] },
  { tipo: 'despesa', categorias: ['farmacia', 'farmacias', 'saude'], termos: ['farmacia', 'drogaria', 'drogasil', 'droga raia', 'raia', 'panvel', 'pague menos', 'drogao', 'ultrafarma', 'nissei', 'drogal', 'farmais', 'drogarias pacheco', 'sao joao farmacias'] },
  { tipo: 'despesa', categorias: ['saude'], termos: ['unimed', 'hospital', 'clinica', 'laboratorio', 'odonto', 'dentista', 'otica', 'hapvida', 'amil', 'bradesco saude', 'sulamerica'] },
  { tipo: 'despesa', categorias: ['loja', 'lojas', 'compras', 'vestuario'], termos: ['loja', 'lojas', 'magazine luiza', 'magalu', 'americanas', 'casas bahia', 'renner', 'riachuelo', 'zara', 'shein', 'shopee', 'amazon', 'mercado livre', 'mercadolivre', 'aliexpress', 'kabum', 'centauro', 'netshoes', 'decathlon', 'havan', 'marisa', 'pernambucanas', 'leroy merlin', 'tok stok'] },
  { tipo: 'despesa', categorias: ['alimentacao fora', 'restaurantes', 'restaurante', 'alimentacao'], termos: ['ifood', 'rappi', 'aiqfome', 'restaurante', 'lanchonete', 'padaria', 'pizzaria', 'hamburgueria', 'burger king', 'mcdonalds', 'mc donalds', 'subway', 'cafeteria', 'starbucks', 'outback', 'churrascaria', 'sorveteria'] },
  { tipo: 'despesa', categorias: ['transporte'], termos: ['uber', '99app', '99 pop', '99 taxi', 'cabify', 'posto', 'auto posto', 'shell', 'ipiranga', 'petrobras', 'br mania', 'estacionamento', 'sem parar', 'conectcar', 'veloe', 'pedagio', 'metro', 'bilhete unico'] },
  { tipo: 'despesa', categorias: ['assinaturas', 'servicos'], termos: ['netflix', 'spotify', 'disney', 'hbo', 'max com', 'amazon prime', 'prime video', 'youtube premium', 'globoplay', 'deezer', 'icloud', 'apple com bill', 'google one', 'google storage', 'chatgpt', 'openai', 'paramount', 'crunchyroll', 'xbox game pass'] },
  { tipo: 'despesa', categorias: ['contas da casa', 'contas', 'moradia'], termos: ['energia', 'cpfl', 'cemig', 'enel', 'copel', 'celesc', 'coelba', 'light', 'sabesp', 'sanepar', 'corsan', 'copasa', 'cedae', 'vivo', 'claro', 'internet', 'net servicos', 'sky', 'comgas'] },
  { tipo: 'despesa', categorias: ['moradia'], termos: ['aluguel', 'condominio', 'imobiliaria', 'iptu'] },
  { tipo: 'despesa', categorias: ['educacao'], termos: ['escola', 'colegio', 'faculdade', 'universidade', 'curso', 'udemy', 'alura', 'coursera', 'duolingo', 'livraria'] },
  { tipo: 'despesa', categorias: ['lazer'], termos: ['cinema', 'cinemark', 'ingresso', 'sympla', 'eventim', 'steam', 'playstation', 'nintendo', 'teatro'] },
];
