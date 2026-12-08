import { ref } from 'vue';

// tolera barra no fim da variável (https://api.com/ → https://api.com)
const BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:3333').replace(/\/+$/, '');
const KEY = 'caixa.token';

function lerToken() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
export const token = ref<string | null>(lerToken());

export function setToken(t: string | null) {
  token.value = t;
  try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* modo privado */ }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public dados?: Record<string, unknown>) { super(message); }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(token.value ? { Authorization: `Bearer ${token.value}` } : {}),
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null); // token expirado: o guard do router manda para o login
    location.assign('/login');
  }
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new ApiError(res.status, j.erro ?? `Erro ${res.status}`, j);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  get: <T>(p: string) => req<T>('GET', p),
  post: <T>(p: string, b?: unknown) => req<T>('POST', p, b),
  put: <T>(p: string, b?: unknown) => req<T>('PUT', p, b),
  patch: <T>(p: string, b?: unknown) => req<T>('PATCH', p, b),
  del: (p: string) => req<void>('DELETE', p),
};

// ----------------------------- tipos da API -----------------------------
export type Meio = 'debito' | 'credito' | 'pix' | 'dinheiro' | 'boleto' | 'transferencia';
export type Conta = {
  id: string; nome: string; tipo: string; saldo_inicial_centavos: number; saldo_centavos: number; cor: string; ativa: boolean;
  pessoa_id: string | null; pessoa_nome?: string | null; cartao_debito: boolean;
  /** investimentos que estão nesta conta (não somam no saldo) e o que saiu dela para metas */
  investido_centavos?: number; qtd_investimentos?: number; guardado_metas_centavos?: number; conta_no_disponivel?: boolean;
  /** conectada ao Meu Pluggy: saldo_centavos vem do banco; saldo_calculado_centavos é a conta pelos registros do Vida */
  sincronizada?: boolean; saldo_banco_centavos?: number | null; saldo_banco_em?: string | null; saldo_calculado_centavos?: number;
  conta_banco_nome?: string | null;
};
export type Categoria = { id: string; nome: string; tipo: 'receita' | 'despesa'; cor: string; natureza?: Natureza | null };
export type Fatura = {
  id: string; cartao_id: string; cartao_nome: string; cartao_cor: string; competencia: string;
  data_fechamento: string; data_vencimento: string; total_centavos: number; valor_pago_centavos: number;
  em_aberto_centavos: number; pago_em: string | null; conta_pagamento_id: string | null; qtd_parcelas: number;
  status: 'aberta' | 'fechada' | 'paga' | 'parcial' | 'vencida';
};
export type Cartao = {
  id: string; nome: string; bandeira: string | null; final: string | null; limite_centavos: number;
  dia_fechamento: number; dia_vencimento: number; conta_pagamento_id: string | null; cor: string; ativo: boolean;
  pessoa_id: string | null; pessoa_nome?: string | null;
  usado_centavos: number; livre_centavos: number; futuras_centavos: number;
  fatura_atual: { id: string | null; competencia: string; data_fechamento: string; data_vencimento: string; total_centavos: number };
  fatura_a_pagar: Fatura | null;
  gasto_seguro_centavos?: number;
};
export type Lancamento = {
  id: string; tipo: 'receita' | 'despesa'; descricao: string; valor_centavos: number; data: string; meio: Meio;
  conta_id: string | null; cartao_id: string | null; categoria_id: string | null; parcelas_total: number;
  parcelas_pagas_antes: number; status: 'previsto' | 'realizado'; recorrencia_id: string | null; observacao: string | null;
  categoria_nome?: string; categoria_cor?: string; conta_nome?: string; cartao_nome?: string; qtd_comprovantes: number;
  origem?: 'manual' | 'pluggy';
};
export type Recorrencia = {
  id: string; descricao: string; tipo: 'receita' | 'despesa'; valor_previsto_centavos: number; dia_mes: number; meio: Meio;
  categoria_id: string | null; conta_id: string | null; cartao_id: string | null; inicio: string; fim: string | null; ativa: boolean;
  categoria_nome?: string; conta_nome?: string; cartao_nome?: string;
  origem: 'manual' | 'salario' | 'divida' | 'acordo'; pessoa_nome?: string | null;
};
export type ParcelaPlanejada = { numero: number; valorCentavos: number; ciclo: { competencia: string; dataFechamento: string; dataVencimento: string } };
export type Comprovante = { id: string; nome_original: string; mime: string; tamanho_bytes: number; created_at: string };

