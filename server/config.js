const env = process.env;
const need = k => { if (!env[k]) { console.error(`Setting ${k} is missing in .env`); process.exit(1); } return env[k]; };
const list = v => (v || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
export default {
  port: +(env.PORT || 8080),
  dataDir: env.DATA_DIR || './data',
  url: need('APP_URL').replace(/\/$/, ''),
  secretKey: need('SECRET_KEY'),
  adminEmail: need('ADMIN_EMAIL').toLowerCase().trim(),
  domains: list(need('COMPANY_DOMAINS')),
  // "shareindia.co.in=mail.shareindia.co.in:993, other.com=imap.other.com:993"
  mailServers: Object.fromEntries(list(env.MAIL_SERVERS).map(x => { const [d, h] = x.split('='); const [host, port] = (h || '').split(':'); return [d, { host, port: +(port || 993) }]; })),
  n8nUrl: need('N8N_URL'), n8nToken: need('N8N_TOKEN'),
  n8nTimeoutMs: Math.max(1, +(env.N8N_TIMEOUT_SECONDS || 90)) * 1000,
  pollMinutes: Math.max(1, +(env.POLL_MINUTES || 3)),
  backfillDays: Math.max(0, +(env.BACKFILL_DAYS ?? 30)),
  overdueDays: +(env.OVERDUE_DAYS || 3),
  allowPrivateMailServers: env.ALLOW_PRIVATE_MAIL_SERVERS === 'yes',
};
