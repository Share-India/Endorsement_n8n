// Runs the real code of the "Classify Mail" node in the n8n workflow
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const flow = JSON.parse(fs.readFileSync(new URL('../n8n/endorsement-reader-n8n.json', import.meta.url)));
const code = flow.nodes.find(n => n.name === 'Classify Mail').parameters.jsCode;
const people = (...a) => ({ value: a.map(address => ({ address, name: '' })) });
const US = 'ops@shareindia.co.in', CLIENT = 'hr@acme.com', INSURER = 'desk@icicilombard.com';
function classify({ from = CLIENT, to = [US], cc = [], ...rest }) {
  const mail = { messageId: '<m1@x>', subject: '', text: '', date: '2026-12-01T10:00:00Z', folder: 'Inbox', inReplyTo: '', references: '', attachmentNames: [], ...rest, from: people(from), to: people(...to), cc: people(...cc) };
  return new Function('$', code)(() => ({ first: () => ({ json: { body: { mail, context: [], our_domains: ['shareindia.co.in'], our_addresses: [] } } }) }))[0].json;
}
for (const [subject, text, type] of [
  ['Addition of 3 employees', 'Please add', 'Addition'],
  ['Deletion of employee', 'Please delete', 'Deletion'],
  ['Correction in date of birth', 'Please correct DOB of Ravi Kumar in our GMC policy', 'Correction'],
  ['Name change in policy', 'Kindly update the spelling of member name', 'Correction'],
  ['Request', 'The date of birth of one member is wrong in the policy', 'Correction'],
  ['Insurance for new employees', 'PFA list, please cover them under GMC', 'Addition'],
]) test(`client request: ${subject}`, () => { const r = classify({ subject, text }); assert.equal(r.related, true); assert.equal(r.event, 'client_mail'); assert.equal(r.request_type, type); });

for (const [subject, text] of [
  ['Lunch on Friday', 'Shall we meet at 1?'],
  ['Change of meeting time', 'Please update your calendar'],
  ['Welcome our new employee', 'Ravi joins the sales team today.\nShare India Insurance Brokers'],
  ['Invoice', 'Please change the file name and send it again'],
  ['Policy renewal', 'Your policy is due for renewal'],
]) test(`not an endorsement: ${subject}`, () => assert.equal(classify({ subject, text }).related, false));

test('mail to a colleague with the client only in CC', () => {
  const r = classify({ from: US, to: ['boss@shareindia.co.in'], cc: [CLIENT], subject: 'Endorsement for Acme', folder: 'Sent' });
  assert.equal(r.event, 'to_client'); assert.equal(r.client_email, CLIENT);
});
test('mail to a colleague with the insurer only in CC', () => {
  const r = classify({ from: US, to: ['boss@shareindia.co.in'], cc: [CLIENT, INSURER], subject: 'Endorsement for Acme', folder: 'Sent' });
  assert.equal(r.event, 'to_insurer'); assert.equal(r.insurer, 'ICICI Lombard'); assert.equal(r.to_email, [INSURER, 'boss@shareindia.co.in', CLIENT].join(', '));
});
test('insurer completes the endorsement', () => assert.equal(classify({ from: INSURER, subject: 'Endorsement', text: 'The endorsement has been issued.' }).event, 'insurer_done'));
test('n8n keeps no mail text', () => { assert.equal(flow.settings.saveDataErrorExecution, 'none'); assert.equal(flow.settings.saveDataSuccessExecution, 'none'); });