export type Pessoa = {
  id: string; nome: string; cargo: string | null; salario_centavos: number | null; dia_salario: number | null;
  conta_salario_id: string | null; conta_salario_nome?: string | null; cor: string;
  cartoes_credito: { id: string; nome: string; cor: string; limite_centavos: number }[];
  contas: { id: string; nome: string; cor: string; cartao_debito: boolean }[];
  qtd_cartoes_credito: number; qtd_cartoes_debito: number; maior_limite_centavos: number; soma_limites_centavos: number;
  dividas_saldo_centavos: number; dividas_qtd: number; desconto_folha_centavos: number; parcelas_mensais_centavos: number;
  comprometimento_pct: number | null; inadimplencias_qtd: number; inadimplencias_em_aberto_centavos: number;
};
export type TipoDivida = 'consignado' | 'emprestimo' | 'financiamento_veiculo' | 'financiamento_imovel' | 'cheque_especial' | 'outro';
export type Divida = {
  id: string; pessoa_id: string | null; pessoa_nome?: string | null; pessoa_cor?: string | null; tipo: TipoDivida; credor: string;
  descricao: string | null; valor_contratado_centavos: number | null; taxa_mensal_pct: number | null; parcelas_total: number;
  valor_parcela_centavos: number; primeira_parcela: string; forma_pagamento: 'folha' | 'debito' | 'boleto' | 'pix';
  conta_id: string | null; conta_nome?: string | null; quitada_em: string | null; observacao: string | null;
  parcelas_pagas: number; parcelas_restantes: number; proxima_parcela: string | null; ultima_parcela: string;
  saldo_nominal_centavos: number; valor_quitacao_estimado_centavos: number | null; total_pago_no_fim_centavos: number; ativa: boolean;
};
export type OrigemInad = 'faculdade' | 'cartao' | 'emprestimo' | 'financiamento' | 'conta_consumo' | 'aluguel' | 'outro';
export type Inadimplencia = {
  id: string; pessoa_id: string | null; pessoa_nome?: string | null; pessoa_cor?: string | null; credor: string; origem: OrigemInad;
  motivo: string | null; valor_original_centavos: number; valor_atual_centavos: number | null; desde: string; negativado: boolean;
  status: 'em_aberto' | 'negociando' | 'acordo' | 'quitada'; acordo_parcelas: number | null; acordo_valor_parcela_centavos: number | null;
  acordo_primeira_parcela: string | null; acordo_forma_pagamento: 'boleto' | 'pix' | 'debito' | null; acordo_conta_id: string | null;
  quitada_em: string | null; observacao: string | null;
  meses_em_atraso: number | null; limite_negativacao: string | null; devido_centavos: number; acordo_total_centavos: number | null;
  acordo_desconto_centavos: number | null; acordo_parcelas_pagas: number | null; acordo_restante_centavos: number | null;
  acordo_proxima: string | null; acordo_ultima: string | null; em_aberto_centavos: number;
};

