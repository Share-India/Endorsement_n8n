import './setup.js';
import test, { after } from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
const { run, get, all } = await import('../server/db.js'), K = await import('../server/cases.js'), { seal } = await import('../server/crypto.js'), { processQueue, n8n } = await import('../server/mail.js');
const mail = (id, day, event, x = {}) => ({ message_id: id, mail_date: `2026-12-${day}T10:00:00Z`, event, request_type: 'Addition', policy_no: '', client_email: '', client_name: '', insurer: '', subject: 'Addition of employees', from_email: '', to_email: '', attachments: '', snippet: '', refs: '', ...x });
const one = () => [...K.allCases().values()][0];

test('a client mail after closing is flagged until someone checks it', () => {
  K.saveMail(mail('<a>', '01', 'client_mail', { client_email: 'hr@acme.com' })); K.saveMail(mail('<b>', '02', 'to_insurer', { refs: '<a>' }));
  K.saveMail(mail('<c>', '03', 'insurer_done', { refs: '<b>' })); K.saveMail(mail('<d>', '04', 'to_client', { refs: '<a>', client_email: 'hr@acme.com' }));
  assert.equal(one().stage, 'closed'); assert.equal(one().check, '');
  K.saveMail(mail('<e>', '05', 'client_mail', { refs: '<d>', client_email: 'hr@acme.com' }));
  assert.equal(K.allCases().size, 1); assert.equal(one().stage, 'closed'); assert.equal(one().check, 'Client wrote again after completion');
  K.note(one().id, 'Asha', 'checked', 'Checked'); assert.equal(one().check, ''); assert.equal(one().stage, 'closed');
});

// A stand-in for n8n: mails named "slow" never get an answer, mails named "bad" get an error
let down = false; const asked = [];
const server = http.createServer(async (q, s) => { let b = ''; for await (const x of q) b += x; const id = JSON.parse(b).mail.messageId; asked.push(id);
  if (down || id.includes('slow')) return; if (id.includes('bad')) { s.statusCode = 500; return s.end(); } s.setHeader('content-type', 'application/json'); s.end('{"related":false}'); });
await new Promise(ok => server.listen(18999, '127.0.0.1', ok)); after(() => { server.closeAllConnections(); server.close(); });
const add = (id, date) => run('INSERT INTO queue(message_id,payload,mail_date) VALUES(?,?,?)', id, seal(JSON.stringify({ messageId: id, from: { value: [] }, to: { value: [] }, cc: { value: [] }, subject: '' }), 'queue:' + id), date);
const reset = () => { run('DELETE FROM queue'); asked.length = 0; down = false; };

test('a mail that times out does not block the mails behind it', async () => {
  reset(); add('<slow>', 1); add('<ok1>', 2); add('<ok2>', 3); await processQueue();
  assert.deepEqual(asked, ['<slow>', '<ok1>', '<ok2>']); assert.deepEqual(all('SELECT message_id,tries FROM queue').map(x => ({ ...x })), [{ message_id: '<slow>', tries: 1 }]); assert.equal(n8n.ok, true);
});
test('when n8n itself hangs, no mail uses up its tries', async () => {
  reset(); down = true; for (let i = 0; i < 4; i++) add(`<m${i}>`, i); await processQueue();
  assert.equal(asked.length, 2); assert.equal(get('SELECT sum(tries) n FROM queue').n, 0); assert.equal(n8n.ok, false);
});
test('a mail that cannot be opened or gives an error does not block the rest', async () => {
  reset(); run("INSERT INTO queue(message_id,payload,mail_date) VALUES('<broken>','x',0)"); add('<bad>', 1); add('<ok>', 2); await processQueue();
  assert.deepEqual(asked, ['<bad>', '<ok>']); assert.equal(get('SELECT count(*) n FROM queue WHERE tries=1').n, 2);
});
