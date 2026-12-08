<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type Extrato, type ExtratoItem, type PluggyStatus, type ResumoSync } from '../../../core/api';
import { abrirLancamento, avisar, avisarMudanca, cadastros, versao } from '../../../core/store';
import { dataBR, dataCurta, dinheiro, hoje, MEIOS } from '../../../core/format';

const router = useRouter();
const route = useRoute();
const h = hoje();
const filtro = reactive({
  de: h.slice(0, 8) + '01', ate: '', conta_id: String(route.query.conta ?? ''), cartao_id: String(route.query.cartao ?? ''), fonte: '', status: '', q: '', sem_par: '',
});
const ex = ref<Extrato | null>(null);
const pluggy = ref<PluggyStatus | null>(null);
const sincronizando = ref(false);

let t: ReturnType<typeof setTimeout>;
async function carregar() {
  const qs = new URLSearchParams(Object.entries(filtro).filter(([, v]) => v) as [string, string][]);
  ex.value = await api.get<Extrato>(`/extrato?${qs}`);
}
watch([filtro, versao], () => { clearTimeout(t); t = setTimeout(carregar, 200); }, { immediate: true, deep: true });
api.get<PluggyStatus>('/pluggy').then((s) => (pluggy.value = s)).catch(() => {});

const temBanco = computed(() => !!pluggy.value?.configurado && !!pluggy.value.itens.length);
const ultimaCarga = computed(() => {
  const ds = (pluggy.value?.itens ?? []).map((i) => i.ultimo_sync_em).filter(Boolean) as string[];
  if (!ds.length) return null;
  return new Date(ds.sort()[0]).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
});

async function atualizarDoBanco() {
  sincronizando.value = true;
  try {
    const r = await api.post<ResumoSync>('/pluggy/sincronizar');
    if (r.em_andamento) avisar('Já existe uma atualização em andamento');
    else if (r.erros.length) avisar(r.erros[0], 'erro');
    else {
      const partes = [
        r.novas && `${r.importadas} novos, ${r.conciliadas} conferidos com o que você lançou`,
        r.reprocessadas && `${r.reprocessadas} recuperados`,
        r.atualizadas && `${r.atualizadas} atualizados`,
      ].filter(Boolean);
      avisar(partes.length ? `Reprocessado: ${partes.join(', ')}` : 'Tudo reprocessado, nada mudou');
    }
    pluggy.value = await api.get<PluggyStatus>('/pluggy');
    avisarMudanca();
  } catch (e) {
    avisar((e as Error).message, 'erro');
  } finally {
    sincronizando.value = false;
  }
}

const dias = computed(() => {
  const g = new Map<string, ExtratoItem[]>();
  for (const l of ex.value?.itens ?? []) g.set(l.data, [...(g.get(l.data) ?? []), l]);
  return [...g.entries()];
});

const FONTES: Record<string, string> = { manual: 'Manual', banco: 'Do banco', conciliado: 'Conferido' };
const inicial = (l: ExtratoItem) => (l.categoria_nome ?? l.descricao).trim().slice(0, 1).toUpperCase();

function abrir(l: ExtratoItem) {
  if (l.kind === 'pagamento_fatura') router.push(`/financas/faturas/${l.id}`);
  else if (l.kind === 'investimento') router.push('/financas/investimentos');
  else if (l.kind === 'meta') router.push('/financas/metas');
  else abrirLancamento(l.id);
}
function onde(l: ExtratoItem) {
  if (l.kind === 'pagamento_fatura') return l.conta_nome ?? 'Pago fora do Vida';
  if (l.kind === 'investimento' || l.kind === 'meta') return l.conta_nome;
  return l.meio === 'credito' ? l.cartao_nome : [l.conta_nome, l.meio ? MEIOS[l.meio] : ''].filter(Boolean).join(' · ');
}
</script>

