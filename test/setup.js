// Settings for tests: a new empty database in a temporary folder, never the real one
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
Object.assign(process.env, { APP_URL: 'http://localhost', SECRET_KEY: '0'.repeat(64), ADMIN_EMAIL: 'admin@shareindia.co.in', COMPANY_DOMAINS: 'shareindia.co.in',
  N8N_URL: 'http://127.0.0.1:18999/', N8N_TOKEN: 'test', N8N_TIMEOUT_SECONDS: '1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'endorsement-test-')) });
