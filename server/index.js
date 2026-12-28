import express from 'express'; import path from 'node:path'; import QR from 'qrcode';
import cfg from './config.js';
import { get, all, run, tx, log, backup } from './db.js';
import { seal, open, hashPassword, checkPassword, token, sha, newTotpSecret, checkTotp } from './crypto.js';
import * as K from './cases.js';
import { MailError, findServer, testMailbox, checkBox, checkAll, processQueue, n8n } from './mail.js';

const app = express(), secure = cfg.url.startsWith('https'), COOKIE = secure ? '__Host-session' : 'session', root = path.resolve(import.meta.dirname, '..');
app.disable('x-powered-by'); app.set('trust proxy', 'loopback, uniquelocal');
app.use((q, s, n) => { s.set({ 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}) }); n(); });
app.get('/health', (q, s) => s.send('ok'));
for (const f of ['red-hat-text', 'instrument-sans', 'spline-sans-mono']) app.use('/fonts/' + f, express.static(path.join(root, 'node_modules/@fontsource-variable', f, 'files'), { maxAge: '30d' }));
app.use(express.static(path.join(root, 'public')));

class Bad extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
const hits = new Map(); setInterval(() => { const n = Date.now(); for (const [k, v] of hits) if (v.until < n) hits.delete(k); }, 6e5).unref();
const limit = (k, max, mins) => { const n = Date.now(), h = hits.get(k); if (!h || h.until < n) { hits.set(k, { c: 1, until: n + mins * 6e4 }); return; } if (++h.c > max) throw new Bad(`Too many tries. Wait ${Math.ceil((h.until - n) / 6e4)} minutes and try again.`, 429); };
const str = (v, name, max = 200) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Bad(`Enter ${name}.`); return v.trim(); };
const mailAddr = v => { const e = str(v, 'your email address').toLowerCase(); if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) throw new Bad('Enter a full email address, like name@company.com.'); return e; };
const secret = (v, name) => { if (typeof v !== 'string' || !v || v.length > 200) throw new Bad(`Enter ${name}.`); return v; };
const newPassword = (v, mailPw) => { secret(v, 'a login password'); if (v.length < 10) throw new Bad('The login password needs at least 10 characters.'); if (v === mailPw) throw new Bad('Use a login password that is different from your mail password.'); return v; };
const session = (s, u, full) => { const t = token(), life = full ? 12 * 36e5 : 9e5; run('INSERT INTO sessions VALUES(?,?,?,?)', sha(t), u.id, full ? 1 : 0, Date.now() + life); s.cookie(COOKIE, t, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: life }); if (full) run('UPDATE users SET last_login=? WHERE id=?', Date.now(), u.id); };

const api = express.Router(); app.use('/api', api);
api.use(express.json({ limit: '50kb' }), (q, s, n) => {
  s.set('Cache-Control', 'no-store');
  if (q.method !== 'GET' && q.get('x-app') !== '1') throw new Bad('Request blocked.', 403); // other websites cannot send this header
  q.body ||= {};
  const t = (q.headers.cookie || '').split('; ').find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  if (t) { q.sid = sha(t); q.user = get("SELECT u.*, s.full FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires>? AND u.status='active'", q.sid, Date.now()); }
  n();
});
const login = (q, s, n) => { if (!q.user?.full) throw new Bad('Log in first.', 401); n(); };
const admin = (q, s, n) => { if (q.user?.role !== 'admin') throw new Bad('Only an admin can do this.', 403); n(); };
const need2fa = u => u.role === 'admin' || u.totp_on;

