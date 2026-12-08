<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { api, type PluggyConta, type PluggyStatus, type PluggyTransacao, type ResumoSync } from '../../../core/api';
import { avisar, avisarMudanca, cadastros, sessao } from '../../../core/store';
import { dataBR, dataCurta, dinheiro, hoje } from '../../../core/format';
import Modal from '../../../ui/Modal.vue';

const st = ref<PluggyStatus | null>(null);
const admin = computed(() => sessao.eu?.papel === 'admin');
const diario = ref<PluggyTransacao[]>([]);
const novoItem = ref('');
const ocupado = ref(false);
const resumo = ref<ResumoSync | null>(null);

async function carregar() {
  st.value = await api.get<PluggyStatus>('/pluggy');
  diario.value = st.value.itens.length ? await api.get<PluggyTransacao[]>('/pluggy/transacoes?limit=60') : [];
}
carregar().catch((e) => avisar((e as Error).message, 'erro'));

async function adicionar() {
  ocupado.value = true;
  try {
    await api.post('/pluggy/itens', { item_id: novoItem.value.trim() });
    novoItem.value = '';
    avisar('Conexão adicionada. Agora vincule as contas abaixo.');
    await carregar();
  } catch (e) { avisar((e as Error).message, 'erro'); } finally { ocupado.value = false; }
}

async function remover(id: string, nome: string | null) {
  if (!confirm(`Remover a conexão ${nome ?? ''} do Vida? Os lançamentos já importados continuam.`)) return;
  await api.del(`/pluggy/itens/${id}`);
  await carregar();
}

async function sincronizar() {
  ocupado.value = true;
  try {
    resumo.value = await api.post<ResumoSync>('/pluggy/sincronizar');
    avisarMudanca();
    await carregar();
  } catch (e) { avisar((e as Error).message, 'erro'); } finally { ocupado.value = false; }
}

// ------------------------------------------------------------- vínculo
const trintaDias = (() => { const d = new Date(hoje() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 30); return d.toISOString().slice(0, 10); })();
const vinc = reactive<{ aberto: boolean; pc: PluggyConta | null; destino: string; importar_desde: string; dia_fechamento: number | null; dia_vencimento: number | null; erro: string }>({
  aberto: false, pc: null, destino: '', importar_desde: trintaDias, dia_fechamento: null, dia_vencimento: null, erro: '',
});
function abrirVinculo(pc: PluggyConta) {
  if (!admin.value) return avisar('Só o administrador da casa vincula contas do banco', 'erro');
  Object.assign(vinc, {
    aberto: true, pc, destino: pc.conta_id ?? pc.cartao_id ?? 'criar', importar_desde: pc.importar_desde ?? trintaDias,
    dia_fechamento: null, dia_vencimento: null, erro: '',
  });
}
const opcoes = computed(() => (vinc.pc?.tipo === 'CREDIT' ? cadastros.cartoes : cadastros.contas));
async function salvarVinculo() {
  const pc = vinc.pc!;
  const body: Record<string, unknown> = { importar_desde: vinc.importar_desde };
  if (vinc.destino === 'criar') {
    body.criar = true;
    if (vinc.dia_fechamento) body.dia_fechamento = vinc.dia_fechamento;
    if (vinc.dia_vencimento) body.dia_vencimento = vinc.dia_vencimento;
  } else body[pc.tipo === 'CREDIT' ? 'cartao_id' : 'conta_id'] = vinc.destino;
  try {
    await api.put(`/pluggy/contas/${pc.id}`, body);
    vinc.aberto = false;
    avisarMudanca();
    await carregar();
    avisar('Vinculada. Use "Atualizar agora" para trazer as transações.');
  } catch (e) { vinc.erro = (e as Error).message; }
}
async function desvincular(pc: PluggyConta) {
  if (!confirm(`Parar de importar "${pc.nome}"? O que já veio continua no extrato.`)) return;
  await api.put(`/pluggy/contas/${pc.id}`, { desvincular: true });
  avisarMudanca();
  await carregar();
}

const RESULTADOS: Record<string, string> = {
  importada: 'Novo lançamento', conciliada: 'Conferido', pagamento_fatura: 'Pagou fatura', ignorada: 'Ignorado',
};
const quando = (s: string | null) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca');
</script>

