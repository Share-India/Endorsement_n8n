import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs'; import path from 'node:path';
import cfg from './config.js';
fs.mkdirSync(path.join(cfg.dataDir, 'backups'), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(cfg.dataDir, 'endorsements.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pw TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'pending', totp TEXT, totp_on INTEGER DEFAULT 0, totp_step INTEGER DEFAULT 0, created_at INTEGER, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, full INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mailboxes(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, email TEXT NOT NULL UNIQUE, host TEXT NOT NULL, port INTEGER NOT NULL, password TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ok', error TEXT DEFAULT '', last_check INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS folders(mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE, path TEXT NOT NULL, uidvalidity TEXT, last_uid INTEGER DEFAULT 0, PRIMARY KEY(mailbox_id, path));
CREATE TABLE IF NOT EXISTS queue(message_id TEXT PRIMARY KEY, payload TEXT NOT NULL, mail_date INTEGER, tries INTEGER DEFAULT 0, next_try INTEGER DEFAULT 0, error TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS seen(mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE, message_id TEXT NOT NULL, PRIMARY KEY(message_id, mailbox_id));
CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, created_at INTEGER, type TEXT, policy TEXT, client TEXT, insurer TEXT, flag TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS mails(message_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), mail_date INTEGER, event TEXT, request_type TEXT, policy_no TEXT, client_email TEXT, client_name TEXT, insurer TEXT, subject TEXT, subj_key TEXT, from_email TEXT, to_email TEXT, to_domain TEXT, attachments TEXT, snippet TEXT, refs TEXT);
CREATE INDEX IF NOT EXISTS m_case ON mails(case_id); CREATE INDEX IF NOT EXISTS m_key ON mails(subj_key);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), at INTEGER, user_name TEXT, kind TEXT, value TEXT);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, at INTEGER, user_name TEXT, action TEXT, detail TEXT);`);
if (!db.prepare('PRAGMA table_info(cases)').all().some(c => c.name === 'created_by')) db.exec('ALTER TABLE cases ADD COLUMN created_by INTEGER');
const cache = new Map();
const st = sql => { if (!cache.has(sql)) cache.set(sql, db.prepare(sql)); return cache.get(sql); };
export const get = (sql, ...a) => st(sql).get(...a);
export const all = (sql, ...a) => st(sql).all(...a);
export const run = (sql, ...a) => st(sql).run(...a);
export const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
export const log = (who, action, detail = '') => run('INSERT INTO log(at,user_name,action,detail) VALUES(?,?,?,?)', Date.now(), who, action, detail);
export function backup() {
  const dir = path.join(cfg.dataDir, 'backups'), f = path.join(dir, new Date().toISOString().slice(0, 10) + '.db');
  if (!fs.existsSync(f)) { run('DELETE FROM sessions WHERE expires<?', Date.now()); db.prepare('VACUUM INTO ?').run(f); fs.chmodSync(f, 0o600); }
  fs.readdirSync(dir).filter(x => /^\d{4}-\d\d-\d\d\.db$/.test(x)).sort().slice(0, -14).forEach(x => fs.unlinkSync(path.join(dir, x)));
}
