<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type Natureza, type Relatorio, type StatusSaude } from '../../../core/api';
import { versao } from '../../../core/store';
import { dataCurta, dinheiro, mesAno, MEIOS, pct } from '../../../core/format';

const meses = ref<3 | 6 | 12>(6);
const r = ref<Relatorio | null>(null);
const carregando = ref(false);
const erro = ref('');

async function carregar() {
  carregando.value = true;
  erro.value = '';
  try { r.value = await api.get<Relatorio>(`/relatorios?meses=${meses.value}`); }
  catch (e: any) { erro.value = e?.message ?? 'Não foi possível montar o relatório.'; }
  finally { carregando.value = false; }
}
watch([meses, versao], carregar, { immediate: true });

const STATUS: Record<StatusSaude, { r: string; ico: string }> = {
  ok: { r: 'No caminho', ico: '✓' },
  atencao: { r: 'Atenção', ico: '!' },
  critico: { r: 'Crítico', ico: '✕' },
};
const PRIORIDADE = { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Quando der' } as const;
const NATUREZA: Record<Natureza, string> = { essencial: 'Essencial', estilo_vida: 'Estilo de vida' };

const valorIndicador = (i: Relatorio['saude']['indicadores'][number]) => {
  if (i.valor === null) return '—';
  if (i.unidade === 'meses') return `${i.valor.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${i.valor === 1 ? 'mês' : 'meses'}`;
  if (i.chave === 'tendencia') return `${i.valor > 0 ? '+' : ''}${pct(i.valor)}`;
  return pct(i.valor);
};
const classeNota = computed(() => {
  const n = r.value?.saude.nota;
  return n === null || n === undefined ? '' : n >= 60 ? 'boa' : n >= 40 ? 'media' : 'ruim';
});

// ------------------------------------------------------------ evolução mensal (receitas × gastos)
const maiorMes = computed(() => Math.max(1, ...(r.value?.mensal ?? []).flatMap((m) => [m.receitas_centavos, m.gastos_centavos])));
const altura = (v: number) => `${Math.max(v > 0 ? 2 : 0, (v / maiorMes.value) * 100)}%`;

// ------------------------------------------------------------ 50/30/20
const regra = computed(() => {
  const g = r.value?.regra_50_30_20;
  if (!g || g.essencial_pct === null) return null;
  const poup = Math.max(0, g.poupanca_pct ?? 0);
  const total = Math.max(100, (g.essencial_pct ?? 0) + (g.estilo_vida_pct ?? 0) + poup);
  return {
    g,
    seg: [
      { k: 'essencial', r: 'Essenciais', v: g.essencial_pct ?? 0, ideal: 50, w: ((g.essencial_pct ?? 0) / total) * 100 },
      { k: 'estilo', r: 'Estilo de vida', v: g.estilo_vida_pct ?? 0, ideal: 30, w: ((g.estilo_vida_pct ?? 0) / total) * 100 },
      { k: 'poupanca', r: 'Sobra', v: g.poupanca_pct ?? 0, ideal: 20, w: (poup / total) * 100 },
    ],
  };
});

// ------------------------------------------------------------ categorias
const maiorCat = computed(() => Math.max(1, ...(r.value?.categorias ?? []).map((c) => c.media_mensal_centavos)));
const salvandoNat = ref<string | null>(null);
async function mudarNatureza(id: string | null, v: string) {
  if (!id) return;
  salvandoNat.value = id;
  try {
    await api.patch(`/categorias/${id}`, { natureza: v === 'auto' ? null : v });
    await carregar();
  } finally { salvandoNat.value = null; }
}
const seta = (v: number | null) => (v === null ? '' : v >= 5 ? '▲' : v <= -5 ? '▼' : '•');

const assinaturasTotal = computed(() => (r.value?.assinaturas ?? []).reduce((s, a) => s + a.valor_mensal_centavos, 0));
const ma = computed(() => r.value?.mes_atual);
</script>

<template>
  <div class="pagina">
    <header class="cabecalho">
      <div>
        <h1>Relatórios</h1>
        <p class="suave">Como suas finanças estão indo, para onde vai o dinheiro e o que dá para cortar.</p>
      </div>
      <div class="segmentado" role="group" aria-label="Período">
        <button v-for="m in [3, 6, 12] as const" :key="m" :aria-pressed="meses === m" @click="meses = m">{{ m }} meses</button>
      </div>
    </header>

    <p v-if="erro" class="erro-form">{{ erro }}</p>
    <div v-else-if="!r" class="painel vazio">{{ carregando ? 'Montando o relatório…' : '' }}</div>

    <template v-else>
      <!-- ------------------------------------------------------------ nota + resumo -->
      <section class="destaque" :class="classeNota">
        <div class="nota">
          <span class="rot">Saúde financeira</span>
          <b v-if="r.saude.nota !== null">{{ r.saude.nota }}<small>/100</small></b>
          <b v-else>—</b>
          <span v-if="r.saude.rotulo" class="selo-nota">{{ r.saude.rotulo }}</span>
          <span class="per" v-if="r.periodo.meses">{{ mesAno(r.periodo.de!) }} a {{ mesAno(r.periodo.ate!) }}<template v-if="r.periodo.meses < meses"> (só há dados desde {{ mesAno(r.periodo.de!) }})</template></span>
        </div>
        <ul class="frases">
          <li v-for="(f, i) in r.resumo" :key="i">{{ f }}</li>
        </ul>
      </section>

      <template v-if="r.periodo.meses">
        <!-- ------------------------------------------------------------ indicadores -->
        <section class="secao">
          <header><h2>Indicadores</h2><span>cada um vale pontos na nota</span></header>
          <div class="indicadores">
            <div v-for="i in r.saude.indicadores" :key="i.chave" class="painel ind" :class="i.status ?? 'sem'" :title="i.explicacao">
              <div class="ind-topo">
                <span>{{ i.titulo }}</span>
                <span v-if="i.status" class="st"><i aria-hidden="true">{{ STATUS[i.status].ico }}</i>{{ STATUS[i.status].r }}</span>
              </div>
              <b>{{ valorIndicador(i) }}</b>
              <small>Meta: {{ i.meta }}</small>
              <div class="medidor" :aria-label="`${i.pontos} de ${i.max} pontos`"><i :style="{ width: (i.pontos / i.max) * 100 + '%' }" /></div>
            </div>
          </div>
        </section>

        <!-- ------------------------------------------------------------ o que cortar -->
        <section class="secao">
          <header>
            <h2>O que cortar ou melhorar</h2>
            <span v-if="r.economia_potencial_mensal_centavos">até <b class="entra">{{ dinheiro(r.economia_potencial_mensal_centavos) }}/mês</b> ({{ dinheiro(r.economia_potencial_mensal_centavos * 12) }}/ano)</span>
          </header>
          <p v-if="!r.sugestoes.length" class="painel vazio">Nada chamando atenção. Continue assim.</p>
          <ul v-else class="sugestoes">
            <li v-for="(s, i) in r.sugestoes" :key="i" class="painel sug" :class="s.prioridade">
              <div class="sug-topo">
                <span class="prio">{{ PRIORIDADE[s.prioridade] }}</span>
                <span v-if="s.economia_mensal_centavos" class="eco">economia de até <b>{{ dinheiro(s.economia_mensal_centavos) }}/mês</b></span>
              </div>
              <h3>{{ s.titulo }}</h3>
              <p>{{ s.detalhe }}</p>
              <ul v-if="s.itens?.length" class="itens">
                <li v-for="it in s.itens" :key="it.descricao"><span>{{ it.descricao }}</span><span>{{ dinheiro(it.valor_centavos) }}</span></li>
              </ul>
            </li>
          </ul>
        </section>

        <!-- ------------------------------------------------------------ mês atual -->
        <section v-if="ma" class="secao">
          <header><h2>Este mês até agora</h2><span>dia {{ ma.dia }} de {{ ma.dias_no_mes }}</span></header>
          <div class="kpis">
            <div><span>Gasto até hoje</span><b>{{ dinheiro(ma.gasto_ate_agora_centavos) }}</b><small v-if="ma.cartao_centavos">inclui {{ dinheiro(ma.cartao_centavos) }} da fatura do mês</small></div>
            <div><span>Ainda previsto</span><b class="previsto">{{ dinheiro(ma.previsto_restante_centavos) }}</b><small>fixos e contas a pagar</small></div>
            <div>
              <span>Deve fechar em</span><b :class="{ sai: (ma.acima_da_media_pct ?? 0) > 10 }">{{ dinheiro(ma.projecao_centavos) }}</b>
              <small v-if="ma.acima_da_media_pct !== null" :class="{ sai: ma.acima_da_media_pct > 10 }">
                {{ ma.acima_da_media_pct > 0 ? `${pct(ma.acima_da_media_pct)} acima` : `${pct(-ma.acima_da_media_pct)} abaixo` }} da média ({{ dinheiro(ma.media_centavos) }})
              </small>
            </div>
            <div><span>Recebido no mês</span><b class="entra">{{ dinheiro(ma.receitas_centavos) }}</b></div>
          </div>
        </section>

        <!-- ------------------------------------------------------------ evolução -->
        <section class="secao">
          <header><h2>Mês a mês</h2><span>média: recebe {{ dinheiro(r.totais.receita_media_centavos) }}, gasta {{ dinheiro(r.totais.gasto_medio_centavos) }}</span></header>
          <div class="painel recheado">
            <div class="evolucao">
              <div v-for="m in r.mensal" :key="m.competencia" class="ev-mes"
                   :title="`${mesAno(m.competencia)}\nReceitas: ${dinheiro(m.receitas_centavos)}\nGastos: ${dinheiro(m.gastos_centavos)} (cartão ${dinheiro(m.gastos_cartao_centavos)})\nSobra: ${dinheiro(m.saldo_centavos)}`">
                <div class="ev-barras">
                  <i class="rec" :style="{ height: altura(m.receitas_centavos) }" />
                  <i class="gas" :style="{ height: altura(m.gastos_centavos) }" />
                </div>
                <b>{{ mesAno(m.competencia) }}</b>
                <span :class="m.saldo_centavos < 0 ? 'sai' : 'entra'">{{ m.saldo_centavos >= 0 ? '+' : '' }}{{ dinheiro(m.saldo_centavos) }}</span>
              </div>
            </div>
            <ul class="legenda">
              <li><i class="rec" />Receitas</li>
              <li><i class="gas" />Gastos (contas + faturas)</li>
              <li class="suave">embaixo: quanto sobrou</li>
            </ul>
          </div>
        </section>

        <!-- ------------------------------------------------------------ 50/30/20 -->
        <section v-if="regra" class="secao">
          <header><h2>Regra 50/30/20</h2><span>essenciais até 50%, estilo de vida até 30%, guardar 20% da renda</span></header>
          <div class="painel recheado regra">
            <div class="barra-regra" role="img" :aria-label="regra.seg.map((s) => `${s.r} ${pct(s.v)}`).join(', ')">
              <i v-for="s in regra.seg" :key="s.k" :class="s.k" :style="{ width: s.w + '%' }" :title="`${s.r}: ${pct(s.v)} da renda (ideal ${s.ideal}%)`" />
            </div>
            <div class="regra-leg">
              <div v-for="s in regra.seg" :key="s.k">
                <span><i :class="s.k" />{{ s.r }}</span>
                <b :class="{ sai: (s.k === 'poupanca' ? s.v < s.ideal : s.v > s.ideal) }">{{ pct(s.v) }}</b>
                <small>ideal {{ s.k === 'poupanca' ? 'pelo menos' : 'até' }} {{ s.ideal }}%</small>
              </div>
            </div>
            <p v-if="regra.g.sem_classificacao_media_centavos" class="miudo suave">
              {{ dinheiro(regra.g.sem_classificacao_media_centavos) }}/mês em categorias sem classificação entram como estilo de vida.
              Classifique na tabela abaixo.
            </p>
          </div>
        </section>

        <!-- ------------------------------------------------------------ categorias -->
        <section class="secao">
          <header><h2>Principais gastos</h2><span>média por mês e o último mês contra a média</span></header>
          <div class="painel tabela-wrap">
            <table class="tabela">
              <thead>
                <tr><th>Categoria</th><th>Tipo</th><th class="num">Média/mês</th><th class="num">Último mês</th><th class="num">% dos gastos</th></tr>
              </thead>
              <tbody>
                <tr v-for="c in r.categorias" :key="c.categoria_id ?? 'sem'">
                  <td>
                    <div class="cat">
                      <span class="pin" :style="{ background: c.cor }" />
                      <div class="cat-txt">
                        <span>{{ c.nome }}</span>
                        <span class="barra-cat"><i :style="{ width: (c.media_mensal_centavos / maiorCat) * 100 + '%', background: c.cor }" /></span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <select v-if="c.categoria_id" class="nat" :disabled="salvandoNat === c.categoria_id" :value="c.natureza_definida ?? 'auto'"
                            @change="mudarNatureza(c.categoria_id, ($event.target as HTMLSelectElement).value)">
                      <option value="auto">{{ c.natureza ? NATUREZA[c.natureza] : 'Sem tipo' }} (auto)</option>
                      <option value="essencial">Essencial</option>
                      <option value="estilo_vida">Estilo de vida</option>
                    </select>
                    <span v-else class="suave miudo">—</span>
                  </td>
                  <td class="num">{{ dinheiro(c.media_mensal_centavos) }}<small>{{ c.qtd }} {{ c.qtd === 1 ? 'compra' : 'compras' }}</small></td>
                  <td class="num">
                    {{ dinheiro(c.ultimo_mes_centavos) }}
                    <small v-if="c.variacao_pct !== null" :class="{ sai: c.variacao_pct >= 25, entra: c.variacao_pct <= -10 }">
                      {{ seta(c.variacao_pct) }} {{ c.variacao_pct > 0 ? '+' : '' }}{{ pct(c.variacao_pct) }}
                    </small>
                  </td>
                  <td class="num">{{ c.pct_gastos === null ? '—' : pct(c.pct_gastos) }}<small v-if="c.pct_receita !== null">{{ pct(c.pct_receita) }} da renda</small></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <div class="grade-2">
          <!-- ------------------------------------------------------------ estabelecimentos -->
          <section class="secao">
            <header><h2>Onde você mais gasta</h2></header>
            <ul class="lista painel">
              <li v-for="e in r.estabelecimentos.slice(0, 10)" :key="e.descricao">
                <span class="pin" :style="{ background: e.categoria_cor ?? undefined }" />
                <div>
                  <div class="titulo">{{ e.descricao }}</div>
                  <div class="meta">{{ e.categoria_nome ?? 'Sem categoria' }} · {{ e.qtd }}× em {{ e.meses }} {{ e.meses === 1 ? 'mês' : 'meses' }}</div>
                </div>
                <div class="valor">{{ dinheiro(e.total_centavos) }}<div class="meta">{{ dinheiro(e.media_mensal_centavos) }}/mês</div></div>
              </li>
            </ul>
          </section>

          <!-- ------------------------------------------------------------ assinaturas -->
          <section class="secao">
            <header><h2>Cobranças recorrentes</h2><span v-if="r.assinaturas.length">{{ dinheiro(assinaturasTotal) }}/mês</span></header>
            <p v-if="!r.assinaturas.length" class="painel vazio miudo">Nenhuma assinatura ou cobrança repetida fora dos gastos essenciais.</p>
            <ul v-else class="lista painel">
              <li v-for="a in r.assinaturas" :key="a.descricao">
                <div>
                  <div class="titulo">{{ a.descricao }}</div>
                  <div class="meta">{{ a.categoria_nome ?? 'Sem categoria' }} · em {{ a.meses }} meses · última {{ dataCurta(a.ultimo) }}</div>
                </div>
                <div class="valor">{{ dinheiro(a.valor_mensal_centavos) }}<div class="meta">{{ dinheiro(a.custo_anual_centavos) }}/ano</div></div>
              </li>
            </ul>

            <div class="kpis pequenos">
              <div title="Compras avulsas abaixo de R$ 30"><span>Gastos pequenos</span><b>{{ dinheiro(r.gastos_pequenos.media_mensal_centavos) }}</b><small>por mês, {{ r.gastos_pequenos.qtd }} compras no período</small></div>
              <div title="Juros, IOF, multas, tarifas e anuidade"><span>Juros e tarifas</span><b :class="{ sai: r.tarifas.total_centavos }">{{ dinheiro(r.tarifas.media_mensal_centavos) }}</b><small>por mês</small></div>
            </div>
          </section>
        </div>

        <!-- ------------------------------------------------------------ maiores compras -->
        <section v-if="r.maiores_compras.length" class="secao">
          <header><h2>Maiores compras avulsas</h2><span>valor cheio, mesmo se parcelado</span></header>
          <ul class="lista painel">
            <li v-for="c in r.maiores_compras" :key="c.lancamento_id">
              <div>
                <div class="titulo">{{ c.descricao }}</div>
                <div class="meta">{{ dataCurta(c.data) }} · {{ c.categoria_nome ?? 'Sem categoria' }} · {{ MEIOS[c.meio] ?? c.meio }}<template v-if="c.parcelas_total > 1"> em {{ c.parcelas_total }}x</template></div>
              </div>
              <div class="valor">{{ dinheiro(c.valor_centavos) }}</div>
            </li>
          </ul>
        </section>

        <p class="miudo suave">
          Gastos contam no mês em que pesaram no caixa: pagamentos à vista pela data, compras no cartão pelas parcelas no mês da fatura.
          Pagamento de fatura, aplicações e metas não são gasto. Reserva = contas de reserva + investimentos + metas.
          Mês corrente fica fora das médias.
        </p>
      </template>
    </template>
  </div>
</template>

<style scoped>
.cabecalho .segmentado button { padding: 6px 12px; white-space: nowrap; }

.destaque {
  --t: rgba(255, 255, 255, 0.75);
  background: var(--marca); color: #fff; border-radius: var(--raio-l); padding: 26px 30px;
  display: grid; grid-template-columns: minmax(180px, 240px) minmax(0, 1fr); gap: 20px 36px; align-items: center;
}
.destaque.media { background: #7a5200; }
.destaque.ruim { background: #7a2238; }
.nota { display: grid; gap: 4px; }
.nota .rot, .nota .per { color: var(--t); font-size: 0.8125rem; }
.nota b { font-size: 3.4rem; font-weight: 700; line-height: 1; letter-spacing: -0.03em; }
.nota b small { font-size: 1rem; font-weight: 500; color: var(--t); margin-left: 2px; }
.selo-nota { justify-self: start; background: rgba(255, 255, 255, 0.16); padding: 3px 10px; border-radius: 99px; font-size: 0.8125rem; font-weight: 600; }
.frases { margin: 0; padding: 0 0 0 18px; display: grid; gap: 8px; line-height: 1.45; }
@media (max-width: 760px) { .destaque { grid-template-columns: 1fr; padding: 22px; } }

.secao > header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.secao > header h2 { margin: 0; }
.secao > header span { color: var(--ink-2); font-size: 0.875rem; }

.indicadores { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 12px; }
.ind { padding: 16px 18px; display: grid; gap: 6px; }
.ind-topo { display: flex; justify-content: space-between; gap: 8px; font-size: 0.8125rem; color: var(--ink-2); }
.ind b { font-size: 1.5rem; letter-spacing: -0.02em; }
.ind small { color: var(--ink-3); font-size: 0.75rem; }
.st { display: inline-flex; gap: 5px; align-items: center; font-weight: 600; }
.st i { font-style: normal; display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; font-size: 0.65rem; color: #fff; }
.ok .st { color: var(--entra); } .ok .st i { background: var(--entra); }
.atencao .st { color: var(--previsto); } .atencao .st i { background: var(--previsto); }
.critico .st { color: var(--sai); } .critico .st i { background: var(--sai); }
.ind .medidor i { display: block; height: 100%; border-radius: 3px; background: var(--ink-3); }
.ok .medidor i { background: var(--entra); } .atencao .medidor i { background: var(--previsto); } .critico .medidor i { background: var(--sai); }
.sem { opacity: 0.7; }

.sugestoes { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.sug { padding: 16px 18px; display: grid; gap: 6px; border-left: 4px solid var(--line-2); }
.sug.alta { border-left-color: var(--sai); }
.sug.media { border-left-color: var(--previsto); }
.sug h3 { margin: 0; font-size: 1rem; }
.sug p { margin: 0; color: var(--ink-2); line-height: 1.45; }
.sug-topo { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 0.75rem; }
.prio { text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; color: var(--ink-3); }
.alta .prio { color: var(--sai); } .media .prio { color: var(--previsto); }
.eco { color: var(--ink-2); } .eco b { color: var(--entra); }
.itens { list-style: none; margin: 4px 0 0; padding: 8px 12px; background: var(--surface-2); border-radius: var(--raio-s); display: grid; gap: 4px; font-size: 0.875rem; }
.itens li { display: flex; justify-content: space-between; gap: 12px; }

.recheado { padding: 20px; display: grid; gap: 14px; }
.evolucao { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(56px, 1fr); gap: 8px; overflow-x: auto; }
.ev-mes { display: grid; gap: 4px; justify-items: center; text-align: center; font-size: 0.75rem; padding: 4px 2px; border-radius: var(--raio-s); }
.ev-mes:hover { background: var(--surface-2); }
.ev-mes b { font-weight: 600; text-transform: capitalize; }
.ev-barras { height: 160px; width: 100%; display: flex; align-items: flex-end; justify-content: center; gap: 2px; }
.ev-barras i { width: min(18px, 40%); border-radius: 4px 4px 0 0; }
.rec { background: var(--entra); }
.gas { background: var(--sai); }
.legenda { list-style: none; margin: 0; padding: 0; display: flex; gap: 16px; flex-wrap: wrap; font-size: 0.8125rem; color: var(--ink-2); }
.legenda li { display: inline-flex; align-items: center; gap: 6px; }
.legenda i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }

.barra-regra { display: flex; gap: 2px; height: 18px; border-radius: 6px; overflow: hidden; background: var(--surface-3); }
.barra-regra i { display: block; height: 100%; }
.essencial { background: #2f6fd6; }
.estilo { background: #d08a1e; }
.poupanca { background: var(--entra); }
.regra-leg { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.regra-leg > div { display: grid; gap: 2px; }
.regra-leg span { display: inline-flex; align-items: center; gap: 6px; font-size: 0.8125rem; color: var(--ink-2); }
.regra-leg span i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.regra-leg b { font-size: 1.3rem; }
.regra-leg small { color: var(--ink-3); font-size: 0.75rem; }
.regra p { margin: 0; }

.tabela-wrap { overflow-x: auto; }
.tabela { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.tabela th { text-align: left; font-weight: 600; font-size: 0.75rem; color: var(--ink-3); padding: 12px 14px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.tabela td { padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.tabela tr:last-child td { border-bottom: 0; }
.num { text-align: right; white-space: nowrap; }
td.num small { display: block; color: var(--ink-3); font-size: 0.75rem; }
td.num small.sai { color: var(--sai); } td.num small.entra { color: var(--entra); }
.cat { display: flex; align-items: center; gap: 10px; min-width: 160px; }
.cat-txt { display: grid; gap: 5px; flex: 1; }
.barra-cat { height: 5px; background: var(--surface-3); border-radius: 3px; overflow: hidden; }
.barra-cat i { display: block; height: 100%; border-radius: 3px; }
.nat { min-width: 136px; font: inherit; font-size: 0.8125rem; padding: 4px 6px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface); color: var(--ink); }

.grade-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr)); gap: 32px; align-items: start; }
.pequenos { margin-top: 4px; }
</style>
