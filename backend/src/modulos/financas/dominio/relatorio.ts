// Relatório financeiro: como as finanças estão indo, para onde vai o dinheiro e o que dá para cortar.
// Funções puras (sem banco): recebem os movimentos já carregados e devolvem números, indicadores e
// sugestões. O serviço (servicos/relatorios.ts) só busca os dados.
//
// Convenção de "gasto do mês" (visão de caixa, sem dupla contagem):
//   - despesas pagas por conta/pix/dinheiro/boleto entram no mês da data;
//   - compras no cartão entram pelas PARCELAS, no mês de vencimento da fatura.
//   Pagamento de fatura, aportes e metas não são gasto (são transferências do próprio dinheiro).
import { normalizar } from '../importacao/leitor.js';
import { chaveDescricao } from '../importacao/regras.js';

export type Natureza = 'essencial' | 'estilo_vida';

export type Gasto = {
  competencia: string;               // YYYY-MM-01 (mês em que pesou no caixa)
  data: string;                      // data da compra/pagamento
  valor_centavos: number;            // o que pesou NESTE mês (parcela, no cartão)
  descricao: string;
  categoria_id: string | null;
  categoria_nome: string | null;
  categoria_cor: string | null;
  natureza: Natureza | null;         // definida pelo usuário (null = automática)
  meio: string;
  lancamento_id: string;
  valor_compra_centavos: number;     // valor total da compra (parcelada: o total)
  parcelas_total: number;
  recorrente: boolean;               // veio de um fixo (recorrência)
};

export type Receita = { competencia: string; valor_centavos: number; recorrente: boolean };

export type Contexto = {
  hoje: string;
  mes_atual: string;                 // YYYY-MM-01
  dias_no_mes_atual: number;
  /** Dinheiro guardado: contas de reserva + investimentos + metas (o que segura uma emergência). */
  reserva_centavos: number;
  saldo_contas_centavos: number;
  /** Parcelas de dívidas/acordos pagas por mês (fora do cartão). */
  parcelas_dividas_centavos: number;
  /** Parcelas de cartão já lançadas em faturas dos próximos meses. */
  parcelas_futuras_centavos: number;
  /** Gasto do mês corrente até hoje (inclui a fatura que vence no mês) e o que ainda está previsto. */
  mes_atual_gasto_centavos: number;
  mes_atual_cartao_centavos: number;
  mes_atual_previsto_centavos: number;
  mes_atual_receitas_centavos: number;
};

export type Status = 'ok' | 'atencao' | 'critico';
export type Indicador = {
  chave: string; titulo: string; valor: number | null; unidade: '%' | 'meses' | 'R$';
  meta: string; status: Status | null; pontos: number; max: number; explicacao: string;
};
export type Sugestao = {
  tipo: string; prioridade: 'alta' | 'media' | 'baixa'; titulo: string; detalhe: string;
  economia_mensal_centavos: number; categoria_id?: string | null; itens?: { descricao: string; valor_centavos: number }[];
};

// ---------------------------------------------------------------------------------------- natureza
const ESSENCIAL = /morad|alugue|condomin|contas? da casa|contas|luz|energia|agua|gas\b|internet|telefon|mercado|supermerc|feira|hortifrut|acougue|saude|farmac|remedio|medic|plano de saude|odonto|transporte|combust|gasolina|onibus|metro|educa|escola|faculdade|curso|creche|seguro|imposto|iptu|ipva|taxa|pens(ao|ão)|filho|pet|veterin/;
const ESTILO = /aliment.*fora|restaurante|lanche|delivery|ifood|bar\b|lazer|diversao|entreten|assinatur|streaming|compra|vestu|roupa|calcad|eletron|viage|turismo|beleza|estetica|salao|cabelo|presente|hobby|jogo|games|academia|bebida|cigarro|aposta|apps?\b|uber/;

export function naturezaDe(nome: string | null, definida: Natureza | null): Natureza | null {
  if (definida) return definida;
  if (!nome) return null;
  const n = normalizar(nome);
  if (ESTILO.test(n)) return 'estilo_vida';
  if (ESSENCIAL.test(n)) return 'essencial';
  return null;
}

