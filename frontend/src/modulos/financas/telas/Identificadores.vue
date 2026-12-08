<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { api, type CategoriaBanco, type Identificador } from '../../../core/api';
import { avisar, avisarMudanca, cadastros, versao } from '../../../core/store';

const ids = ref<Identificador[]>([]);
const banco = ref<CategoriaBanco[]>([]);
const escolha = reactive<Record<string, string | null>>({}); // categoria_banco -> categoria_id
const carregando = ref(true);
const ocupado = ref(false);

async function carregar() {
  const [a, b] = await Promise.all([
    api.get<Identificador[]>('/identificadores'),
    api.get<CategoriaBanco[]>('/identificadores/categorias-banco'),
  ]);
  ids.value = a;
  banco.value = b;
  for (const k of Object.keys(escolha)) delete escolha[k];
  for (const x of b) escolha[x.categoria_banco] = x.categoria_id;
  carregando.value = false;
}
watch(versao, carregar, { immediate: true });

const catsDo = (tipo: 'receita' | 'despesa') => cadastros.categorias.filter((c) => c.tipo === tipo);
const nomeCat = (id: string | null) => cadastros.categorias.find((c) => c.id === id)?.nome ?? '';

// ------------------------------------------------------------ termos na descrição
const porDescricao = computed(() => ids.value.filter((i) => i.campo === 'descricao'));
const grupos = computed(() => {
  const m = new Map<string, { nome: string; cor: string; tipo: string; itens: Identificador[] }>();
  for (const i of porDescricao.value) {
    const g = m.get(i.categoria_id) ?? { nome: i.categoria_nome, cor: i.categoria_cor, tipo: i.tipo, itens: [] };
    g.itens.push(i);
    m.set(i.categoria_id, g);
  }
  return [...m.entries()].map(([id, g]) => ({ id, ...g })).sort((a, b) => (a.tipo === b.tipo ? a.nome.localeCompare(b.nome) : a.tipo === 'receita' ? -1 : 1));
});
const novo = reactive({ termo: '', categoria_id: null as string | null });
const busca = ref('');
const gruposFiltrados = computed(() => {
  const q = busca.value.trim().toLowerCase();
  if (!q) return grupos.value;
  return grupos.value
    .map((g) => ({ ...g, itens: g.nome.toLowerCase().includes(q) ? g.itens : g.itens.filter((i) => i.termo.toLowerCase().includes(q)) }))
    .filter((g) => g.itens.length);
});

async function adicionar() {
  if (!novo.termo.trim() || !novo.categoria_id) return avisar('Informe o termo e a categoria.', 'erro');
  try {
    await api.post('/identificadores', { termo: novo.termo.trim(), categoria_id: novo.categoria_id });
    novo.termo = '';
    await carregar();
  } catch (e: any) { avisar(e?.message ?? 'Não foi possível salvar.', 'erro'); }
}
async function remover(i: Identificador) {
  await api.del(`/identificadores/${i.id}`);
  ids.value = ids.value.filter((x) => x.id !== i.id);
}
async function pacotePadrao() {
  ocupado.value = true;
  try {
    const r = await api.post<{ criados: number; sem_categoria: string[] }>('/identificadores/padrao');
    await carregar();
    avisar(r.criados ? `${r.criados} termos adicionados.` : 'Os termos comuns já estavam cadastrados.');
    if (r.sem_categoria.length) faltando.value = r.sem_categoria;
  } finally { ocupado.value = false; }
}
const faltando = ref<string[]>([]);

// ------------------------------------------------------------ categorias do banco
const bancoAlterado = computed(() => banco.value.some((x) => (escolha[x.categoria_banco] ?? null) !== x.categoria_id));
const temSugestao = computed(() => banco.value.some((x) => !escolha[x.categoria_banco] && x.sugestao_categoria_id));
function aceitarSugestoes() {
  for (const x of banco.value) if (!escolha[x.categoria_banco] && x.sugestao_categoria_id) escolha[x.categoria_banco] = x.sugestao_categoria_id;
}
async function salvarBanco() {
  const itens = banco.value
    .filter((x) => (escolha[x.categoria_banco] ?? null) !== x.categoria_id)
    .map((x) => ({ categoria_banco: x.categoria_banco, categoria_id: escolha[x.categoria_banco] ?? null }));
  if (!itens.length) return;
  ocupado.value = true;
  try {
    await api.put('/identificadores/categorias-banco', { itens });
    await carregar();
    avisar('Categorias do banco salvas.');
  } finally { ocupado.value = false; }
}

// ------------------------------------------------------------ reaplicar nos lançamentos
const aplicar = reactive({ aberto: false, escopo: 'sem_categoria' as 'sem_categoria' | 'todos', previa: null as null | { atualizados: number; exemplos: string[] } });
async function simular() {
  aplicar.previa = await api.post('/identificadores/aplicar', { escopo: aplicar.escopo, simular: true });
}
watch(() => [aplicar.aberto, aplicar.escopo], () => { if (aplicar.aberto) simular(); });
async function confirmarAplicar() {
  ocupado.value = true;
  try {
    const r = await api.post<{ atualizados: number }>('/identificadores/aplicar', { escopo: aplicar.escopo });
    avisar(`${r.atualizados} lançamentos recategorizados.`);
    aplicar.aberto = false;
    avisarMudanca();
  } finally { ocupado.value = false; }
}
</script>