api.get('/me', (q, s) => s.json({ user: q.user ? { name: q.user.name, email: q.user.email, role: q.user.role, full: !!q.user.full, totp: !!q.user.totp_on } : null, domains: cfg.domains, days: cfg.overdueDays, backfill: cfg.backfillDays, stages: Object.fromEntries(Object.entries(K.STAGE).map(([k, v]) => [k, v[0]])) }));
api.post('/signup', async (q, s) => {
  const name = str(q.body.name, 'your name', 80), email = mailAddr(q.body.email), mp = secret(q.body.mailPassword, 'your mail password'), pw = newPassword(q.body.password, mp);
  if (!cfg.domains.includes(email.split('@')[1])) throw new Bad(`Sign up with your company email address (${cfg.domains.join(', ')}).`);
  if (q.body.agree !== true) throw new Bad('Tick the box to allow the app to read this mailbox.');
  limit('box:' + email, 5, 60); limit('ip:' + q.ip, 20, 60);
  const srv = await findServer(email); await testMailbox({ email, password: mp, ...srv }); // proves the person can open this mailbox
  if (get('SELECT 1 FROM users WHERE email=?', email)) throw new Bad('This email already has an account. Log in instead.');
  if (get('SELECT 1 FROM mailboxes WHERE email=?', email)) throw new Bad('This mailbox is already connected by another user.');
  const first = email === cfg.adminEmail, h = await hashPassword(pw);
  const id = tx(() => { const u = run('INSERT INTO users(name,email,pw,role,status,created_at) VALUES(?,?,?,?,?,?)', name, email, h, first ? 'admin' : 'user', first ? 'active' : 'pending', Date.now()).lastInsertRowid;
    return run('INSERT INTO mailboxes(user_id,email,host,port,password,created_at) VALUES(?,?,?,?,?,?)', u, email, srv.host, srv.port, seal(mp, 'mailbox:' + email), Date.now()).lastInsertRowid; });
  log(name, 'Signed up', email); if (first) checkBox(id).then(processQueue);
  s.json({ active: first });
});
api.post('/login', async (q, s) => {
  const email = mailAddr(q.body.email), pw = secret(q.body.password, 'your login password');
  limit('login:' + email, 8, 15); limit('loginip:' + q.ip, 40, 15);
  const u = get('SELECT * FROM users WHERE email=?', email);
  if (!await checkPassword(pw, u?.pw)) throw new Bad('Email or login password is wrong.', 401);
  if (u.status === 'pending') { hits.delete('login:' + email); return s.json({ next: 'wait', name: u.name, email, at: u.created_at }); }
  if (u.status !== 'active') throw new Bad('Your account is turned off. Ask an admin.', 403);
  hits.delete('login:' + email); const two = need2fa(u); session(s, u, !two); s.json({ next: two ? (u.totp_on ? 'code' : 'setup') : 'done' });
});
api.post('/totp/setup', async (q, s) => { const u = q.user; if (!u || u.totp_on) throw new Bad('Log in first.', 401);
  const k = u.totp ? open(u.totp, 'totp:' + u.id) : newTotpSecret(); if (!u.totp) run('UPDATE users SET totp=? WHERE id=?', seal(k, 'totp:' + u.id), u.id);
  s.json({ key: k, qr: await QR.toDataURL(`otpauth://totp/Endorsements:${encodeURIComponent(u.email)}?secret=${k}&issuer=Endorsements`, { margin: 1, width: 220 }) }); });
api.post('/totp', (q, s) => { const u = q.user; if (!u?.totp) throw new Bad('Log in first.', 401); limit('totp:' + u.id, 6, 15);
  const step = checkTotp(open(u.totp, 'totp:' + u.id), String(q.body.code || '').replace(/\s/g, ''), u.totp_step); if (!step) throw new Bad('This code is wrong or already used. Wait for the next one.');
  run('UPDATE users SET totp_on=1,totp_step=? WHERE id=?', step, u.id); hits.delete('totp:' + u.id); run('DELETE FROM sessions WHERE id=?', q.sid); session(s, u, true); if (!u.totp_on) log(u.name, 'Turned on two-step login'); s.json({}); });
api.post('/logout', (q, s) => { if (q.sid) run('DELETE FROM sessions WHERE id=?', q.sid); s.clearCookie(COOKIE, { path: '/', secure, httpOnly: true, sameSite: 'strict' }); s.json({}); });
// Forgot login password: opening the mailbox again proves who you are
api.post('/forgot', async (q, s) => {
  const email = mailAddr(q.body.email), mp = secret(q.body.mailPassword, 'your mail password'), pw = newPassword(q.body.password, mp);
  limit('box:' + email, 5, 60); limit('ip:' + q.ip, 20, 60);
  const u = get('SELECT * FROM users WHERE email=?', email), srv = await findServer(email); await testMailbox({ email, password: mp, ...srv });
  if (!u) throw new Bad('There is no account for this email. Sign up first.');
  run('UPDATE users SET pw=? WHERE id=?', await hashPassword(pw), u.id); run('DELETE FROM sessions WHERE user_id=?', u.id); log(u.name, 'Reset login password'); s.json({});
});
api.post('/password', login, async (q, s) => { limit('pw:' + q.user.id, 6, 15); if (!await checkPassword(secret(q.body.old, 'your current login password'), q.user.pw)) throw new Bad('The current login password is wrong.');
  run('UPDATE users SET pw=? WHERE id=?', await hashPassword(newPassword(q.body.password)), q.user.id); run('DELETE FROM sessions WHERE user_id=? AND id<>?', q.user.id, q.sid); log(q.user.name, 'Changed login password'); s.json({}); });