<template>
  <div class="pagina">
    <header class="cabecalho">
      <div>
        <h1>Extrato</h1>
        <p>
          Tudo o que entrou e saiu, de todas as contas e cartões.
          <template v-if="temBanco">Atualizado pelo banco<template v-if="ultimaCarga"> em {{ ultimaCarga }}</template>.</template>
        </p>
      </div>
      <div class="botoes">
        <button v-if="temBanco" class="btn" :disabled="sincronizando" @click="atualizarDoBanco">
          {{ sincronizando ? 'Atualizando…' : 'Atualizar do banco' }}
        </button>
        <button class="btn primario" @click="abrirLancamento()">Lançar</button>
      </div>
    </header>

    <div v-if="ex" class="kpis">
      <div><span>Entradas</span><b class="entra">{{ dinheiro(ex.totais.entradas_centavos) }}</b>
        <small v-if="ex.totais.entradas_previstas_centavos">+ {{ dinheiro(ex.totais.entradas_previstas_centavos) }} previstas</small></div>
      <div><span>Saídas da conta</span><b>{{ dinheiro(ex.totais.saidas_centavos) }}</b>
        <small v-if="ex.totais.saidas_previstas_centavos">+ {{ dinheiro(ex.totais.saidas_previstas_centavos) }} previstas</small></div>
      <div><span>Compras no cartão</span><b>{{ dinheiro(ex.totais.compras_credito_centavos) }}</b><small>entram na fatura</small></div>
      <div v-if="ex.totais.guardado_centavos"><span>Guardado / investido</span><b>{{ dinheiro(ex.totais.guardado_centavos) }}</b><small>metas e investimentos</small></div>
      <div v-if="ex.conta">
        <span>Saldo de {{ ex.conta.nome }}</span><b>{{ dinheiro(ex.conta.saldo_centavos) }}</b>
        <small v-if="ex.conta.sincronizada">conforme o banco</small>
      </div>
      <button v-else-if="ex.totais.sem_par_no_banco" class="alerta" @click="filtro.sem_par = 'true'">
        <span>Para revisar</span><b>{{ ex.totais.sem_par_no_banco }}</b><small class="sai">lançados à mão e não vistos no banco</small>
      </button>
    </div>

    <div class="painel recheado filtros">
      <label class="campo"><span>Buscar</span><input v-model="filtro.q" placeholder="descrição" /></label>
      <label class="campo"><span>De</span><input v-model="filtro.de" type="date" required /></label>
      <label class="campo"><span>Até</span><input v-model="filtro.ate" type="date" /></label>
      <label class="campo"><span>Conta</span>
        <select v-model="filtro.conta_id" @change="filtro.cartao_id = ''">
          <option value="">Todas</option><option v-for="c in cadastros.contas" :key="c.id" :value="c.id">{{ c.nome }}</option>
        </select>
      </label>
      <label class="campo"><span>Cartão</span>
        <select v-model="filtro.cartao_id" @change="filtro.conta_id = ''">
          <option value="">Todos</option><option v-for="c in cadastros.cartoes" :key="c.id" :value="c.id">{{ c.nome }}</option>
        </select>
      </label>
      <label class="campo"><span>Origem</span>
        <select v-model="filtro.fonte">
          <option value="">Todas</option><option value="manual">Lançado à mão</option>
          <option value="banco">Veio do banco</option><option value="conciliado">Conferido com o banco</option>
        </select>
      </label>
      <label class="campo"><span>Situação</span>
        <select v-model="filtro.status"><option value="">Tudo</option><option value="realizado">Realizado</option><option value="previsto">Previsto</option></select>
      </label>
    </div>
    <p v-if="filtro.sem_par" class="miudo">
      Mostrando lançamentos manuais que o banco não confirmou (podem estar duplicados ou na conta errada).
      <button class="btn link" @click="filtro.sem_par = ''">Mostrar tudo</button>
    </p>

    <section v-for="[dia, ls] in dias" :key="dia" class="secao">
      <header><h3>{{ dataCurta(dia) }}</h3></header>
      <ul class="lista painel">
        <li v-for="l in ls" :key="l.kind + l.id" class="clicavel" @click="abrir(l)">
          <span class="ico" :style="{ '--c': l.categoria_cor ?? 'var(--ink-3)' }">{{ inicial(l) }}</span>
          <div style="min-width: 0">
            <div class="titulo">
              {{ l.descricao }}
              <span v-if="l.parcelas_total > 1" class="parc">{{ l.parcelas_total }}x</span>
            </div>
            <div class="meta">
              {{ [onde(l), l.categoria_nome].filter(Boolean).join(', ') }}
              <span :class="['fonte', l.fonte]">{{ FONTES[l.fonte] }}</span>
              <span v-if="l.sem_par_no_banco" class="fonte revisar" title="Lançado à mão e não encontrado no banco">revisar</span>
            </div>
          </div>
          <div class="valor">
            <div :class="l.status === 'previsto' ? 'previsto' : l.tipo === 'receita' ? 'entra' : l.meio === 'credito' ? 'sai' : ''">
              {{ l.tipo === 'receita' ? '+' : '−' }} {{ dinheiro(l.valor_centavos) }}
            </div>
            <div v-if="l.saldo_apos_centavos != null" class="saldo">saldo {{ dinheiro(l.saldo_apos_centavos) }}</div>
            <button v-if="l.status === 'previsto'" class="confirmar" type="button" @click.stop="abrirLancamento(l.id, { status: 'realizado' })">Confirmar</button>
          </div>
        </li>
      </ul>
    </section>
    <p v-if="ex && !ex.itens.length" class="painel vazio">Nada encontrado de {{ dataBR(filtro.de) }} em diante com esses filtros.</p>
    <p v-if="ex?.truncado" class="miudo suave">Mostrando os mais recentes. Diminua o período para ver tudo.</p>
  </div>
</template>

<style scoped>
.botoes { display: flex; gap: 8px; flex-wrap: wrap; }
.filtros { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
.entra { color: var(--entra); }
.alerta { all: unset; cursor: pointer; display: grid; gap: 4px; padding: 18px 20px; box-shadow: -1px 0 0 var(--line), 0 -1px 0 var(--line); }
.alerta:hover { background: var(--sai-tint); }
.parc { font-size: 0.75rem; font-weight: 600; color: var(--ink-3); margin-left: 4px; }
.fonte {
  display: inline-block; margin-left: 6px; font-size: 0.6875rem; font-weight: 600; padding: 1px 7px; border-radius: 999px;
  background: var(--surface-3); color: var(--ink-2); vertical-align: 1px;
}
.fonte.banco { background: var(--marca-tint, var(--surface-3)); color: var(--marca-tint-ink, var(--ink-2)); }
.fonte.conciliado { background: var(--entra-tint); color: var(--entra); }
.fonte.revisar { background: var(--sai-tint); color: var(--sai); }
.saldo { font-size: 0.75rem; font-weight: 500; color: var(--ink-3); }
.confirmar {
  margin-top: 4px; font: 600 0.75rem var(--fonte); color: var(--previsto); background: var(--previsto-tint);
  border: 0; border-radius: 999px; padding: 4px 10px; cursor: pointer;
}
</style>