<template>
  <div class="pagina">
    <header class="cabecalho">
      <div>
        <h1>Identificadores</h1>
        <p class="suave">Como o Vida reconhece a categoria sozinho: pela categoria que o banco manda ou por um termo na descrição.
          Vale para a carga do banco, a importação de fatura e o que você digita.</p>
      </div>
      <div class="acoes">
        <button class="btn" :disabled="ocupado" @click="pacotePadrao">Adicionar termos comuns</button>
        <button class="btn primario" @click="aplicar.aberto = true; aplicar.previa = null">Reaplicar nos lançamentos</button>
      </div>
    </header>

    <p v-if="faltando.length" class="painel recheado aviso">
      Alguns termos comuns não entraram porque a casa não tem categoria para eles: <b>{{ faltando.join(', ') }}</b>.
      Crie a categoria e clique de novo em "Adicionar termos comuns".
    </p>

    <div v-if="carregando" class="painel vazio">Carregando…</div>
    <template v-else>
      <!-- ------------------------------------------------------------ categorias do banco -->
      <section class="secao">
        <header>
          <h2>Categorias que vêm do banco</h2>
          <div class="acoes">
            <button v-if="temSugestao" class="btn link" @click="aceitarSugestoes">Usar as sugestões</button>
            <button class="btn primario" :disabled="!bancoAlterado || ocupado" @click="salvarBanco">Salvar</button>
          </div>
        </header>
        <p v-if="!banco.length" class="painel vazio miudo">
          Assim que a primeira carga do Meu Pluggy rodar, as categorias que o banco usa (Supermercado, Farmácia, Eletrônicos…)
          aparecem aqui para você ligar às suas.
        </p>
        <div v-else class="painel tabela-wrap">
          <table class="tabela">
            <thead><tr><th>No banco</th><th class="num">Transações</th><th>Vira no Vida</th></tr></thead>
            <tbody>
              <tr v-for="x in banco" :key="x.categoria_banco">
                <td>
                  <div class="rot"><b>{{ x.rotulo }}</b><small class="tipo" :class="x.tipo">{{ x.tipo === 'receita' ? 'entrada' : 'saída' }}</small></div>
                  <div class="exemplo"><template v-if="x.rotulo !== x.categoria_banco">{{ x.categoria_banco }} · </template>ex.: {{ x.exemplo }}</div>
                </td>
                <td class="num">{{ x.qtd }}</td>
                <td>
                  <select v-model="escolha[x.categoria_banco]" class="sel">
                    <option :value="null">Não categorizar por aqui</option>
                    <option v-for="c in catsDo(x.tipo)" :key="c.id" :value="c.id">
                      {{ c.nome }}{{ c.id === x.sugestao_categoria_id && !x.categoria_id ? ' (sugerida)' : '' }}
                    </option>
                  </select>
                  <small v-if="!escolha[x.categoria_banco] && x.sugestao_categoria_id" class="miudo suave sug">sugestão: {{ nomeCat(x.sugestao_categoria_id) }}</small>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="miudo suave">Transferências, PIX e pagamento de fatura ficam sem sugestão de propósito: o mesmo PIX pode ser mercado, aluguel ou salário. Para esses, use um termo na descrição.</p>
      </section>

      <!-- ------------------------------------------------------------ termos -->
      <section class="secao">
        <header><h2>Termos na descrição</h2><span>{{ porDescricao.length }} cadastrados · vencem a categoria do banco</span></header>
        <form class="painel recheado novo" @submit.prevent="adicionar">
          <label class="campo">
            <span>Se a descrição tiver</span>
            <input v-model="novo.termo" maxlength="80" placeholder="Ex.: drogasil, empresa x ltda, padaria do zé" />
          </label>
          <label class="campo">
            <span>Categoria</span>
            <select v-model="novo.categoria_id">
              <option :value="null" disabled>Escolha</option>
              <optgroup label="Entradas"><option v-for="c in catsDo('receita')" :key="c.id" :value="c.id">{{ c.nome }}</option></optgroup>
              <optgroup label="Saídas"><option v-for="c in catsDo('despesa')" :key="c.id" :value="c.id">{{ c.nome }}</option></optgroup>
            </select>
          </label>
          <button class="btn primario" type="submit">Adicionar</button>
          <p class="miudo suave dica">
            Sem diferença de maiúsculas e acentos, e no começo de uma palavra: "raia" reconhece "DROGA RAIA 123".
            Quando dois termos servem, vale o mais longo ("mercado livre" ganha de "mercado").
            Para o salário, use o nome da empresa como aparece no extrato.
          </p>
        </form>

        <input v-if="porDescricao.length > 12" v-model="busca" class="busca" placeholder="Buscar termo ou categoria" />
        <p v-if="!porDescricao.length" class="painel vazio miudo">Nenhum termo ainda. Comece por "Adicionar termos comuns".</p>
        <div v-else class="grupos">
          <div v-for="g in gruposFiltrados" :key="g.id" class="painel grupo">
            <div class="g-topo">
              <span class="pin" :style="{ background: g.cor }" />
              <b>{{ g.nome }}</b>
              <small class="suave">{{ g.tipo === 'receita' ? 'entrada' : 'saída' }} · {{ g.itens.length }}</small>
            </div>
            <ul class="chips">
              <li v-for="i in g.itens" :key="i.id">
                {{ i.termo }}
                <button type="button" :aria-label="`Remover ${i.termo}`" @click="remover(i)">×</button>
              </li>
            </ul>
          </div>
        </div>
      </section>
    </template>

    <!-- ------------------------------------------------------------ reaplicar -->
    <div v-if="aplicar.aberto" class="fundo" @click.self="aplicar.aberto = false">
      <div class="painel recheado modal" role="dialog" aria-label="Reaplicar nos lançamentos">
        <h2>Reaplicar nos lançamentos</h2>
        <div class="segmentado">
          <button :aria-pressed="aplicar.escopo === 'sem_categoria'" @click="aplicar.escopo = 'sem_categoria'">Só os sem categoria</button>
          <button :aria-pressed="aplicar.escopo === 'todos'" @click="aplicar.escopo = 'todos'">Todos (troca a categoria)</button>
        </div>
        <p v-if="!aplicar.previa" class="suave">Contando…</p>
        <template v-else>
          <p><b>{{ aplicar.previa.atualizados }}</b> {{ aplicar.previa.atualizados === 1 ? 'lançamento muda' : 'lançamentos mudam' }} de categoria.</p>
          <ul v-if="aplicar.previa.exemplos.length" class="miudo suave exemplos">
            <li v-for="e in aplicar.previa.exemplos" :key="e">{{ e }}</li>
          </ul>
          <p v-if="aplicar.escopo === 'todos'" class="miudo aviso-txt">Lançamentos que você categorizou na mão e batem com um identificador também mudam.</p>
        </template>
        <div class="acoes">
          <button class="btn" @click="aplicar.aberto = false">Cancelar</button>
          <button class="btn primario" :disabled="ocupado || !aplicar.previa?.atualizados" @click="confirmarAplicar">Aplicar</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.secao > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.secao > header h2 { margin: 0; }
