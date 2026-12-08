<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../core/api';
import { sessao } from '../../core/store';

type Resultado = { comando: string | null; linhas_afetadas: number | null; colunas: string[]; linhas: Record<string, unknown>[]; total_linhas: number; truncado: boolean };
type Resposta = { modo: string; gravado: boolean; duracao_ms: number; removidos: string[]; resultados: Resultado[] };
type Historico = { id: string; email: string; modo: string; sql: string; ok: boolean; linhas: number | null; erro: string | null; duracao_ms: number | null; created_at: string };

const router = useRouter();
const sql = ref('');
const escrita = ref(false);
const rodando = ref(false);
const resp = ref<Resposta | null>(null);
const erro = ref<{ msg: string; removidos?: string[] } | null>(null);
const simulado = ref<string | null>(null); // SQL exato que foi simulado com sucesso
const confirmacao = ref('');
const historico = ref<Historico[]>([]);
const verHistorico = ref(false);

onMounted(async () => {
  if (sessao.eu && !sessao.eu.console_sql) return router.replace('/conta');
  await carregarHistorico();
});
async function carregarHistorico() {
  try { historico.value = await api.get<Historico[]>('/admin/sql/historico'); } catch { /* sem acesso */ }
}

// mudou o texto ou o modo: a simulação anterior não vale mais
watch([sql, escrita], () => { simulado.value = null; confirmacao.value = ''; });

async function rodar(modo: 'leitura' | 'simular' | 'executar') {
  if (!sql.value.trim() || rodando.value) return;
  rodando.value = true;
  erro.value = null;
  try {
    const body: Record<string, unknown> = { sql: sql.value, modo };
    if (modo === 'executar') body.confirmacao = confirmacao.value;
    resp.value = await api.post<Resposta>('/admin/sql', body);
    if (modo === 'simular') simulado.value = sql.value;
    if (modo === 'executar') { simulado.value = null; confirmacao.value = ''; }
  } catch (e: any) {
    resp.value = null;
    erro.value = { msg: e?.message ?? 'Erro', removidos: e?.dados?.removidos };
  } finally {
    rodando.value = false;
    carregarHistorico();
  }
}
const podeExecutar = computed(() => escrita.value && simulado.value === sql.value && confirmacao.value === 'EXECUTAR');

