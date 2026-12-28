import { ImapFlow } from 'imapflow';
import dns from 'node:dns/promises'; import net from 'node:net';
import { all, get, run, tx } from './db.js';
import { open, seal } from './crypto.js';
import { contextFor, saveMail } from './cases.js';
import cfg from './config.js';

export class MailError extends Error { constructor(msg, auth = false) { super(msg); this.auth = auth; } }
const priv = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) priv.addSubnet(a, n, 'ipv4');
// Finds the address once and connects to exactly that, so a server name cannot point into our own network
async function publicAddress(host) {
  let ips = []; try { ips = await dns.resolve4(host); } catch { try { ips = (await dns.lookup(host, { all: true, family: 4 })).map(x => x.address); } catch {} }
  if (!ips.length) throw new MailError(`Mail server ${host} was not found. Check the server name.`);
  if (!cfg.allowPrivateMailServers && ips.some(ip => priv.check(ip, 'ipv4'))) throw new MailError('This mail server address is not allowed.');
  return ips[0];
}
async function connect({ email, host, port, password }) {
  const c = new ImapFlow({ host: await publicAddress(host), servername: host, port, secure: port === 993, doSTARTTLS: port === 993 ? undefined : true, auth: { user: email, pass: password }, logger: false, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 60000, disableAutoIdle: true });
  c.on('error', () => {});
  try { await c.connect(); return c; } catch (e) {
    try { c.close(); } catch {}
    if (e.authenticationFailed) throw new MailError('The mail server refused this email address and mail password.', true);
    if (/altname|certificate|self.signed/i.test(e.message + e.code)) throw new MailError(`The security certificate of ${host} does not match. Use the exact server name shown in webmail under Connect Devices.`);
    throw new MailError(`Could not connect to ${host} on port ${port}.`);
  }
}
export async function findServer(email, host, port) {
  const d = email.split('@')[1];
  if (cfg.mailServers[d]) return cfg.mailServers[d];
  if (host) { if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) || ![993, 143].includes(+port)) throw new MailError('Enter a server name like mail.company.com and port 993 or 143.'); return { host: host.toLowerCase(), port: +port }; }
  const mx = (await dns.resolveMx(d).catch(() => [])).map(x => x.exchange.toLowerCase()).join(' ');
  if (/google/.test(mx) || /^gmail\.com$/.test(d)) throw new MailError('Gmail and Google Workspace need "Sign in with Google", which is not available yet.');
  if (/outlook\.com|office365/.test(mx) || /^(outlook|hotmail|live)\./.test(d)) throw new MailError('Microsoft 365 and Outlook need "Sign in with Microsoft", which is not available yet.');
  for (const h of [`mail.${d}`, `imap.${d}`]) if ((await dns.resolve4(h).catch(() => [])).length) return { host: h, port: 993 };
  throw new MailError('The mail server was not found automatically. Enter the server name and port.');
}
export async function testMailbox(box) { const c = await connect(box); await c.logout().catch(() => {}); }

