import 'dotenv/config';
import { z } from 'zod';

// "VAR=" no .env chega como string vazia: trata como ausente.
const opcional = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' ? undefined : v), s.optional());

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  // true = TLS com verificação de certificado (Neon, Supabase: CA pública); no-verify = TLS sem verificar (último recurso)
  DATABASE_SSL: z.enum(['true', 'false', 'no-verify']).default('false'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa de pelo menos 32 caracteres'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  PUBLIC_API_URL: z.string().default('http://localhost:3333'),
  PORT: z.coerce.number().default(3333),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./uploads'),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  // avisos (opcionais): robô do Telegram e gatilho externo do disparo
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),     // sem @, ex.: VidaIgorBot
  TELEGRAM_WEBHOOK_SECRET: z.string().min(16).optional(),
  AVISOS_TOKEN: z.string().min(24).optional(),      // Bearer do POST /interno/avisos/disparar
  // e-mail (opcional): Brevo, plano grátis; o remetente precisa estar verificado no Brevo
  BREVO_API_KEY: z.string().optional(),
  EMAIL_REMETENTE: z.string().email().optional(),
  EMAIL_REMETENTE_NOME: z.string().default('Vida'),
  APP_URL: z.string().url().optional(),             // link "Abrir o Vida" nos e-mails (ex.: https://vida.vercel.app)
  // Meu Pluggy / Open Finance (opcional). Sem as duas chaves a integração fica desligada e finanças segue 100% manual.
  // Validadas à parte (abaixo): valor errado aqui desliga só a integração, nunca derruba a API.
  PLUGGY_CLIENT_ID: opcional(z.string()),
  PLUGGY_CLIENT_SECRET: opcional(z.string()),
  PLUGGY_API_URL: opcional(z.string()),
  // Bearer do POST /interno/pluggy/sincronizar (carga diária disparada pelo GitHub Actions)
  PLUGGY_CRON_TOKEN: opcional(z.string()),
  // Console SQL (Conta → Console SQL): e-mails separados por vírgula. Vazio = console desligado para todos.
  ADMIN_SQL_EMAILS: opcional(z.string()),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Variáveis de ambiente inválidas:', parsed.error.issues);
  process.exit(1);
}
export const env = parsed.data;

if (env.STORAGE_DRIVER === 's3' && !(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY)) {
  console.error('STORAGE_DRIVER=s3 exige S3_BUCKET, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY');
  process.exit(1);
}

/**
 * Confere as variáveis do Meu Pluggy sem derrubar a API: o que estiver errado desliga só a parte afetada
 * e vira aviso (log na subida + tela Bancos conectados). Os avisos nunca trazem os valores.
 */
export function conferirPluggy(e: { PLUGGY_CLIENT_ID?: string; PLUGGY_CLIENT_SECRET?: string; PLUGGY_API_URL?: string; PLUGGY_CRON_TOKEN?: string }) {
  const avisos: string[] = [];
  const id = e.PLUGGY_CLIENT_ID?.trim(), secret = e.PLUGGY_CLIENT_SECRET?.trim();
  let apiUrl = e.PLUGGY_API_URL?.trim().replace(/\/+$/, '') || 'https://api.pluggy.ai';
  let ativo = !!(id && secret);
  if (!!id !== !!secret) {
    avisos.push(`Falta ${id ? 'PLUGGY_CLIENT_SECRET' : 'PLUGGY_CLIENT_ID'} no servidor: integração desligada.`);
  }
  if (!/^https?:\/\/[^\s/]+/.test(apiUrl)) {
    avisos.push('PLUGGY_API_URL não é um endereço http(s) válido: integração desligada.');
    apiUrl = 'https://api.pluggy.ai';
    ativo = false;
  }
  let cron = e.PLUGGY_CRON_TOKEN?.trim() || undefined;
  if (cron && cron.length < 24) {
    avisos.push(`PLUGGY_CRON_TOKEN tem ${cron.length} caracteres (mínimo 24): a carga diária automática está desligada. A carga ao abrir o painel e o botão "Atualizar do banco" seguem funcionando.`);
    cron = undefined;
  }
  if (ativo && !cron && !avisos.some((a) => a.startsWith('PLUGGY_CRON_TOKEN'))) {
    avisos.push('PLUGGY_CRON_TOKEN não configurado: sem carga diária automática (a carga ao abrir o painel segue funcionando).');
  }
  return { ativo, apiUrl, cronToken: cron, avisos };
}

const pluggy = conferirPluggy(env);
env.PLUGGY_API_URL = pluggy.apiUrl;
env.PLUGGY_CRON_TOKEN = pluggy.cronToken;
export const pluggyAtivo = pluggy.ativo;
export const pluggyAvisos = pluggy.avisos;
for (const a of pluggy.avisos) console.warn(`[pluggy] ${a}`);

/** E-mails liberados no console SQL (minúsculos). Ser admin da casa não basta: precisa estar aqui. */
export const emailsConsoleSql = () =>
  new Set((process.env.ADMIN_SQL_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
