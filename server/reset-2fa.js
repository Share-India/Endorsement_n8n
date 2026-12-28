// Use only if the only admin lost their phone: docker compose exec app node server/reset-2fa.js name@company.com
import { run, log } from './db.js';
const e = (process.argv[2] || '').toLowerCase(), r = run('UPDATE users SET totp=NULL,totp_on=0,totp_step=0 WHERE email=?', e);
if (r.changes) { log('Server', 'Reset two-step login', e); console.log('Done. Set it up again at the next login.'); } else console.log('No account with this email.');