// ---------------------------------------------------------------------------------------- utilidades
const soma = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const media = (total: number, n: number) => (n > 0 ? Math.round(total / n) : 0);
const TARIFAS = /\b(juros|iof|multa|mora|encargo|anuidade|tarifa|rotativo|cesta de servicos?|pacote de servicos?|taxa de manutencao|cheque especial)\b/;
const DELIVERY = /ifood|rappi|aiqfome|delivery|ze delivery|james/;
const FORMIGA_LIMITE = 3000; // compras abaixo de R$ 30

function grupoPorChave<T>(xs: T[], chave: (x: T) => string) {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = chave(x);
    const g = m.get(k);
    if (g) g.push(x); else m.set(k, [x]);
  }
  return m;
}

/** Nome mais frequente de um grupo de descrições (o "jeito" que o lançamento costuma aparecer). */
function nomeMaisComum(descs: string[]) {
  const c = new Map<string, number>();
  for (const d of descs) c.set(d, (c.get(d) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
}

// ---------------------------------------------------------------------------------------- relatório
export function montarRelatorio(meses: string[], gastosBrutos: Gasto[], receitas: Receita[], ctx: Contexto) {
  // Período efetivo: começa no primeiro mês com algum movimento (conta nova não dilui as médias).
  const temDado = (m: string) => gastosBrutos.some((g) => g.competencia === m) || receitas.some((r) => r.competencia === m);
  const inicio = meses.findIndex(temDado);
  const periodo = inicio < 0 ? [] : meses.slice(inicio);
  const n = periodo.length;
  const noPeriodo = new Set(periodo);
  const gastos = gastosBrutos
    .filter((g) => noPeriodo.has(g.competencia))
    .map((g) => ({ ...g, nat: naturezaDe(g.categoria_nome, g.natureza), chave: chaveDescricao(g.descricao) || normalizar(g.descricao) }));
  const recs = receitas.filter((r) => noPeriodo.has(r.competencia));

  const totalReceitas = soma(recs, (r) => r.valor_centavos);
  const totalGastos = soma(gastos, (g) => g.valor_centavos);
  const receitaMedia = media(totalReceitas, n);
  const gastoMedio = media(totalGastos, n);

  // ------------------------------------------------------------------ evolução mês a mês
  const mensal = periodo.map((m) => {
    const gs = gastos.filter((g) => g.competencia === m);
    const rec = soma(recs.filter((r) => r.competencia === m), (r) => r.valor_centavos);
    const gas = soma(gs, (g) => g.valor_centavos);
    return {
      competencia: m,
      receitas_centavos: rec,
      gastos_centavos: gas,
      gastos_cartao_centavos: soma(gs.filter((g) => g.meio === 'credito'), (g) => g.valor_centavos),
      essencial_centavos: soma(gs.filter((g) => g.nat === 'essencial'), (g) => g.valor_centavos),
      estilo_vida_centavos: soma(gs.filter((g) => g.nat === 'estilo_vida'), (g) => g.valor_centavos),
      sem_classificacao_centavos: soma(gs.filter((g) => !g.nat), (g) => g.valor_centavos),
      saldo_centavos: rec - gas,
      poupanca_pct: pct(rec - gas, rec),
    };
  });

  // ------------------------------------------------------------------ 50/30/20
  const essencial = soma(gastos.filter((g) => g.nat === 'essencial'), (g) => g.valor_centavos);
  const estilo = soma(gastos.filter((g) => g.nat === 'estilo_vida'), (g) => g.valor_centavos);
  const semClass = totalGastos - essencial - estilo;
  const regra = {
    essencial_media_centavos: media(essencial, n),
    estilo_vida_media_centavos: media(estilo, n),
    sem_classificacao_media_centavos: media(semClass, n),
    poupanca_media_centavos: receitaMedia - gastoMedio,
    // o que não foi classificado conta como desejo: é o lado conservador
    essencial_pct: pct(essencial, totalReceitas),
    estilo_vida_pct: pct(estilo + semClass, totalReceitas),
    poupanca_pct: pct(totalReceitas - totalGastos, totalReceitas),
    ideal: { essencial_pct: 50, estilo_vida_pct: 30, poupanca_pct: 20 },
  };

  // ------------------------------------------------------------------ categorias
  // tendência: último mês completo contra a média dos anteriores
  const ultimo = periodo[n - 1];
  const anteriores = periodo.slice(0, -1);
  const porCategoria = grupoPorChave(gastos, (g) => g.categoria_id ?? '');
  const categorias = [...porCategoria.entries()].map(([catId, gs]) => {
    const total = soma(gs, (g) => g.valor_centavos);
    const noUltimo = soma(gs.filter((g) => g.competencia === ultimo), (g) => g.valor_centavos);
    const mediaAnt = anteriores.length ? media(soma(gs.filter((g) => g.competencia !== ultimo), (g) => g.valor_centavos), anteriores.length) : null;
    const compras = new Set(gs.map((g) => g.lancamento_id)).size;
    return {
      categoria_id: catId || null,
      nome: gs[0].categoria_nome ?? 'Sem categoria',
      cor: gs[0].categoria_cor ?? '#64748b',
      natureza: gs[0].nat,
      natureza_definida: gs[0].natureza,
      total_centavos: total,
      media_mensal_centavos: media(total, n),
      pct_gastos: pct(total, totalGastos),
      pct_receita: pct(total, totalReceitas),
      ultimo_mes_centavos: noUltimo,
      media_anterior_centavos: mediaAnt,
      variacao_pct: mediaAnt ? pct(noUltimo - mediaAnt, mediaAnt) : null,
      qtd: compras,
      ticket_medio_centavos: media(total, compras),
      serie: periodo.map((m) => soma(gs.filter((g) => g.competencia === m), (g) => g.valor_centavos)),
    };
  }).sort((a, b) => b.total_centavos - a.total_centavos);

  // ------------------------------------------------------------------ estabelecimentos / descrições
  const porChave = grupoPorChave(gastos, (g) => g.chave);
  const estabelecimentos = [...porChave.values()].map((gs) => {
    const total = soma(gs, (g) => g.valor_centavos);
    const mesesCom = new Set(gs.map((g) => g.competencia));
    return {
      descricao: nomeMaisComum(gs.map((g) => g.descricao)),
      categoria_nome: gs[0].categoria_nome,
      categoria_cor: gs[0].categoria_cor,
      natureza: gs[0].nat,
      total_centavos: total,
      media_mensal_centavos: media(total, n),
      qtd: new Set(gs.map((g) => g.lancamento_id)).size,
      meses: mesesCom.size,
      chave: gs[0].chave,
    };
  }).sort((a, b) => b.total_centavos - a.total_centavos);

  // ------------------------------------------------------------------ maiores compras (valor cheio)
  const compras = [...grupoPorChave(gastos, (g) => g.lancamento_id).values()].map((gs) => ({
    chave: gs[0].chave,
    lancamento_id: gs[0].lancamento_id,
    data: gs[0].data,
    descricao: gs[0].descricao,
    categoria_nome: gs[0].categoria_nome,
    meio: gs[0].meio,
    valor_centavos: gs[0].valor_compra_centavos,
    parcelas_total: gs[0].parcelas_total,
    recorrente: gs[0].recorrente,
  }));
  // só compras avulsas: o que se repete (aluguel, mercado) já aparece em categorias/estabelecimentos
  const repetidas = new Set([...grupoPorChave(compras, (c) => c.chave).entries()].filter(([, cs]) => cs.length > 1).map(([k]) => k));
  const maiores = compras.filter((c) => !c.recorrente && !repetidas.has(c.chave))
    .sort((a, b) => b.valor_centavos - a.valor_centavos).slice(0, 10)
    .map(({ chave: _c, ...c }) => c);

  // ------------------------------------------------------------------ cobranças recorrentes (assinaturas)
  // mesma descrição em vários meses, valor estável e não muito alto; ou fixos cadastrados não essenciais
  const minimoMeses = Math.max(2, Math.min(3, n));
  const assinaturas = [...porChave.values()].flatMap((gs) => {
    const porMes = [...grupoPorChave(gs, (g) => g.competencia).values()].map((x) => soma(x, (g) => g.valor_centavos));
    if (porMes.length < minimoMeses) return [];
    const max = Math.max(...porMes), min = Math.min(...porMes);
    const valorMedio = media(soma(porMes, (v) => v), porMes.length);
    const estavel = min > 0 && max / min <= 1.25;
    const umPorMes = gs.length <= porMes.length + 1;
    const fixoNaoEssencial = gs[0].recorrente && gs[0].nat !== 'essencial';
    const pareceAssinatura = estavel && umPorMes && valorMedio <= 50000 && gs[0].nat !== 'essencial';
    if (!pareceAssinatura && !fixoNaoEssencial) return [];
    if (gs.some((g) => g.parcelas_total > 1)) return []; // parcela de compra não é assinatura
    if (TARIFAS.test(normalizar(gs[0].descricao))) return []; // tarifa já aparece em "juros e tarifas"
    return [{
      descricao: nomeMaisComum(gs.map((g) => g.descricao)),
      categoria_nome: gs[0].categoria_nome,
      valor_mensal_centavos: valorMedio,
      custo_anual_centavos: valorMedio * 12,
      meses: porMes.length,
      ultimo: gs.map((g) => g.data).sort().at(-1)!,
    }];
  }).sort((a, b) => b.valor_mensal_centavos - a.valor_mensal_centavos);

  // ------------------------------------------------------------------ tarifas, juros, gastos formiga, delivery
  const tarifas = gastos.filter((g) => TARIFAS.test(normalizar(g.descricao)));
  const tarifasTotal = soma(tarifas, (g) => g.valor_centavos);
  const formiga = compras.filter((c) => c.valor_centavos < FORMIGA_LIMITE && !c.recorrente && c.parcelas_total === 1);
  const formigaTotal = soma(formiga, (c) => c.valor_centavos);
  const delivery = gastos.filter((g) => DELIVERY.test(normalizar(g.descricao)));
  const deliveryTotal = soma(delivery, (g) => g.valor_centavos);

  // ------------------------------------------------------------------ indicadores e nota
  const poupancaPct = pct(totalReceitas - totalGastos, totalReceitas);
  const essencialPct = pct(essencial, totalReceitas);
  const baseReserva = regra.essencial_media_centavos > 0 ? regra.essencial_media_centavos : gastoMedio;
  const reservaMeses = baseReserva > 0 ? Math.round((ctx.reserva_centavos / baseReserva) * 10) / 10 : null;
  const dividasPct = pct(ctx.parcelas_dividas_centavos, receitaMedia);
  const cartaoFuturoPct = pct(ctx.parcelas_futuras_centavos, receitaMedia);
  const gastoUltimo = mensal.at(-1)?.gastos_centavos ?? 0;
  const mediaGastoAnt = anteriores.length ? media(soma(mensal.slice(0, -1), (x) => x.gastos_centavos), anteriores.length) : null;
  const tendenciaPct = mediaGastoAnt ? pct(gastoUltimo - mediaGastoAnt, mediaGastoAnt) : null;

  const faixa = (v: number | null, regras: [boolean, Status, number][]): [Status | null, number] => {
    if (v === null) return [null, 0];
    for (const [cond, st, p] of regras) if (cond) return [st, p];
    return ['critico', 0];
  };
  const ind: Indicador[] = [];
  const add = (i: Omit<Indicador, 'status' | 'pontos'>, r: [Status | null, number]) => ind.push({ ...i, status: r[0], pontos: r[1] });
  const p = poupancaPct;
  add({ chave: 'poupanca', titulo: 'Quanto sobra da renda', valor: p, unidade: '%', meta: '20% ou mais', max: 25,
        explicacao: 'Receitas menos gastos, sobre as receitas do período.' },
      faixa(p, [[p !== null && p >= 20, 'ok', 25], [p !== null && p >= 10, 'atencao', 15], [p !== null && p >= 0, 'atencao', 8]]));
  const e = essencialPct;
  add({ chave: 'essenciais', titulo: 'Gastos essenciais', valor: e, unidade: '%', meta: 'até 50% da renda', max: 20,
        explicacao: 'Moradia, contas, mercado, saúde, transporte e educação sobre a renda.' },
      faixa(e, [[e !== null && e <= 50, 'ok', 20], [e !== null && e <= 65, 'atencao', 10]]));
  const rm = reservaMeses;
  add({ chave: 'reserva', titulo: 'Reserva de emergência', valor: rm, unidade: 'meses', meta: '6 meses de gastos essenciais', max: 20,
        explicacao: 'Reservas, investimentos e metas divididos pelo gasto essencial médio.' },
      faixa(rm, [[rm !== null && rm >= 6, 'ok', 20], [rm !== null && rm >= 3, 'atencao', 12], [rm !== null && rm >= 1, 'atencao', 5]]));
  const dp = receitaMedia > 0 ? (dividasPct ?? 0) : null;
  add({ chave: 'dividas', titulo: 'Parcelas de dívidas', valor: dp, unidade: '%', meta: 'até 15% da renda', max: 15,
        explicacao: 'Empréstimos, financiamentos e acordos pagos por mês sobre a renda média.' },
      faixa(dp, [[dp !== null && dp <= 15, 'ok', 15], [dp !== null && dp <= 30, 'atencao', 8]]));
  const t = tendenciaPct;
  add({ chave: 'tendencia', titulo: 'Gastos do último mês', valor: t, unidade: '%', meta: 'até 5% acima da média', max: 10,
        explicacao: 'Último mês fechado comparado com a média dos meses anteriores.' },
      faixa(t, [[t !== null && t <= 5, 'ok', 10], [t !== null && t <= 20, 'atencao', 5]]));
  const cf = receitaMedia > 0 ? (cartaoFuturoPct ?? 0) : null;
  add({ chave: 'cartao', titulo: 'Parcelas futuras no cartão', valor: cf, unidade: '%', meta: 'até 30% de uma renda', max: 10,
        explicacao: 'Parcelas que já estão nas próximas faturas, sobre a renda média de um mês.' },
      faixa(cf, [[cf !== null && cf <= 30, 'ok', 10], [cf !== null && cf <= 60, 'atencao', 5]]));

  const maxPossivel = soma(ind.filter((i) => i.status !== null), (i) => i.max);
  const nota = maxPossivel > 0 ? Math.round((soma(ind, (i) => i.pontos) / maxPossivel) * 100) : null;
  const rotulo = nota === null ? null : nota >= 80 ? 'Ótima' : nota >= 60 ? 'Boa' : nota >= 40 ? 'Atenção' : 'Crítica';

  // ------------------------------------------------------------------ o que cortar / melhorar
  const sug: Sugestao[] = [];
  const fpct = (v: number | null) => `${(v ?? 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  const reais = (c: number) => `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const negativos = mensal.filter((m) => m.saldo_centavos < 0 && m.receitas_centavos > 0);
  if (negativos.length) {
    sug.push({ tipo: 'deficit', prioridade: 'alta', titulo: `Gastou mais do que ganhou em ${negativos.length} de ${n} ${n === 1 ? 'mês' : 'meses'}`,
      detalhe: `No total, faltaram ${reais(-soma(negativos, (m) => m.saldo_centavos))}. Comece pelos cortes abaixo até o mês fechar no azul.`,
      economia_mensal_centavos: 0 });
  }
  if (tarifasTotal > 0) {
    sug.push({ tipo: 'tarifas', prioridade: 'alta', titulo: 'Juros, multas e tarifas',
      detalhe: `${reais(media(tarifasTotal, n))}/mês indo para o banco. Pague a fatura inteira e em dia, troque para conta/cartão sem tarifa e negocie a anuidade.`,
      economia_mensal_centavos: media(tarifasTotal, n),
      itens: [...grupoPorChave(tarifas, (g) => g.chave).values()].map((gs) => ({ descricao: nomeMaisComum(gs.map((g) => g.descricao)), valor_centavos: soma(gs, (g) => g.valor_centavos) }))
        .sort((a, b) => b.valor_centavos - a.valor_centavos).slice(0, 5) });
  }
  // categorias que subiram
  for (const c of categorias) {
    if (c.variacao_pct === null || c.media_anterior_centavos === null) continue;
    const acima = c.ultimo_mes_centavos - c.media_anterior_centavos;
    if (c.variacao_pct >= 25 && acima >= 10000) {
      sug.push({ tipo: 'alta_categoria', prioridade: c.natureza === 'essencial' ? 'baixa' : 'media', categoria_id: c.categoria_id,
        titulo: `${c.nome} subiu ${Math.round(c.variacao_pct)}%`,
        detalhe: `Foram ${reais(c.ultimo_mes_centavos)} no último mês contra ${reais(c.media_anterior_centavos)} de média. Voltar à média libera ${reais(acima)}.`,
        economia_mensal_centavos: acima });
    }
  }
  // desejos acima de 30% da renda: cortar 20% das duas maiores categorias de estilo de vida
  if (regra.estilo_vida_pct !== null && regra.estilo_vida_pct > 30) {
    const alvo = categorias.filter((c) => c.natureza === 'estilo_vida').slice(0, 2);
    if (alvo.length) {
      const eco = Math.round(soma(alvo, (c) => c.media_mensal_centavos) * 0.2);
      sug.push({ tipo: 'estilo_vida', prioridade: 'media', titulo: `Estilo de vida em ${Math.round(regra.estilo_vida_pct)}% da renda (ideal: até 30%)`,
        detalhe: `Reduzir 20% em ${alvo.map((c) => c.nome).join(' e ')} economiza ${reais(eco)}/mês. Defina um teto semanal e acompanhe no extrato.`,
        economia_mensal_centavos: eco });
    }
  }
  if (assinaturas.length) {
    const tot = soma(assinaturas, (a) => a.valor_mensal_centavos);
    sug.push({ tipo: 'assinaturas', prioridade: tot >= 15000 ? 'media' : 'baixa', titulo: `${assinaturas.length} cobranças recorrentes: ${reais(tot)}/mês`,
      detalhe: `São ${reais(tot * 12)} por ano. Cancele o que não usou no último mês e prefira planos anuais/família no que fica.`,
      economia_mensal_centavos: Math.round(tot * 0.5),
      itens: assinaturas.slice(0, 8).map((a) => ({ descricao: a.descricao, valor_centavos: a.valor_mensal_centavos })) });
  }
  if (deliveryTotal / Math.max(n, 1) >= 20000) {
    const m = media(deliveryTotal, n);
    sug.push({ tipo: 'delivery', prioridade: 'media', titulo: `Delivery: ${reais(m)}/mês`,
      detalhe: 'Trocar metade dos pedidos por comida feita em casa costuma cortar 40% desse valor.',
      economia_mensal_centavos: Math.round(m * 0.4) });
  }
  if (formigaTotal / Math.max(n, 1) >= 15000) {
    const m = media(formigaTotal, n);
    sug.push({ tipo: 'formiga', prioridade: 'baixa', titulo: `Gastos pequenos somam ${reais(m)}/mês`,
      detalhe: `${Math.round(formiga.length / Math.max(n, 1))} compras abaixo de R$ 30 por mês (café, lanche, app). Isoladas parecem nada; juntas, pesam.`,
      economia_mensal_centavos: Math.round(m * 0.3) });
  }
  if (cf !== null && cf > 30) {
    sug.push({ tipo: 'parcelas', prioridade: cf > 60 ? 'alta' : 'media', titulo: 'Muitas parcelas pela frente no cartão',
      detalhe: `${reais(ctx.parcelas_futuras_centavos)} já comprometidos nas próximas faturas (${Math.round(cf)}% de uma renda). Evite novos parcelamentos até baixar.`,
      economia_mensal_centavos: 0 });
  }
  if (dp !== null && dp > 30) {
    sug.push({ tipo: 'dividas', prioridade: 'alta', titulo: `Dívidas consomem ${Math.round(dp)}% da renda`,
      detalhe: 'Acima de 30% aperta o mês. Negocie juros menores, faça portabilidade ou quite primeiro a de maior juro.',
      economia_mensal_centavos: 0 });
  }
  if (rm !== null && rm < 6 && baseReserva > 0) {
    const falta = Math.max(0, baseReserva * 6 - ctx.reserva_centavos);
    sug.push({ tipo: 'reserva', prioridade: rm < 3 ? 'alta' : 'baixa', titulo: `Reserva cobre ${rm.toLocaleString('pt-BR')} ${rm === 1 ? 'mês' : 'meses'}`,
      detalhe: `Faltam ${reais(falta)} para 6 meses de gastos essenciais. Guardar ${reais(Math.round(falta / 12))}/mês chega lá em um ano (numa aplicação com liquidez diária).`,
      economia_mensal_centavos: 0 });
  }
  if (p !== null && p >= 0 && p < 20 && receitaMedia > 0) {
    const alvo = Math.round(receitaMedia * 0.2);
    sug.push({ tipo: 'poupanca', prioridade: 'media', titulo: `Guardar 20% da renda: ${reais(alvo)}/mês`,
      detalhe: `Hoje sobram ${reais(Math.max(0, receitaMedia - gastoMedio))}/mês. Programe uma transferência para a reserva no dia do salário: o que sobra depois é o que dá para gastar.`,
      economia_mensal_centavos: 0 });
  }
  const ordem = { alta: 0, media: 1, baixa: 2 };
  // o déficit é o diagnóstico; vem antes de qualquer corte
  sug.sort((a, b) => Number(b.tipo === 'deficit') - Number(a.tipo === 'deficit') || ordem[a.prioridade] - ordem[b.prioridade] || b.economia_mensal_centavos - a.economia_mensal_centavos);
  const economiaPotencial = soma(sug, (s) => s.economia_mensal_centavos);

  // ------------------------------------------------------------------ mês atual (ritmo)
  const dia = Number(ctx.hoje.slice(8, 10));
  // o que é pago à vista se projeta pelo ritmo diário; a fatura do mês já é conhecida
  const avista = ctx.mes_atual_gasto_centavos - ctx.mes_atual_cartao_centavos;
  const ritmo = dia > 0 ? Math.round((avista / dia) * ctx.dias_no_mes_atual) + ctx.mes_atual_cartao_centavos : 0;
  const projecao = Math.max(ritmo, ctx.mes_atual_gasto_centavos + ctx.mes_atual_previsto_centavos);
  const mesAtual = {
    competencia: ctx.mes_atual,
    dia,
    dias_no_mes: ctx.dias_no_mes_atual,
    gasto_ate_agora_centavos: ctx.mes_atual_gasto_centavos,
    cartao_centavos: ctx.mes_atual_cartao_centavos,
    previsto_restante_centavos: ctx.mes_atual_previsto_centavos,
    receitas_centavos: ctx.mes_atual_receitas_centavos,
    projecao_centavos: projecao,
    media_centavos: gastoMedio,
    acima_da_media_pct: gastoMedio > 0 ? pct(projecao - gastoMedio, gastoMedio) : null,
  };

  // ------------------------------------------------------------------ resumo em frases
  const frases: string[] = [];
  if (!n) {
    frases.push('Ainda não há movimentos suficientes para analisar. Lance seus gastos ou conecte um banco.');
  } else {
    const per = n === 1 ? 'No último mês' : `Nos últimos ${n} meses`;
    if (receitaMedia > 0) {
      const sobra = receitaMedia - gastoMedio;
      frases.push(sobra >= 0
        ? `${per} você recebeu em média ${reais(receitaMedia)} e gastou ${reais(gastoMedio)} por mês, sobrando ${reais(sobra)} (${fpct(p)} da renda).`
        : `${per} você recebeu em média ${reais(receitaMedia)} e gastou ${reais(gastoMedio)} por mês: faltaram ${reais(-sobra)} por mês.`);
    } else {
      frases.push(`${per} você gastou em média ${reais(gastoMedio)} por mês. Lance as receitas para ver quanto sobra.`);
    }
    const top = categorias.slice(0, 3).filter((c) => c.pct_gastos);
    if (top.length) frases.push(`Para onde vai o dinheiro: ${top.map((c) => `${c.nome} (${Math.round(c.pct_gastos!)}%)`).join(', ')}.`);
    const subiram = categorias.filter((c) => (c.variacao_pct ?? 0) >= 25 && c.ultimo_mes_centavos - (c.media_anterior_centavos ?? 0) >= 10000);
    if (subiram.length) frases.push(`Em alta no último mês: ${subiram.slice(0, 3).map((c) => c.nome).join(', ')}.`);
    if (t !== null && t <= -10) frases.push(`Boa: o último mês gastou ${Math.abs(Math.round(t))}% menos que a média.`);
    if (economiaPotencial > 0) frases.push(`Seguindo as sugestões, dá para liberar até ${reais(economiaPotencial)} por mês (${reais(economiaPotencial * 12)} por ano).`);
  }

  return {
    periodo: { de: periodo[0] ?? null, ate: periodo.at(-1) ?? null, meses: n },
    saude: { nota, rotulo, indicadores: ind },
    resumo: frases,
    totais: {
      receitas_centavos: totalReceitas, gastos_centavos: totalGastos,
      receita_media_centavos: receitaMedia, gasto_medio_centavos: gastoMedio, sobra_media_centavos: receitaMedia - gastoMedio,
      poupanca_pct: p, reserva_centavos: ctx.reserva_centavos, parcelas_futuras_centavos: ctx.parcelas_futuras_centavos,
    },
    mensal,
    regra_50_30_20: regra,
    categorias,
    estabelecimentos: estabelecimentos.slice(0, 15),
    maiores_compras: maiores,
    assinaturas,
    tarifas: { total_centavos: tarifasTotal, media_mensal_centavos: media(tarifasTotal, n) },
    gastos_pequenos: { qtd: formiga.length, total_centavos: formigaTotal, media_mensal_centavos: media(formigaTotal, n) },
    sugestoes: sug,
    economia_potencial_mensal_centavos: economiaPotencial,
    mes_atual: mesAtual,
  };
}

export type Relatorio = ReturnType<typeof montarRelatorio>;
