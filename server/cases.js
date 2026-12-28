import { all, get, run, tx } from './db.js';
import cfg from './config.js';
const REPEAT = 45 * 864e5;
export const STAGE = { received: ['Request received', 'us'], insurer: ['With insurer', 'insurer'], query: ['Query from insurer', 'us'], waiting: ['Waiting for client', 'client'],
  answered: ['Client replied', 'us'], done: ['Completed by insurer', 'us'], closed: ['Closed, client informed', ''] };
const PUBLIC = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|rediffmail|rediff|icloud|zoho|zohomail|proton|protonmail)\./;
const domain = e => (e || '').split('@')[1] || '';
const clientKey = e => PUBLIC.test(domain(e)) ? e : domain(e);
export const subjKey = s => { let p; s = (s || '').toLowerCase(); do { p = s; s = s.replace(/^\s*(re|fw|fwd)\s*(\[\d+\])?\s*:\s*|^\s*\[(ext|external)\]\s*/i, ''); } while (s !== p); return s.replace(/\s+/g, ' ').trim(); };
const isOpen = c => c.stage !== 'closed' && c.stage !== 'done';

let cached = null;
export const changed = () => { cached = null; };
// Replays every mail and manual change of a case in date order to find its stage
export function allCases() {
  if (cached) return cached;
  const map = new Map(all('SELECT * FROM cases').map(r => [r.id, { id: r.id, fix: r, stage: 'received', keys: new Set(), ck: '', email: '', client: '', insurer: '', policy: '', type: '', subject: '', start: 0, last: 0, sent: 0, query: 0, done: 0, closed: 0, hasClient: false, check: r.flag, items: [] }]));
  for (const m of all('SELECT * FROM mails')) map.get(m.case_id).items.push({ t: m.mail_date, m });
  for (const n of all('SELECT * FROM notes')) map.get(n.case_id)?.items.push({ t: n.at, n });
  for (const [id, c] of map) {
    c.items.sort((a, b) => a.t - b.t);
    const mails = c.items.filter(i => i.m); if (!mails.length) { map.delete(id); continue; }
    c.start = mails[0].t; c.last = mails.at(-1).t; c.subject = mails[0].m.subject;
    for (const { t, m, n } of c.items) {
      if (n) { if (n.kind === 'stage') { c.stage = n.value; c.check = ''; if (n.value === 'done') c.done ||= t; if (n.value === 'closed') { c.closed = t; c.done ||= t; } } if (n.kind === 'checked') c.check = ''; continue; }
      c.keys.add(m.subj_key);
      if (m.event === 'client_mail') c.hasClient = true;
      if (!c.ck && m.client_email) { c.ck = clientKey(m.client_email); c.email = m.client_email; c.client = PUBLIC.test(domain(m.client_email)) ? (m.client_name || m.client_email) : c.ck; }
      c.insurer ||= m.insurer || ''; c.policy ||= m.policy_no || ''; c.type ||= m.request_type || '';
      const READ = 'Read the insurer reply';
      switch (m.event) {
        case 'client_mail': if (c.stage === 'waiting' || c.stage === 'query') c.stage = 'answered'; else if (!isOpen(c)) c.check = 'Client wrote again after completion'; break;
        case 'to_insurer': c.sent ||= t; if (isOpen(c)) { c.stage = 'insurer'; if (c.check === READ) c.check = ''; } break;
        case 'insurer_query': c.query ||= t; if (isOpen(c)) c.stage = 'query'; else c.check = 'Insurer wrote again after completion'; break;
        case 'insurer_done': c.done ||= t; if (c.stage !== 'closed') c.stage = 'done'; if (c.check === READ) c.check = ''; break;
        case 'insurer_reply': if (isOpen(c)) { c.stage = 'insurer'; c.check = READ; } break;
        case 'to_client': if (c.stage === 'done') { c.stage = 'closed'; c.closed = t; } else if (c.stage === 'query') c.stage = 'waiting'; break;
      }
    }
    if (!c.hasClient && !c.check && !c.items.some(i => ['stage', 'checked'].includes(i.n?.kind))) c.check = 'No client request found';
    for (const k of ['type', 'policy', 'client', 'insurer']) if (c.fix[k] !== null) c[k] = c.fix[k];
  }
  return (cached = map);
}
const newId = (t, seed) => { let h = 0; for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const base = 'END-' + new Date(t + 198e5).toISOString().slice(2, 10).replace(/-/g, '') + '-'; let id;
  do { id = base + h.toString(36).toUpperCase().padStart(4, '0').slice(-4); h = (h + 7919) >>> 0; } while (get('SELECT 1 FROM cases WHERE id=?', id)); return id; };