// Cases
const caseOf = (q, id) => { const c = K.allCases().get(id), ok = K.visibleIds(q.user); if (!c || (ok && !ok.has(id))) throw new Bad('Case not found.', 404); return c; };
api.get('/cases', login, (q, s) => s.json(K.listFor(q.user)));
api.get('/activity', login, (q, s) => s.json({ items: K.recent(q.user), pending: q.user.role === 'admin' ? get("SELECT count(*) n FROM users WHERE status='pending'").n : 0, failed: q.user.role === 'admin' ? get('SELECT count(*) n FROM queue WHERE tries>=6').n : 0, n8n: q.user.role === 'admin' && n8n.ok === false ? n8n.error : '' }));
api.post('/cases', login, (q, s) => { const b = q.body, opt = (k, n) => typeof b[k] === 'string' ? b[k].trim().slice(0, n) : '';
  const d = { client: str(b.client, 'the client name', 120), subject: str(b.subject, 'a subject', 250), type: opt('type', 40), insurer: opt('insurer', 80), policy: opt('policy', 60).toUpperCase(), email: b.email ? mailAddr(b.email) : '', note: opt('note', 200) };
  if (d.type && !['Addition', 'Deletion', 'Addition + Deletion', 'Correction'].includes(d.type)) throw new Bad('Choose a type from the list.');
  const id = K.addManual(d, q.user); log(q.user.name, 'Added case by hand', id); s.json({ id }); });
api.get('/cases/:id', login, (q, s) => { caseOf(q, q.params.id); s.json({ ...K.listFor(q.user).find(c => c.id === q.params.id), history: K.historyOf(q.params.id) }); });
api.patch('/cases/:id', login, (q, s) => {
  const c = caseOf(q, q.params.id), names = { type: 'type', policy: 'policy number', client: 'client', insurer: 'insurer' };
  if (q.body.stage !== undefined && !Object.hasOwn(K.STAGE, q.body.stage)) throw new Bad('Choose a stage from the list.');
  if (q.body.stage && q.body.stage !== c.stage) K.note(c.id, q.user.name, 'stage', q.body.stage);
  for (const k in names) if (typeof q.body[k] === 'string') { const v = q.body[k].trim().slice(0, 120); if (v !== c[k]) { K.fix(c.id, k, v); K.note(c.id, q.user.name, 'change', `Changed ${names[k]} from "${c[k] || 'blank'}" to "${v || 'blank'}"`); } }
  s.json({}); });
api.post('/cases/:id/notes', login, (q, s) => { K.note(caseOf(q, q.params.id).id, q.user.name, 'note', str(q.body.text, 'a note', 2000)); s.json({}); });
api.post('/cases/:id/checked', login, (q, s) => { const c = caseOf(q, q.params.id); if (c.check) K.note(c.id, q.user.name, 'checked', `Checked: ${c.check}`); s.json({}); });
api.post('/cases/:id/merge', login, (q, s) => { const a = caseOf(q, q.params.id), b = caseOf(q, str(q.body.into, 'the case ID').toUpperCase()); if (a.id === b.id) throw new Bad('Choose a different case.'); K.merge(a.id, b.id, q.user.name); log(q.user.name, 'Merged case', `${a.id} into ${b.id}`); s.json({ id: b.id }); });
api.post('/cases/:id/split', login, (q, s) => { const c = caseOf(q, q.params.id), m = c.items.filter(i => i.m); if (m.length < 2 || !m.some(i => i.m.message_id === q.body.mail)) throw new Bad('This mail cannot be moved.'); const id = K.split(q.body.mail, q.user.name); log(q.user.name, 'Moved mail to new case', `${c.id} to ${id}`); s.json({ id }); });

// Mailboxes
const pub = 'b.id,b.email,b.host,b.port,b.status,b.error,b.last_check';
const boxOf = q => { const b = get('SELECT * FROM mailboxes WHERE id=? AND user_id=?', +q.params.id || 0, q.user.id); if (!b) throw new Bad('Mailbox not found.', 404); return b; };
api.get('/mailboxes', login, (q, s) => s.json(all(`SELECT ${pub} FROM mailboxes b WHERE user_id=? ORDER BY id`, q.user.id)));
api.post('/mailboxes', login, async (q, s) => { const email = mailAddr(q.body.email), p = secret(q.body.mailPassword, 'the mail password'); limit('box:' + email, 5, 60); limit('add:' + q.user.id, 20, 60);
  if (q.body.agree !== true) throw new Bad('Tick the box to allow the app to read this mailbox.');
  const srv = await findServer(email, q.body.host, q.body.port); await testMailbox({ email, password: p, ...srv });
  if (get('SELECT 1 FROM mailboxes WHERE email=?', email)) throw new Bad('This mailbox is already connected.');
  const id = run('INSERT INTO mailboxes(user_id,email,host,port,password,created_at) VALUES(?,?,?,?,?,?)', q.user.id, email, srv.host, srv.port, seal(p, 'mailbox:' + email), Date.now()).lastInsertRowid; log(q.user.name, 'Connected mailbox', email); checkBox(id).then(processQueue); s.json({}); });
