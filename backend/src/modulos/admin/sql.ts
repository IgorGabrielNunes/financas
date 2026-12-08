// Console SQL do administrador: regras puras (testadas) para preparar o comando antes de rodar.
//
// O console controla a transação sozinho (BEGIN READ ONLY / READ WRITE … COMMIT ou ROLLBACK). Por isso:
//   - linhas que são só "begin;" / "commit;" (comuns em scripts colados) são removidas e o usuário é avisado;
//   - qualquer outro controle de transação no meio do texto é recusado: um COMMIT no meio encerraria a
//     transação do console e o resto rodaria fora dela (e fora do modo leitura);
//   - no modo leitura, comandos que tentam trocar o modo da transação/sessão são recusados.

export type Preparo = { sql: string; removidos: string[]; erro: string | null };

const LINHA_CONTROLE = /^\s*(begin(\s+(transaction|work))?|start\s+transaction|commit(\s+(transaction|work))?|end(\s+(transaction|work))?)\s*;?\s*$/i;

/** Tira comentários e textos entre aspas/dólares, só para as verificações (o que roda é o original). */
function semTextos(sql: string) {
  return sql
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ' ')  // corpos $$ ... $$ / $tag$ ... $tag$
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

export function prepararSql(original: string, modo: 'leitura' | 'escrita'): Preparo {
  const removidos: string[] = [];
  const linhas = original.split(/\r?\n/).filter((l) => {
    if (LINHA_CONTROLE.test(l)) { removidos.push(l.trim()); return false; }
    return true;
  });
  const sql = linhas.join('\n').trim();
  if (!sql) return { sql, removidos, erro: 'Nada para executar.' };

  const limpo = semTextos(sql).replace(/\bon\s+commit\s+(drop|delete\s+rows|preserve\s+rows)\b/gi, ' ');
  // controle de transação no início de algum comando (depois de ";" ou no começo do texto)
  const controle = /(^|;)\s*(begin|commit|rollback|abort|end|start\s+transaction|savepoint|release|prepare\s+transaction|commit\s+prepared|rollback\s+prepared)\b/i;
  if (controle.test(limpo)) {
    return { sql, removidos, erro: 'Tire BEGIN/COMMIT/ROLLBACK/SAVEPOINT do meio do comando: o console já roda tudo numa transação só.' };
  }
  if (modo === 'leitura' && /\b(set|reset)\s+(session\s+characteristics|transaction|default_transaction_read_only|transaction_read_only|role|session\s+authorization)\b|\bset_config\s*\(/i.test(limpo)) {
    return { sql, removidos, erro: 'No modo leitura não dá para trocar o modo da transação ou da sessão.' };
  }
  return { sql, removidos, erro: null };
}

/** Resultado de um comando, pronto para JSON (com limite de linhas). */
export function formatarResultado(r: { command?: string; rowCount?: number | null; fields?: { name: string }[]; rows?: unknown[] }, maxLinhas: number) {
  const rows = r.rows ?? [];
  return {
    comando: r.command ?? null,
    linhas_afetadas: r.rowCount ?? null,
    colunas: (r.fields ?? []).map((f) => f.name),
    linhas: rows.slice(0, maxLinhas),
    total_linhas: rows.length,
    truncado: rows.length > maxLinhas,
  };
}