.secao > header > span { color: var(--ink-2); font-size: 0.875rem; }
.recheado { padding: 18px 20px; }
.aviso { background: var(--previsto-tint); border-color: var(--previsto); margin: 0; }
.aviso-txt { color: var(--previsto); }

.tabela-wrap { overflow-x: auto; }
.tabela { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.tabela th { text-align: left; font-weight: 600; font-size: 0.75rem; color: var(--ink-3); padding: 12px 14px; border-bottom: 1px solid var(--line); }
.tabela td { padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.tabela tr:last-child td { border-bottom: 0; }
.num { text-align: right; }
.rot { display: flex; align-items: center; gap: 6px; }
.exemplo { color: var(--ink-3); font-size: 0.75rem; margin-top: 2px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tipo { display: inline-block; font-size: 0.6875rem; padding: 1px 6px; border-radius: 99px; background: var(--surface-3); color: var(--ink-2); }
.tipo.receita { background: var(--entra-tint); color: var(--entra); }
.sel { font: inherit; font-size: 0.8125rem; padding: 5px 8px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface); color: var(--ink); min-width: 170px; max-width: 100%; }
.sug { display: block; margin-top: 3px; }

.novo { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1.3fr) auto; gap: 12px; align-items: end; }
.novo .dica { grid-column: 1 / -1; margin: 0; }
@media (max-width: 700px) { .novo { grid-template-columns: 1fr; } }
.busca { font: inherit; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--surface); color: var(--ink); }

.grupos { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: 12px; align-items: start; }
.grupo { padding: 14px 16px; display: grid; gap: 10px; }
.g-topo { display: flex; align-items: center; gap: 8px; }
.g-topo small { margin-left: auto; }
.chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.chips li { display: inline-flex; align-items: center; gap: 4px; padding: 3px 4px 3px 10px; border-radius: 99px; background: var(--surface-3); font-size: 0.8125rem; }
.chips button { border: 0; background: transparent; color: var(--ink-3); cursor: pointer; font-size: 1rem; line-height: 1; padding: 0 4px; border-radius: 50%; }
.chips button:hover { color: var(--sai); }

.fundo { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.45); display: grid; place-items: center; z-index: 50; padding: 16px; }
.modal { width: min(480px, 100%); display: grid; gap: 14px; box-shadow: var(--sombra-flutuante); }
.modal h2 { margin: 0; }
.modal p { margin: 0; }
.exemplos { margin: 0; padding-left: 18px; }
</style>
