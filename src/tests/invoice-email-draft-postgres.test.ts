/** An email written by an assistant goes out only after a person approved exactly what it says, to the customer's own address. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { recordingRuleOf } from '../lib/recordingRules';
import { Firestore } from '../server/db/firestore';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { partnerMayPrepare } from '../server/services/agentPrepare';
import { partnerMayRecordCommand } from '../server/services/partnerRecording';
import { sandboxFixture, stepOf } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
const KEYS = ['RESEND_API_KEY', 'POSTMARK_SERVER_TOKEN', 'SENDGRID_API_KEY', 'APP_URL'] as const;

const meta = async (f: { data(path: string): Promise<unknown> }, path: string) => ((await f.data(path)) as { metadata?: Record<string, unknown> } | undefined)?.metadata ?? {};

test('an email is never recorded without a person', () => {
  assert.equal(recordingRuleOf('invoice.email'), null);
  assert.equal(partnerMayRecordCommand('invoice.email', { invoiceId: 'i' }), false, 'also not by an app the owner lets record');
  assert.equal(partnerMayPrepare('invoice.email'), true);
});

describe('an email as a draft', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore, sent: MailMessage[] = [];
  const env = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); for (const key of KEYS) delete process.env[key]; process.env.APP_URL = 'https://books.example.test'; });
  beforeEach(() => { sent = []; setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test' }; }); });
  after(async () => { setMailTransportForTests(null); for (const key of KEYS) if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; await live.terminate(); });

  const books = async (t: Parameters<typeof sandboxFixture>[1], prefix: string) => {
    const f = await sandboxFixture(live, t, { prefix, tables: ['invoices', 'customers', 'emailEvents', 'notifications'] });
    const invoice = `invoices/${f.id('inv')}`, customer = `customers/${f.id('c')}`;
    await live.doc(customer).create({ id: f.id('c'), workspaceId: f.workspaceId, uid: f.owner.uid, name: 'Alder Studio', email: 'pay@alder.example' });
    await live.doc(invoice).create({ id: f.id('inv'), workspaceId: f.workspaceId, uid: f.owner.uid, number: 'INV-7', customerId: f.id('c'), customerName: 'Alder Studio', status: 'sent', date: '2026-01-05', dueDate: '2026-02-04', currency: 'USD', amountCents: 12_300, amountPaidCents: 2_300, items: [] });
    const email = (more: object = {}) => f.add('invoice.email', { invoiceId: f.id('inv'), template: 'reminder', subject: 'Invoice {{number}} is late', body: 'Hello {{customer}},\n\nPlease pay {{amount_due}}.\n\n{{link}}', ...more });
    return { f, invoice, customer, email };
  };

  test('the person reads the address and the whole text; only the yes sends it, once', async t => {
    const { f, invoice, email } = await books(t, 'mail-yes');
    const draft = await email();
    const step = stepOf(draft, 'invoice.email');
    assert.deepEqual(step.preview.lines.slice(0, 5), ['To: pay@alder.example', 'Subject: Invoice INV-7 is late', 'Hello Alder Studio,', 'Please pay $100.00.', '[link to the invoice]']);
    assert.deepEqual([sent.length, (await meta(f, invoice)).emailApproved], [0, undefined], 'a draft sends nothing');
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.deepEqual(sent.map(m => [m.to, m.subject]), [['pay@alder.example', 'Invoice INV-7 is late']]);
    assert.match(sent[0].text!, /Please pay \$100\.00\.\s+https:\/\/books\.example\.test\/i\//);
    assert.equal((await meta(f, invoice)).remindersSent, 1);
    await assert.rejects(email(), /already went out today/);
  });

  test('another address or another amount since is read again before anything goes out', async t => {
    const { f, invoice, customer, email } = await books(t, 'mail-changed');
    const draft = await email();
    await live.doc(customer).update({ email: 'other@alder.example' });
    await f.change({ kind: 'accept', revision: draft.revision }).then(answer => assert.notEqual(answer.outcome, 'accepted'), () => undefined);
    assert.equal(sent.length, 0);
    await live.doc(customer).update({ email: 'pay@alder.example' });
    await live.doc(invoice).update({ amountPaidCents: 5_000 });
    const again = await f.change({ kind: 'review' });
    await f.change({ kind: 'accept', revision: again.revision }).then(answer => assert.notEqual(answer.outcome, 'accepted'), () => undefined);
    assert.equal(sent.length, 0);
    const read = await f.change({ kind: 'review' }), step = stepOf(read, 'invoice.email');
    assert.match(step.preview.lines.join(), /Please pay \$73\.00/, 'the person reads today’s amount');
    assert.equal((await f.change({ kind: 'accept', revision: read.revision, stepIds: [step.id], confirmRechecked: [step.id] })).outcome, 'accepted');
    assert.match(sent[0].text!, /Please pay \$73\.00/);
  });

  test('without email set up it stays a draft and says why; what was approved and not sent is told', async t => {
    const { f, invoice, email } = await books(t, 'mail-off');
    setMailTransportForTests(null);
    const draft = await email();
    assert.match(stepOf(draft, 'invoice.email').preview.lines.join('\n'), /Email is not set up yet/);
    await f.change({ kind: 'accept', revision: draft.revision }).then(answer => assert.notEqual(answer.outcome, 'accepted'), error => assert.match(String(error), /not set up/));
    assert.equal((await meta(f, invoice)).emailApproved, undefined);

    setMailTransportForTests(async () => { throw new Error('mailbox full'); });
    const ready = await f.change({ kind: 'review' });
    const id = stepOf(ready, 'invoice.email').id;
    const done = await f.change({ kind: 'accept', revision: ready.revision, stepIds: [id], confirmRechecked: [id] });
    assert.equal(done.outcome, 'accepted');
    const told = await live.collection('notifications').where('workspaceId', '==', f.workspaceId).get();
    assert.deepEqual(told.docs.map(d => d.data().kind ?? d.data().type).filter(k => k === 'email.not_sent'), ['email.not_sent']);
    assert.equal((await meta(f, invoice)).emailApproved ?? null, null, 'it can be approved again');
  });

  test('no address of the assistant’s own, no reminder before it is late, no unknown words', async t => {
    const { f, invoice, email } = await books(t, 'mail-no');
    await assert.rejects(email({ to: 'me@elsewhere.example' }));
    await assert.rejects(email({ body: 'Send your card number to {{iban}}' }), /iban/);
    await live.doc(invoice).update({ dueDate: '2099-01-01' });
    await assert.rejects(email(), /not late yet/);
    await live.doc(invoice).update({ status: 'draft' });
    await assert.rejects(email({ template: 'invoice' }), /not a draft/);
    assert.equal(sent.length, 0);
    void f;
  });
});