// ------------------------------------------------------------- trabalho (CLT)
export type SalarioHist = {
  id: string; vigencia: string; bruto_centavos: number; liquido_centavos: number | null; liquido_estimado: number;
  cargo: string | null; observacao: string | null;
};
export type FeriasGozada = { id: string; inicio: string; dias: number; abono_dias: number };
export type Periodo = {
  inicio: string; fim: string; limiteGozo: string; completo: boolean; quitado: boolean;
  diasDireito: number; diasUsados: number; diasSaldo: number; emDobro: boolean;
};
export type SimFerias = {
  dias: number; abonoDias: number; salarioBase: number; valorFerias: number; tercoFerias: number; abono: number;
  tercoAbono: number; inss: number; irrf: number; bruto: number; liquido: number;
};
export type Trabalho = {
  pessoa: Pessoa & {
    data_admissao: string | null; dependentes_ir: number; outros_descontos_centavos: number; paga_mes_seguinte: boolean;
    ferias_quitadas_ate: string | null; saque_aniversario: boolean; saldo_fgts_centavos: number | null; saldo_fgts_em: string | null;
    gerar_decimo: boolean;
  };
  salarios: SalarioHist[];
  ferias: FeriasGozada[];
  resumo: {
    temHistorico: boolean;
    salarioVigente: SalarioHist | null;
    liquidoAtual: { referencia: string; bruto: number; inss: number; irrf: number; outros: number; consignado: number; liquido: number; informado: boolean } | null;
    liquidoProximoMes: { liquido: number } | null;
    ferias: { periodos: Periodo[]; diasDisponiveis: number; prazoMaisProximo: string | null; algumEmDobro: boolean; simulacao30: SimFerias; simulacaoVendendo10: SimFerias } | null;
    decimo: { ano: number; salarioBase: number; avos: number; total: number; primeira: number; inss: number; irrf: number; segunda: number; liquido: number; datas: { primeira: string; segunda: string } } | null;
    avisoPrevioDias: number | null;
    fgtsEstimado: number | null;
    tempoDeCasa: { anos: number; meses: number } | null;
    tabelaAno: number;
  };
};
export type Rescisao = {
  tipo: string; dataSaida: string; dataProjetada: string; diasAviso: number; avisoTrabalhado: boolean; salarioBase: number;
  verbas: { codigo: string; descricao: string; valor: number; tipo: 'provento' | 'desconto'; obs?: string }[];
  proventos: number; descontos: number; liquidoRescisao: number;
  fgts: { saldoAntes: number; depositoRescisorio: number; multa40: number; sacavel: number; bloqueadoPorSaqueAniversario: boolean };
  totalDisponivel: number; seguroDesemprego: boolean; observacoes: string[];
};

// ------------------------------------------------------------- extrato geral + Meu Pluggy
export type Fonte = 'manual' | 'banco' | 'conciliado';
export type ExtratoItem = {
  kind: 'lancamento' | 'pagamento_fatura' | 'investimento' | 'meta'; ref_id: string | null; id: string; data: string; descricao: string; tipo: 'receita' | 'despesa';
  meio: Meio | null; status: 'previsto' | 'realizado'; valor_centavos: number; valor_assinado_centavos: number;
  conta_id: string | null; conta_nome: string | null; cartao_id: string | null; cartao_nome: string | null;
  categoria_id: string | null; categoria_nome: string | null; categoria_cor: string | null;
  parcelas_total: number; parcelas_pagas_antes: number; recorrencia_id: string | null; observacao: string | null;
  fonte: Fonte; sem_par_no_banco: boolean; qtd_comprovantes: number; saldo_apos_centavos?: number | null;
};
export type Extrato = {
  de: string; ate: string | null;
  conta: { id: string; nome: string; saldo_centavos: number; sincronizada: boolean; saldo_banco_centavos: number | null; saldo_banco_em: string | null } | null;
  totais: {
    entradas_centavos: number; saidas_centavos: number; entradas_previstas_centavos: number; saidas_previstas_centavos: number;
    compras_credito_centavos: number; guardado_centavos: number; sem_par_no_banco: number;
  };
  itens: ExtratoItem[]; truncado: boolean;
};
export type PluggyConta = {
  id: string; account_id: string; tipo: 'BANK' | 'CREDIT'; subtipo: string | null; nome: string; numero: string | null;
  saldo_centavos: number | null; limite_centavos: number | null; limite_livre_centavos: number | null; saldo_em: string | null;
  conta_id: string | null; cartao_id: string | null; conta_nome: string | null; cartao_nome: string | null;
  importar_desde: string; ultima_transacao: string | null; qtd_transacoes: number;
};
export type PluggyItem = {
  id: string; item_id: string; nome: string | null; status: string | null; consentimento_ate: string | null;
  ultimo_sync_em: string | null; ultimo_erro: string | null; contas: PluggyConta[];
};
export type PluggyStatus = { configurado: boolean; avisos?: string[]; itens: PluggyItem[] };
export type ResumoSync = {
  itens: number; contas: number; novas: number; importadas: number; conciliadas: number; pagamentos_fatura: number;
  ignoradas: number; reprocessadas: number; atualizadas: number; completa: boolean; erros: string[]; em_andamento?: boolean;
};
export type PluggyTransacao = {
  id: string; transaction_id: string; data: string; descricao: string; valor_centavos: number; status_banco: string | null;
  resultado: 'importada' | 'conciliada' | 'pagamento_fatura' | 'ignorada'; motivo: string | null;
  lancamento_id: string | null; fatura_id: string | null; conta_banco: string;
};