function atalho(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); rodar(escrita.value ? 'simular' : 'leitura'); }
}
const celula = (v: unknown) => (v === null || v === undefined ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const quando = (d: string) => new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
const MODOS: Record<string, string> = { leitura: 'leitura', simulacao: 'simulação', escrita: 'GRAVOU' };
</script>

<template>
  <div class="pagina">
    <header class="cabecalho">
      <div>
        <h1>Console SQL</h1>
        <p class="suave">Roda direto no banco de <b>produção</b>. Tudo fica registrado no histórico.</p>
      </div>
      <div class="segmentado" role="group" aria-label="Modo">
        <button :aria-pressed="!escrita" @click="escrita = false">Leitura</button>
        <button :aria-pressed="escrita" class="perigo" @click="escrita = true">Escrita</button>
      </div>
    </header>

    <p v-if="escrita" class="painel aviso">
      <b>Modo escrita.</b> Primeiro <b>simule</b>: o comando roda de verdade e é desfeito no fim, mostrando quantas linhas mudariam.
      Para gravar, digite <code>EXECUTAR</code> e confirme. Não dá para desfazer depois.
    </p>

    <section class="painel editor">
      <textarea v-model="sql" spellcheck="false" rows="10" placeholder="select * from casas limit 10;" @keydown="atalho" />
      <div class="barra">
        <span class="miudo suave">Ctrl+Enter {{ escrita ? 'simula' : 'roda' }} · limite de 15 s e 500 linhas por resultado · begin/commit em linha própria são ignorados</span>
        <div class="acoes">
          <button v-if="!escrita" class="btn primario" :disabled="rodando || !sql.trim()" @click="rodar('leitura')">{{ rodando ? 'Rodando…' : 'Rodar (leitura)' }}</button>
          <template v-else>
            <button class="btn" :disabled="rodando || !sql.trim()" @click="rodar('simular')">{{ rodando ? 'Rodando…' : 'Simular' }}</button>
            <input v-model="confirmacao" class="confirmar" :disabled="simulado !== sql" placeholder="digite EXECUTAR" aria-label="Confirmação" />
            <button class="btn perigo-btn" :disabled="rodando || !podeExecutar" @click="rodar('executar')">Executar de verdade</button>
          </template>
        </div>
      </div>
      <p v-if="escrita && simulado !== sql && sql.trim()" class="miudo suave dica">Simule este comando para liberar a execução.</p>
    </section>

    <section v-if="erro" class="painel erro-box" role="alert">
      <b>Erro</b>
      <pre>{{ erro.msg }}</pre>
      <p v-if="erro.removidos?.length" class="miudo">Linhas ignoradas: {{ erro.removidos.join(' · ') }}</p>
      <p class="miudo">Nada foi gravado.</p>
    </section>

    <section v-if="resp" class="secao">
      <div class="status" :class="{ gravou: resp.gravado }">
        <b>{{ resp.gravado ? 'Gravado no banco' : resp.modo === 'simular' ? 'Simulação: nada foi gravado' : 'Leitura: nada foi gravado' }}</b>
        <span>{{ resp.duracao_ms }} ms</span>
        <span v-if="resp.removidos.length" class="miudo">ignorados: {{ resp.removidos.join(' · ') }}</span>
      </div>
      <div v-for="(r, i) in resp.resultados" :key="i" class="painel resultado">
        <div class="r-topo">
          <code>{{ r.comando ?? '—' }}</code>
          <span v-if="r.comando !== 'SELECT' && r.linhas_afetadas !== null">{{ r.linhas_afetadas }} {{ r.linhas_afetadas === 1 ? 'linha' : 'linhas' }} {{ resp.gravado ? 'alteradas' : 'seriam alteradas' }}</span>
          <span v-if="r.colunas.length">{{ r.total_linhas }} {{ r.total_linhas === 1 ? 'linha' : 'linhas' }}<template v-if="r.truncado"> (mostrando 500)</template></span>
        </div>
        <div v-if="r.colunas.length" class="tabela-wrap">
          <table class="tabela">
            <thead><tr><th v-for="c in r.colunas" :key="c">{{ c }}</th></tr></thead>
            <tbody>
              <tr v-for="(l, j) in r.linhas" :key="j"><td v-for="c in r.colunas" :key="c" :class="{ nulo: l[c] === null }">{{ celula(l[c]) }}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="secao">
      <button class="btn link" @click="verHistorico = !verHistorico">{{ verHistorico ? 'Esconder' : 'Ver' }} histórico ({{ historico.length }})</button>
      <ul v-if="verHistorico" class="lista painel historico">
        <li v-for="h in historico" :key="h.id" class="clicavel" title="Copiar para o editor" @click="sql = h.sql; escrita = h.modo !== 'leitura'">
          <div>
            <div class="titulo"><code>{{ h.sql.slice(0, 140) }}{{ h.sql.length > 140 ? '…' : '' }}</code></div>
            <div class="meta">{{ quando(h.created_at) }} · {{ h.email }} · <span :class="{ sai: h.modo === 'escrita' }">{{ MODOS[h.modo] }}</span>
              · {{ h.ok ? (h.linhas ? `${h.linhas} linhas` : 'ok') : 'erro: ' + (h.erro ?? '') }}</div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.aviso { padding: 14px 18px; background: var(--sai-tint); border-color: var(--sai); margin: 0; line-height: 1.45; }
.segmentado .perigo[aria-pressed='true'] { color: var(--sai); }
.editor { padding: 0; overflow: hidden; }
.editor textarea {
  width: 100%; border: 0; resize: vertical; min-height: 180px; padding: 16px 18px; background: var(--surface-2); color: var(--ink);
  font: 0.875rem/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; outline: none; box-sizing: border-box;
}
.barra { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border-top: 1px solid var(--line); }
.confirmar { font: inherit; font-size: 0.875rem; padding: 7px 10px; border: 1px solid var(--line-2); border-radius: 10px; width: 150px; background: var(--surface); color: var(--ink); }
.perigo-btn { background: var(--sai); color: #fff; border-color: var(--sai); }
.perigo-btn:disabled { opacity: 0.45; }
.dica { margin: 0; padding: 0 14px 10px; }
.erro-box { padding: 14px 18px; border-color: var(--sai); display: grid; gap: 6px; }
.erro-box pre { margin: 0; white-space: pre-wrap; color: var(--sai); font-size: 0.875rem; }
.erro-box p { margin: 0; }
.status { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; padding: 10px 14px; border-radius: var(--raio-s); background: var(--surface-3); }
.status.gravou { background: var(--sai-tint); color: var(--sai); }
.resultado { overflow: hidden; }
.r-topo { display: flex; gap: 14px; align-items: center; padding: 10px 14px; border-bottom: 1px solid var(--line); font-size: 0.8125rem; color: var(--ink-2); }
.tabela-wrap { overflow: auto; max-height: 480px; }
.tabela { border-collapse: collapse; font: 0.8125rem/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; min-width: 100%; }
.tabela th { position: sticky; top: 0; background: var(--surface-2); text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.tabela td { padding: 6px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; max-width: 420px; overflow: hidden; text-overflow: ellipsis; }
.nulo { color: var(--ink-3); font-style: italic; }
.historico code { font-size: 0.8125rem; }
</style>