function findCase(m) {
  const refs = (m.refs || '').split(' ').filter(Boolean).reverse();
  for (const r of refs) { const x = get('SELECT case_id FROM mails WHERE message_id=?', r); if (x) return { id: x.case_id }; }
  // A later mail of the same thread was already read from another mailbox
  const child = get("SELECT case_id FROM mails WHERE instr(' '||refs||' ', ' '||?||' ')>0 LIMIT 1", m.message_id); if (child) return { id: child.case_id };
  const ck = clientKey(m.client_email), isClient = m.event === 'client_mail';
  const near = [...allCases().values()].filter(c => (!ck || !c.ck || c.ck === ck) && m.mail_date - c.last < REPEAT && c.start - m.mail_date < REPEAT);
  const before = c => c.start <= m.mail_date;
  let hit = near.filter(c => c.keys.has(m.subj_key) && (isClient ? (before(c) ? isOpen(c) : !c.hasClient) : before(c) || !c.hasClient));
  if (!hit.length && !isClient && m.policy_no) hit = near.filter(c => c.policy === m.policy_no && (!m.request_type || !c.type || c.type === m.request_type) && (isOpen(c) || m.event === 'to_client'));
  if (hit.length === 1) return { id: hit[0].id };
  return { flag: hit.length ? `Matches ${hit.length} cases, merge it into the right one` : '' };
}
export function saveMail(r) {
  if (get('SELECT 1 FROM mails WHERE message_id=?', r.message_id)) return;
  const s = (v, n = 500) => String(v ?? '').slice(0, n);
  const m = { ...r, mail_date: +new Date(r.mail_date), subj_key: subjKey(r.subject) };
  const f = findCase(m); let id = f.id;
  if (!id) { id = newId(m.mail_date, m.message_id); run('INSERT INTO cases(id,created_at,flag) VALUES(?,?,?)', id, Date.now(), f.flag); }
  run('INSERT INTO mails VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', m.message_id, id, m.mail_date, s(m.event, 40), s(m.request_type, 40), s(m.policy_no, 60), s(m.client_email, 200), s(m.client_name, 120), s(m.insurer, 80), s(m.subject, 250), m.subj_key.slice(0, 250), s(m.from_email), s(m.to_email), domain(s(m.to_email).split(',')[0].trim()), s(m.attachments), s(m.snippet, 200), s(m.refs, 4000));
  changed();
}
// Earlier results that help n8n read this mail: same thread, same subject, or same company
export function contextFor(p) {
  const out = new Map(), add = rows => rows.forEach(r => out.set(r.message_id, r)), C = 'message_id,mail_date,event,client_email,insurer,subject,to_email';
  for (const r of `${p.references || ''} ${p.inReplyTo || ''}`.match(/<[^<>\s]+>/g) || []) add(all(`SELECT ${C} FROM mails WHERE message_id=?`, r));
  add(all(`SELECT ${C} FROM mails WHERE subj_key=? ORDER BY mail_date DESC LIMIT 30`, subjKey(p.subject)));
  for (const a of [p.from, p.to, p.cc].flatMap(f => f.value).slice(0, 30)) { const e = a.address.toLowerCase(), d = domain(e); if (!d || cfg.domains.includes(d)) continue;
    add(PUBLIC.test(d) ? all(`SELECT ${C} FROM mails WHERE client_email=? LIMIT 1`, e) : all(`SELECT ${C} FROM mails WHERE client_email LIKE '%@'||? LIMIT 1`, d));
    if (!PUBLIC.test(d)) { add(all(`SELECT ${C} FROM mails WHERE event='to_insurer' AND to_domain=? LIMIT 1`, d)); add(all(`SELECT ${C} FROM mails WHERE event='client_mail' AND insurer=? LIMIT 1`, d)); } }
  return [...out.values()].map(r => ({ ...r, mail_date: new Date(r.mail_date).toISOString() }));
}
export const visibleIds = u => u.role === 'admin' ? null : new Set(all('SELECT DISTINCT m.case_id id FROM mails m JOIN seen s ON s.message_id=m.message_id JOIN mailboxes b ON b.id=s.mailbox_id WHERE b.user_id=? UNION SELECT id FROM cases WHERE created_by=?', u.id, u.id).map(r => r.id));
export function listFor(u) {
  const ok = visibleIds(u), now = Date.now(), owners = new Map();
  for (const r of all('SELECT DISTINCT m.case_id id, us.name FROM mails m JOIN seen s ON s.message_id=m.message_id JOIN mailboxes b ON b.id=s.mailbox_id JOIN users us ON us.id=b.user_id UNION SELECT c.id, us.name FROM cases c JOIN users us ON us.id=c.created_by')) owners.set(r.id, [...(owners.get(r.id) || []), r.name]);
  return [...allCases().values()].filter(c => !ok || ok.has(c.id)).map(c => ({ id: c.id, stage: c.stage, stageName: STAGE[c.stage][0], holder: STAGE[c.stage][1], type: c.type, client: c.client, email: c.email, insurer: c.insurer, policy: c.policy, subject: c.subject,
    start: c.start, last: c.last, sent: c.sent, query: c.query, done: c.done, closed: c.closed, check: c.check, people: owners.get(c.id) || [], idle: Math.floor((now - c.last) / 864e5), overdue: c.stage !== 'closed' && now - c.last >= cfg.overdueDays * 864e5 })).sort((a, b) => b.last - a.last);
}
export const historyOf = id => allCases().get(id).items.map(({ t, m, n }) => m ? { t, event: m.message_id.startsWith('<manual-') ? 'manual' : m.event, id: m.message_id, from: m.from_email, to: m.to_email, subject: m.subject, files: m.attachments, text: m.snippet } : { t, kind: n.kind, by: n.user_name, text: n.kind === 'stage' ? STAGE[n.value][0] : n.value });
export function recent(u, n = 8) {
  const ok = visibleIds(u), out = [];
  for (const c of allCases().values()) if (!ok || ok.has(c.id)) for (const { t, m, n: x } of c.items.slice(-n)) out.push({ t, id: c.id, client: c.client, insurer: c.insurer, event: m ? (m.message_id.startsWith('<manual-') ? 'manual' : m.event) : x.kind, by: x?.user_name, text: x?.kind === 'stage' ? STAGE[x.value][0] : '' });
  return out.sort((a, b) => b.t - a.t).slice(0, n);
}
// A request that came by phone or on paper. Later mails with the same subject or policy number join it.
export function addManual(d, u) {
  const now = Date.now(), msg = `<manual-${crypto.randomUUID()}@endorsement-app>`, id = newId(now, msg);
  tx(() => { run('INSERT INTO cases(id,created_at,client,created_by) VALUES(?,?,?,?)', id, now, d.client, u.id);
    run('INSERT INTO mails VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', msg, id, now, 'client_mail', d.type, d.policy, d.email, d.client, d.insurer, d.subject, subjKey(d.subject), u.email, '', '', '', d.note, ''); });
  changed(); return id;
}
export const note = (id, who, kind, value) => { run('INSERT INTO notes(case_id,at,user_name,kind,value) VALUES(?,?,?,?,?)', id, Date.now(), who, kind, value); changed(); };
export const fix = (id, k, v) => { if (!['type', 'policy', 'client', 'insurer'].includes(k)) throw new Error('bad field'); run(`UPDATE cases SET ${k}=? WHERE id=?`, v, id); changed(); };
export const merge = (from, into, who) => { tx(() => { run('UPDATE mails SET case_id=? WHERE case_id=?', into, from); run('UPDATE notes SET case_id=? WHERE case_id=?', into, from); run('DELETE FROM cases WHERE id=?', from); run("UPDATE cases SET flag='' WHERE id=?", into); }); note(into, who, 'change', `Merged ${from} into this case`); };
export const split = (msg, who) => { const m = get('SELECT * FROM mails WHERE message_id=?', msg), id = newId(m.mail_date, m.message_id + 'split');
  tx(() => { run('INSERT INTO cases(id,created_at) VALUES(?,?)', id, Date.now()); run('UPDATE mails SET case_id=? WHERE message_id=?', id, msg); }); note(id, who, 'change', `Moved here from ${m.case_id}`); return id; };
