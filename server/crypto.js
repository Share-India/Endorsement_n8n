import c from 'node:crypto';
import cfg from './config.js';
if (!/^[0-9a-f]{64}$/i.test(cfg.secretKey)) { console.error('SECRET_KEY must be 64 hex characters'); process.exit(1); }
const key = Buffer.from(cfg.secretKey, 'hex');
// "bound" ties a secret to its owner, so a value copied to another row cannot be opened
export const seal = (text, bound) => { const iv = c.randomBytes(12), x = c.createCipheriv('aes-256-gcm', key, iv); x.setAAD(Buffer.from(bound));
  const d = Buffer.concat([x.update(text, 'utf8'), x.final()]); return Buffer.concat([iv, x.getAuthTag(), d]).toString('base64'); };
export const open = (s, bound) => { const b = Buffer.from(s, 'base64'), x = c.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); x.setAAD(Buffer.from(bound)); x.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([x.update(b.subarray(28)), x.final()]).toString('utf8'); };
const scrypt = (p, s) => new Promise((ok, no) => c.scrypt(p.normalize('NFKC'), s, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? no(e) : ok(k)));
export const hashPassword = async p => { const s = c.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(p, s)).toString('hex'); };
const dummy = '00'.repeat(16) + ':' + '00'.repeat(64);
export const checkPassword = async (p, h) => { const [s, k] = (h || dummy).split(':'); return c.timingSafeEqual(await scrypt(p, Buffer.from(s, 'hex')), Buffer.from(k, 'hex')) && !!h; };
export const token = () => c.randomBytes(32).toString('base64url');
export const sha = t => c.createHash('sha256').update(t).digest('hex');
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => [...c.randomBytes(32)].map(b => A[b & 31]).join('');
const totp = (secret, step) => { let bits = ''; for (const ch of secret) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  const k = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))), m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step));
  const h = c.createHmac('sha1', k).update(m).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
// Returns the time step used, or 0. A code cannot be used twice.
export const checkTotp = (secret, code, lastStep) => { const now = Math.floor(Date.now() / 30000);
  for (const s of [now, now - 1, now + 1]) if (s > lastStep && c.timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(String(code).padStart(6).slice(0, 6).replace(/[^\x20-\x7e]/g, ' ')))) return s; return 0; };
export { totp };