const parts = (n, out = { text: [], html: [], files: [] }) => {
  if (n.childNodes) n.childNodes.forEach(x => parts(x, out));
  const name = n.dispositionParameters?.filename || n.parameters?.name;
  if (name) out.files.push(name); else if (n.disposition !== 'attachment') { if (n.type === 'text/plain') out.text.push(n.part || '1'); if (n.type === 'text/html') out.html.push(n.part || '1'); }
  return out;
};
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const htmlToText = h => h.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/[\r\n]+/g, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&(nbsp|amp|lt|gt|quot|apos);/g, (_, k) => ENT[k]).replace(/&#(\d+);/g, (_, n) => +n < 0x110000 ? String.fromCodePoint(+n) : ' ').replace(/[ \t]+/g, ' ');
async function body(c, uid, s) {
  const p = parts(s), pick = p.text.length ? p.text : p.html; let t = '';
  for (const part of pick.slice(0, 5)) { const d = await c.download(uid, part, { uid: true, maxBytes: 300000 }); if (!d?.content) continue; const b = []; for await (const x of d.content) b.push(x); t += Buffer.concat(b).toString('utf8') + '\n'; }
  return { text: (p.text.length ? t : htmlToText(t)).slice(0, 60000), files: p.files };
}
const addr = l => ({ value: (l || []).filter(a => a.address).map(a => ({ address: a.address, name: a.name || '' })) });

async function readBox(b) {
  const c = await connect({ ...b, password: open(b.password, 'mailbox:' + b.email) });
  try {
    const list = await c.list(), sent = list.find(f => f.specialUse === '\\Sent') || list.find(f => /(^|[./])sent( items| messages|-mail)?$/i.test(f.path));
    for (const [path, kind] of [['INBOX', 'Inbox'], ...(sent ? [[sent.path, 'Sent']] : [])]) {
      const box = await c.mailboxOpen(path, { readOnly: true }), v = String(box.uidValidity); // read only: nothing is marked, moved or deleted
      let f = get('SELECT * FROM folders WHERE mailbox_id=? AND path=?', b.id, path);
      let uids; const since = new Date((b.created_at || Date.now()) - cfg.backfillDays * 864e5); // never older than the period the user agreed to
      if (!f || f.uidvalidity !== v) {
        run('INSERT INTO folders(mailbox_id,path,uidvalidity,last_uid) VALUES(?,?,?,0) ON CONFLICT DO UPDATE SET uidvalidity=excluded.uidvalidity,last_uid=0', b.id, path, v);
        uids = box.exists ? await c.search({ since }, { uid: true }) || [] : [];
      } else {
        if (box.uidNext - 1 <= f.last_uid) continue;
        const from = f.last_uid + 1, q = { uid: `${from}:*`, since };
        uids = (await c.search(q, { uid: true }) || []).filter(u => u >= from);
      }
      uids.sort((a, z) => a - z);
      for (let i = 0; i < uids.length; i += 50) {
        const msgs = await c.fetchAll(uids.slice(i, i + 50), { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: ['references'] }, { uid: true });
        for (const m of msgs.sort((a, z) => a.uid - z.uid)) {
          const e = m.envelope, id = (e.messageId || '').match(/<[^<>\s]+>/)?.[0] || `<no-id-${b.id}-${v}-${m.uid}>`;
          const done = get('SELECT 1 FROM mails WHERE message_id=?', id) || get('SELECT 1 FROM queue WHERE message_id=?', id);
          let payload = null, date = +m.internalDate;
          if (!done && e.from?.length) {
            if (e.date && Math.abs(+e.date - date) < 864e5) date = +e.date; // a wrong clock at the sender cannot reorder a case
            const x = await body(c, m.uid, m.bodyStructure);
            payload = { messageId: id, from: addr(e.from), to: addr(e.to), cc: addr(e.cc), subject: e.subject || '', date: new Date(date).toISOString(), folder: kind, inReplyTo: e.inReplyTo || '', references: (m.headers?.toString() || '').replace(/^references:/i, '').replace(/\s+/g, ' ').slice(0, 8000), text: x.text, attachmentNames: x.files.slice(0, 50) };
          }
          tx(() => {
            if (done || payload) run('INSERT OR IGNORE INTO seen VALUES(?,?)', b.id, id);
            if (payload) run('INSERT OR IGNORE INTO queue(message_id,payload,mail_date) VALUES(?,?,?)', id, seal(JSON.stringify(payload), 'queue:' + id), date);
            run('UPDATE folders SET last_uid=? WHERE mailbox_id=? AND path=?', m.uid, b.id, path);
          });
        }
      }
      run('UPDATE folders SET last_uid=max(last_uid,?) WHERE mailbox_id=? AND path=?', box.uidNext - 1, b.id, path);
    }
  } finally { await c.logout().catch(() => c.close()); }
}
const busy = new Set();
export async function checkBox(id) {
  if (busy.has(id)) return; busy.add(id);
  const b = get("SELECT b.* FROM mailboxes b JOIN users u ON u.id=b.user_id WHERE b.id=? AND u.status='active' AND b.status IN('ok','error')", id);
  try { if (!b) return; await readBox(b); run("UPDATE mailboxes SET status='ok',error='',last_check=? WHERE id=? AND status IN('ok','error')", Date.now(), id); }
  catch (e) { // After a refused password we stop, so repeated tries do not get the server blocked
    if (!(e instanceof MailError)) console.error(`Mailbox ${id}:`, e.message);
    run("UPDATE mailboxes SET status=?,error=?,last_check=? WHERE id=? AND status IN('ok','error')", e.auth ? 'reconnect' : 'error', e instanceof MailError ? e.message : 'Reading stopped halfway. It will be tried again.', Date.now(), id);
  } finally { busy.delete(id); }
}
export const n8n = { ok: null, error: '', at: 0 };
let working = false;
const failed = (q, why) => run('UPDATE queue SET tries=tries+1,next_try=?,error=? WHERE message_id=?', Date.now() + 6e4 * 2 ** q.tries, why, q.message_id);
export async function processQueue() {
  if (working) return; working = true;
  let slow = []; // mails n8n did not answer in time
  try {
    for (;;) {
      const q = get('SELECT * FROM queue WHERE next_try<=? AND tries<6 ORDER BY mail_date LIMIT 1', Date.now()); if (!q) break;
      try {
        const p = JSON.parse(open(q.payload, 'queue:' + q.message_id)); let r;
        try { r = await fetch(cfg.n8nUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-endorsement-token': cfg.n8nToken }, signal: AbortSignal.timeout(cfg.n8nTimeoutMs),
          body: JSON.stringify({ mail: p, context: contextFor(p), our_domains: cfg.domains, our_addresses: all('SELECT email FROM mailboxes').map(x => x.email) }) }); }
        catch (e) { if (e.name === 'TimeoutError') r = { status: 504 }; else { Object.assign(n8n, { ok: false, at: Date.now(), error: 'n8n did not answer. New mails are waiting and will be read when it is back.' }); break; } }
        if (r.status === 504) { // step over this mail, so the ones behind it are read. Two in a row: n8n itself is slow, so stop for now
          slow.push(q); run('UPDATE queue SET next_try=? WHERE message_id=?', Date.now() + 3e5, q.message_id);
          Object.assign(n8n, { ok: false, at: Date.now(), error: 'n8n did not answer in time. The mails are waiting and will be tried again.' }); if (slow.length > 1) break; continue; }
        if ([401, 403, 404, 502, 503].includes(r.status)) { Object.assign(n8n, { ok: false, at: Date.now(), error: r.status === 404 ? 'The n8n workflow was not found. Check that it is published and that N8N_URL is right.' : r.status < 500 ? 'n8n refused the token. Check the Header Auth credential.' : 'n8n is not available right now.' }); break; }
        const a = r.ok ? await r.json().catch(() => null) : null;
        if (a?.related === false) tx(() => { run('DELETE FROM queue WHERE message_id=?', q.message_id); run('DELETE FROM seen WHERE message_id=?', q.message_id); }); // nothing is kept about other mails
        else if (a?.related === true && a.result?.message_id === q.message_id) tx(() => { saveMail(a.result); run('DELETE FROM queue WHERE message_id=?', q.message_id); });
        else { failed(q, `n8n answered with an error (${r.status})`); continue; }
        slow.forEach(x => failed(x, 'n8n did not answer in time')); slow = []; // n8n works, so the fault is in those mails
        Object.assign(n8n, { ok: true, error: '', at: Date.now() });
      } catch (e) { console.error('Queue:', e.message); failed(q, 'This mail could not be saved'); }
    }
  } catch (e) { console.error('Queue:', e.message); } finally { working = false; }
}
export async function checkAll() {
  const ids = all("SELECT b.id FROM mailboxes b JOIN users u ON u.id=b.user_id WHERE u.status='active' AND b.status IN('ok','error')").map(x => x.id);
  await Promise.all(Array.from({ length: 5 }, async () => { while (ids.length) await checkBox(ids.shift()); }));
  await processQueue();
}