<template>
  <div class="pagina">
    <header class="cabecalho">
      <div>
        <h1>Bancos conectados</h1>
        <p>Pelo Meu Pluggy (Open Finance), o Vida busca as transações das contas e cartões da casa todo dia.</p>
      </div>
      <button v-if="st?.itens.length" class="btn primario" :disabled="ocupado" @click="sincronizar">
        {{ ocupado ? 'Atualizando…' : 'Atualizar agora' }}
      </button>
    </header>

    <div v-if="st?.avisos?.length" class="painel recheado avisos-config" role="status">
      <b>Configuração do servidor</b>
      <ul><li v-for="a in st.avisos" :key="a">{{ a }}</li></ul>
      <p class="miudo suave">Corrija em Render → Environment e faça um novo deploy. O resto do Vida funciona normalmente.</p>
    </div>

    <div v-if="st && !st.configurado" class="painel recheado">
      <h2>Integração desligada no servidor</h2>
      <p>Configure <code>PLUGGY_CLIENT_ID</code> e <code>PLUGGY_CLIENT_SECRET</code> na API (Render → Environment) e reinicie.
        Veja o passo a passo no README, seção "Meu Pluggy".</p>
    </div>

    <template v-else-if="st">
      <div v-if="resumo" class="painel recheado resumo">
        <b>Última atualização:</b>
        {{ resumo.novas }} transações novas · {{ resumo.importadas }} viraram lançamentos · {{ resumo.conciliadas }} conferidas com o que você lançou ·
        {{ resumo.pagamentos_fatura }} pagamentos de fatura · {{ resumo.ignoradas }} ignoradas
        <template v-if="resumo.completa"> · reprocessado tudo: {{ resumo.reprocessadas }} recuperadas, {{ resumo.atualizadas }} lançamentos atualizados</template>
        <ul v-if="resumo.erros.length" class="erros"><li v-for="e in resumo.erros" :key="e">{{ e }}</li></ul>
      </div>

      <section v-for="it in st.itens" :key="it.id" class="secao">
        <header>
          <h3>{{ it.nome ?? 'Conexão' }}</h3>
          <button v-if="admin" class="btn link perigo" @click="remover(it.id, it.nome)">Remover</button>
        </header>
        <p class="miudo suave">
          Última carga: {{ quando(it.ultimo_sync_em) }} · situação na Pluggy: {{ it.status ?? '—' }}
          <template v-if="it.consentimento_ate"> · consentimento até {{ dataBR(it.consentimento_ate.slice(0, 10)) }}</template>
        </p>
        <p v-if="it.ultimo_erro" class="erro-form">{{ it.ultimo_erro }}</p>
        <ul class="lista painel">
          <li v-for="pc in it.contas" :key="pc.id" class="clicavel" @click="abrirVinculo(pc)">
            <span class="pin" :style="{ background: pc.conta_id || pc.cartao_id ? 'var(--entra)' : 'var(--ink-3)' }" />
            <div style="min-width: 0">
              <div class="titulo">{{ pc.nome }}<template v-if="pc.numero"> · {{ pc.numero }}</template></div>
              <div class="meta">
                <template v-if="pc.conta_id || pc.cartao_id">
                  → {{ pc.conta_nome ?? pc.cartao_nome }} · desde {{ dataCurta(pc.importar_desde) }} · {{ pc.qtd_transacoes }} transações
                  <button v-if="admin" class="btn link perigo" @click.stop="desvincular(pc)">desvincular</button>
                </template>
                <template v-else>Não importada. Toque para vincular a {{ pc.tipo === 'CREDIT' ? 'um cartão' : 'uma conta' }} do Vida.</template>
              </div>
            </div>
            <div class="valor">
              <div>{{ pc.saldo_centavos == null ? '—' : dinheiro(pc.saldo_centavos) }}</div>
              <div class="miudo suave">{{ pc.tipo === 'CREDIT' ? 'fatura aberta' : 'saldo no banco' }}</div>
            </div>
          </li>
        </ul>
      </section>

      <div v-if="admin" class="painel recheado">
        <h2>{{ st.itens.length ? 'Conectar outro banco' : 'Conectar o primeiro banco' }}</h2>
        <ol class="passos">
          <li>Em <a href="https://meu.pluggy.ai" target="_blank" rel="noopener">meu.pluggy.ai</a>, conecte seus bancos (autoriza pelo app do banco).</li>
          <li>Em <a href="https://dashboard.pluggy.ai" target="_blank" rel="noopener">dashboard.pluggy.ai</a>, na sua aplicação → <b>Demo</b> → <b>Connect Account</b>, escolha <b>MeuPluggy</b> e entre com a mesma conta.</li>
          <li>Em "Connected Items", copie o <b>ID do item</b> de cada banco e cole aqui.</li>
        </ol>
        <form class="adicionar" @submit.prevent="adicionar">
          <label class="campo"><span>ID do item</span><input v-model="novoItem" required minlength="8" placeholder="ex.: 3b8f1c2e-…" /></label>
          <button class="btn primario" :disabled="ocupado">Adicionar</button>
        </form>
      </div>

      <section v-if="diario.length" class="secao">
        <header><h3>O que veio do banco</h3></header>
        <ul class="lista painel">
          <li v-for="d in diario" :key="d.id">
            <span class="pin" />
            <div style="min-width: 0">
              <div class="titulo">{{ d.descricao }}</div>
              <div class="meta">{{ dataCurta(d.data) }} · {{ d.conta_banco }} · {{ RESULTADOS[d.resultado] }}<template v-if="d.motivo"> — {{ d.motivo }}</template></div>
            </div>
            <div :class="['valor', d.valor_centavos > 0 ? 'entra' : '']">{{ dinheiro(d.valor_centavos) }}</div>
          </li>
        </ul>
      </section>
    </template>

    <Modal v-if="vinc.aberto && vinc.pc" :titulo="`Importar ${vinc.pc.nome}`" @fechar="vinc.aberto = false">
      <form class="form" @submit.prevent="salvarVinculo">
        <label class="campo"><span>{{ vinc.pc.tipo === 'CREDIT' ? 'Cartão no Vida' : 'Conta no Vida' }}</span>
          <select v-model="vinc.destino">
            <option value="criar">Criar {{ vinc.pc.tipo === 'CREDIT' ? 'um cartão novo' : 'uma conta nova' }} com os dados do banco</option>
            <option v-for="o in opcoes" :key="o.id" :value="o.id">{{ o.nome }}</option>
          </select>
          <small>Se você já lança essa conta à mão, escolha ela: o Vida confere cada transação do banco com o que você lançou e não duplica.</small>
        </label>
        <div v-if="vinc.destino === 'criar' && vinc.pc.tipo === 'CREDIT'" class="linha">
          <label class="campo"><span>Dia do fechamento</span><input v-model.number="vinc.dia_fechamento" type="number" min="1" max="31" /></label>
          <label class="campo"><span>Dia do vencimento</span><input v-model.number="vinc.dia_vencimento" type="number" min="1" max="31" /></label>
        </div>
        <label class="campo"><span>Importar a partir de</span><input v-model="vinc.importar_desde" type="date" required />
          <small>O banco guarda até 12 meses. Antes dessa data, nada é importado.</small></label>
        <p v-if="vinc.erro" class="erro-form">{{ vinc.erro }}</p>
        <div class="acoes"><button class="btn primario" type="submit">Salvar</button></div>
      </form>
    </Modal>
  </div>
</template>

<style scoped>
.avisos-config { border-color: var(--previsto); background: var(--previsto-tint); display: grid; gap: 6px; }
.avisos-config ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.passos { margin: 8px 0 16px; padding-left: 20px; display: grid; gap: 6px; color: var(--ink-2); }
.adicionar { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; }
.adicionar .campo { flex: 1 1 260px; }
.resumo { line-height: 1.6; }
.erros { margin: 8px 0 0; padding-left: 18px; color: var(--sai); }
.secao > header { display: flex; justify-content: space-between; align-items: center; }
.entra { color: var(--entra); }
code { font-size: 0.85em; background: var(--surface-3); padding: 1px 5px; border-radius: 4px; }
</style>