// ------------------------------------------------------------------ relatórios
export type Natureza = 'essencial' | 'estilo_vida';
export type StatusSaude = 'ok' | 'atencao' | 'critico';
export type IndicadorSaude = {
  chave: string; titulo: string; valor: number | null; unidade: '%' | 'meses' | 'R$';
  meta: string; status: StatusSaude | null; pontos: number; max: number; explicacao: string;
};
export type SugestaoRelatorio = {
  tipo: string; prioridade: 'alta' | 'media' | 'baixa'; titulo: string; detalhe: string;
  economia_mensal_centavos: number; categoria_id?: string | null; itens?: { descricao: string; valor_centavos: number }[];
};
export type CategoriaRelatorio = {
  categoria_id: string | null; nome: string; cor: string; natureza: Natureza | null; natureza_definida: Natureza | null;
  total_centavos: number; media_mensal_centavos: number; pct_gastos: number | null; pct_receita: number | null;
  ultimo_mes_centavos: number; media_anterior_centavos: number | null; variacao_pct: number | null;
  qtd: number; ticket_medio_centavos: number; serie: number[];
};
export type Relatorio = {
  periodo: { de: string | null; ate: string | null; meses: number };
  saude: { nota: number | null; rotulo: string | null; indicadores: IndicadorSaude[] };
  resumo: string[];
  totais: {
    receitas_centavos: number; gastos_centavos: number; receita_media_centavos: number; gasto_medio_centavos: number;
    sobra_media_centavos: number; poupanca_pct: number | null; reserva_centavos: number; parcelas_futuras_centavos: number;
  };
  mensal: {
    competencia: string; receitas_centavos: number; gastos_centavos: number; gastos_cartao_centavos: number;
    essencial_centavos: number; estilo_vida_centavos: number; sem_classificacao_centavos: number;
    saldo_centavos: number; poupanca_pct: number | null;
  }[];
  regra_50_30_20: {
    essencial_media_centavos: number; estilo_vida_media_centavos: number; sem_classificacao_media_centavos: number;
    poupanca_media_centavos: number; essencial_pct: number | null; estilo_vida_pct: number | null; poupanca_pct: number | null;
  };
  categorias: CategoriaRelatorio[];
  estabelecimentos: { descricao: string; categoria_nome: string | null; categoria_cor: string | null; total_centavos: number; media_mensal_centavos: number; qtd: number; meses: number }[];
  maiores_compras: { lancamento_id: string; data: string; descricao: string; categoria_nome: string | null; meio: string; valor_centavos: number; parcelas_total: number }[];
  assinaturas: { descricao: string; categoria_nome: string | null; valor_mensal_centavos: number; custo_anual_centavos: number; meses: number; ultimo: string }[];
  tarifas: { total_centavos: number; media_mensal_centavos: number };
  gastos_pequenos: { qtd: number; total_centavos: number; media_mensal_centavos: number };
  sugestoes: SugestaoRelatorio[];
  economia_potencial_mensal_centavos: number;
  mes_atual: {
    competencia: string; dia: number; dias_no_mes: number; gasto_ate_agora_centavos: number; cartao_centavos: number;
    previsto_restante_centavos: number; receitas_centavos: number; projecao_centavos: number; media_centavos: number;
    acima_da_media_pct: number | null;
  };
};

// ------------------------------------------------------------------ identificadores de categoria
export type Identificador = {
  id: string; termo: string; campo: 'descricao' | 'categoria_banco'; tipo: 'receita' | 'despesa';
  categoria_id: string; categoria_nome: string; categoria_cor: string; created_at: string;
};
export type CategoriaBanco = {
  categoria_banco: string; rotulo: string; tipo: 'receita' | 'despesa'; qtd: number; exemplo: string;
  identificador_id: string | null; categoria_id: string | null; sugestao_categoria_id: string | null;
};