api.post('/mailboxes/:id/reconnect', login, async (q, s) => { const b = boxOf(q), p = secret(q.body.mailPassword, 'the mail password'); limit('box:' + b.email, 5, 60); await testMailbox({ ...b, password: p });
  run("UPDATE mailboxes SET password=?,status='ok',error='' WHERE id=?", seal(p, 'mailbox:' + b.email), b.id); log(q.user.name, 'Reconnected mailbox', b.email); checkBox(b.id).then(processQueue); s.json({}); });
api.post('/mailboxes/:id/pause', login, (q, s) => { const b = boxOf(q); if (['ok', 'error'].includes(b.status)) run("UPDATE mailboxes SET status='paused',error='' WHERE id=?", b.id); log(q.user.name, 'Paused mailbox', b.email); s.json({}); });
api.post('/mailboxes/:id/resume', login, (q, s) => { const b = boxOf(q); if (b.status === 'paused') run("UPDATE mailboxes SET status='ok' WHERE id=?", b.id); log(q.user.name, 'Resumed mailbox', b.email); checkBox(b.id).then(processQueue); s.json({}); });
api.post('/mailboxes/:id/check', login, async (q, s) => { const b = boxOf(q); limit('check:' + b.id, 10, 10); await checkBox(b.id); processQueue(); s.json({}); });
api.delete('/mailboxes/:id', login, (q, s) => { const b = boxOf(q); run('DELETE FROM mailboxes WHERE id=?', b.id); log(q.user.name, 'Removed mailbox', b.email); s.json({}); });

// Admin
api.get('/admin', login, admin, (q, s) => { const boxes = all(`SELECT ${pub},b.user_id FROM mailboxes b`);
  s.json({ me: q.user.id, users: all('SELECT id,name,email,role,status,totp_on,created_at,last_login FROM users ORDER BY status=\'pending\' DESC,name').map(u => ({ ...u, boxes: boxes.filter(b => b.user_id === u.id) })),
    n8n, waiting: get('SELECT count(*) n FROM queue WHERE tries<6').n, failed: get('SELECT count(*) n FROM queue WHERE tries>=6').n, log: all('SELECT * FROM log ORDER BY id DESC LIMIT 100') }); });
api.post('/admin/retry', login, admin, (q, s) => { run('UPDATE queue SET tries=0,next_try=0'); processQueue(); s.json({}); });
api.post('/admin/users/:id/:act', login, admin, (q, s) => {
  const u = get('SELECT * FROM users WHERE id=?', +q.params.id || 0); if (!u) throw new Bad('User not found.', 404); if (u.id === q.user.id) throw new Bad('Another admin has to change your account.');
  const set = (c, v) => { run(`UPDATE users SET ${c}=? WHERE id=?`, v, u.id); run('DELETE FROM sessions WHERE user_id=?', u.id); };
  const A = { approve: ['Approved user', () => { if (u.status === 'pending') { set('status', 'active'); all('SELECT id FROM mailboxes WHERE user_id=?', u.id).forEach(b => checkBox(b.id).then(processQueue)); } }],
    reject: ['Rejected sign-up', () => { if (u.status !== 'pending') throw new Bad('Only a waiting account can be rejected.'); run('DELETE FROM users WHERE id=?', u.id); }],
    off: ['Turned off account', () => { if (u.status === 'active') set('status', 'off'); }], on: ['Turned on account', () => { if (u.status === 'off') set('status', 'active'); }],
    admin: ['Made admin', () => { if (u.status !== 'active') throw new Bad('Approve this account first.'); set('role', 'admin'); }], user: ['Removed admin rights', () => set('role', 'user')],
    reset2fa: ['Reset two-step login', () => { run('UPDATE users SET totp=NULL,totp_on=0,totp_step=0 WHERE id=?', u.id); run('DELETE FROM sessions WHERE user_id=?', u.id); }] };
  if (!Object.hasOwn(A, q.params.act)) throw new Bad('Unknown action.'); A[q.params.act][1](); log(q.user.name, A[q.params.act][0], u.email); s.json({}); });
api.use((q, s) => s.status(404).json({ error: 'Not found.' }));
app.use((e, q, s, n) => { const known = e instanceof Bad || e instanceof MailError; if (!known && !(e.status < 500)) console.error(e); s.status(e.code > 0 && e.code < 600 ? e.code : e instanceof MailError ? 400 : e.status || 500).json({ error: known ? e.message : 'Something went wrong. Try again.' }); });

app.listen(cfg.port, () => console.log(`Endorsement app is running on port ${cfg.port}`));
const loop = async () => { try { await checkAll(); } catch (e) { console.error(e.message); } setTimeout(loop, cfg.pollMinutes * 6e4); }; setTimeout(loop, 3000);
const daily = () => { try { backup(); } catch (e) { console.error('Backup failed:', e.message); } }; daily(); setInterval(daily, 36e5);
