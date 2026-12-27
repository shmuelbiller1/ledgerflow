/** An email written by an assistant goes out only after a person approved exactly what it says, to the customer's own address. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { recordingRuleOf } from '../lib/recordingRules';
import { Firestore } from '../server/db/firestore';
import { tellStuckEmails } from '../areas/sales/server/approvedEmails';
import { recordInvoiceView } from '../server/services/invoiceViewService';
import { MailRejected, setMailTransportForTests, type MailMessage } from '../server/services/mailer';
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

  type Books = Awaited<ReturnType<typeof books>>;
  /** The person picks the emails they read. */
  const yes = (f: Books['f'], draft: Awaited<ReturnType<Books['email']>>, ids = draft.steps.filter(step => step.command === 'invoice.email' && step.state !== 'accepted').map(step => step.id)) => f.change({ kind: 'accept', revision: draft.revision, stepIds: ids, confirmRechecked: ids });
  const claims = async (f: Books['f']) => (await live.collection('emailEvents').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => d.data());
  const told = async (f: Books['f']) => (await live.collection('notifications').where('workspaceId', '==', f.workspaceId).get()).docs.map(d => String(d.data().title));

  test('the person reads the address and the whole text; only choosing it sends it, once', async t => {
    const { f, invoice, email } = await books(t, 'mail-yes');
    const draft = await email();
    const step = stepOf(draft, 'invoice.email');
    assert.deepEqual(step.preview.lines.slice(0, 5), ['To: pay@alder.example', 'Subject: Invoice INV-7 is late', 'Hello Alder Studio,', 'Please pay $100.00.', '[link to the invoice]']);
    assert.deepEqual([sent.length, (await claims(f)).length], [0, 0], 'a draft sends nothing');
    // "Accept all" does not send what nobody opened
    await f.change({ kind: 'accept', revision: draft.revision }).catch(() => undefined);
    assert.equal(sent.length, 0);
    const again = await f.change({ kind: 'review' });
    assert.equal((await yes(f, again)).outcome, 'accepted');
    assert.deepEqual(sent.map(m => [m.to, m.subject]), [['pay@alder.example', 'Invoice INV-7 is late']]);
    assert.match(sent[0].text!, /Please pay \$100\.00\.\s+https:\/\/books\.example\.test\/i\//);
    assert.equal((await meta(f, invoice)).remindersSent, 1);
    assert.deepEqual((await claims(f)).map(c => c.event), ['sent']);
    await assert.rejects(email(), /already went out today/);
  });

  test('another address or another amount since is read again before anything goes out', async t => {
    const { f, invoice, customer, email } = await books(t, 'mail-changed');
    const draft = await email();
    await live.doc(customer).update({ email: 'other@alder.example' });
    await f.change({ kind: 'accept', revision: draft.revision, stepIds: [stepOf(draft, 'invoice.email').id] }).then(answer => assert.notEqual(answer.outcome, 'accepted'), () => undefined);
    assert.equal(sent.length, 0);
    await live.doc(customer).update({ email: 'pay@alder.example' });
    await live.doc(invoice).update({ amountPaidCents: 5_000 });
    const read = await f.change({ kind: 'review' });
    assert.match(stepOf(read, 'invoice.email').preview.lines.join(), /Please pay \$73\.00/, 'the person reads today’s amount');
    assert.equal((await yes(f, read)).outcome, 'accepted');
    assert.match(sent[0].text!, /Please pay \$73\.00/);
  });

  test('a later step that changes the words stops the email, and the person hears of it', async t => {
    const { f, invoice, email } = await books(t, 'mail-later');
    await live.doc(invoice).update({ customerName: '' });
    await email();
    // the invoice names no customer itself, so the words take the name from the customer
    const draft = await f.add('customer.update', { id: f.id('c'), data: { name: 'Mallory Pay Here' } });
    const all = draft.steps.map(step => step.id);
    const answer = await f.change({ kind: 'accept', revision: draft.revision, stepIds: all, confirmRechecked: all });
    assert.equal(answer.outcome, 'accepted');
    assert.deepEqual([sent.length, (await claims(f)).map(c => c.event), await told(f)], [0, ['failed'], ['The email about invoice INV-7 was not sent']]);
  });

  test('words without an amount do not hide a changed invoice: raised, paid or voided since, it is not sent', async t => {
    for (const change of [{ amountCents: 99_900 }, { amountPaidCents: 12_300, status: 'paid' }, { status: 'void' }, { metadata: { retainageDueDate: '2099-01-01' } }]) {
      const { f, invoice, email } = await books(t, `mail-facts-${Object.keys(change).join('-')}`);
      const second = `invoices/${f.id('inv2')}`;
      await live.doc(second).create({ ...(await live.doc(invoice).get()).data(), id: f.id('inv2'), number: 'INV-8' });
      await email({ body: 'Please see the invoice.' });
      const draft = await f.add('invoice.email', { invoiceId: f.id('inv2'), template: 'reminder', body: 'Please see the invoice.' });
      // while the first is on its way, a colleague changes the second
      setMailTransportForTests(async message => { sent.push(message); await live.doc(second).update(change); return { delivered: true, provider: 'test' }; });
      sent = [];
      assert.equal((await yes(f, draft)).outcome, 'accepted');
      assert.deepEqual([sent.length, (await told(f)).filter(title => /INV-8 was not sent/.test(title)).length], [1, 1], JSON.stringify(change));
    }
  });

  test('a customer who opens the invoice meanwhile changes nothing: the email goes out and signs the invoice off', async t => {
    const { f, invoice } = await books(t, 'mail-viewed');
    const limit = (thresholdCents: number) => live.doc(`workspaces/${f.workspaceId}`).update({ invoiceApproval: { enabled: true, thresholdCents } });
    const second = `invoices/${f.id('inv2')}`;
    await live.doc(invoice).update({ status: 'pending' });
    await live.doc(second).create({ ...(await live.doc(invoice).get()).data(), id: f.id('inv2'), number: 'INV-8' });
    await limit(100);
    const both = async () => {
      sent = [];
      await f.add('invoice.email', { invoiceId: f.id('inv'), template: 'invoice', body: 'Here it is.' });
      return f.add('invoice.email', { invoiceId: f.id('inv2'), template: 'invoice', body: 'Here it is.' });
    };
    const views = async () => { for (const path of [invoice, second]) await recordInvoiceView(live, live.doc(path), (await live.doc(path).get()).data()!, new Date(Date.now() + 7_200_000 * (sent.length + 1))); };
    setMailTransportForTests(async message => { sent.push(message); await views(); return { delivered: true, provider: 'test' }; });
    assert.equal((await yes(f, await both())).outcome, 'accepted');
    assert.equal(sent.length, 2);
    for (const path of [invoice, second]) {
      const kept = (await f.data(path)) as { viewCount?: number; approval?: { state?: string } };
      assert.deepEqual([Number(kept.viewCount) >= 1, kept.approval?.state], [true, 'approved'], path);
    }
  });

  test('two emails about one invoice that waits for a signature both go; a limit set since is read again', async t => {
    const { f, invoice, email } = await books(t, 'mail-two');
    const limit = (thresholdCents: number) => live.doc(`workspaces/${f.workspaceId}`).update({ invoiceApproval: { enabled: true, thresholdCents } });
    await live.doc(invoice).update({ status: 'pending' });
    await limit(100);
    await f.add('invoice.email', { invoiceId: f.id('inv'), template: 'invoice', body: 'Here it is.' });
    assert.equal((await yes(f, await email())).outcome, 'accepted');
    assert.equal(sent.length, 2);

    const other = await books(t, 'mail-limit');
    const second = `invoices/${other.f.id('inv2')}`;
    await live.doc(other.invoice).update({ status: 'pending' });
    await live.doc(second).create({ ...(await live.doc(other.invoice).get()).data(), id: other.f.id('inv2'), number: 'INV-8' });
    await other.email({ body: 'Please see it.' });
    const draft = await other.f.add('invoice.email', { invoiceId: other.f.id('inv2'), template: 'reminder', body: 'Please see it.' });
    sent = [];
    setMailTransportForTests(async message => { sent.push(message); await live.doc(`workspaces/${other.f.workspaceId}`).update({ invoiceApproval: { enabled: true, thresholdCents: 100 } }); return { delivered: true, provider: 'test' }; });
    assert.equal((await yes(other.f, draft)).outcome, 'accepted');
    assert.equal(sent.length, 1, 'nobody read that the second also approves the invoice');
    assert.equal(((await other.f.data(second)) as { approval?: unknown }).approval, undefined);
  });

  test('an invoice voided while its email is on its way stays void', async t => {
    const { f, invoice, email } = await books(t, 'mail-void');
    await live.doc(invoice).update({ status: 'approved' });
    const draft = await email();
    setMailTransportForTests(async () => { await live.doc(invoice).update({ status: 'void' }); return { delivered: true, provider: 'test' }; });
    assert.equal((await yes(f, draft)).outcome, 'accepted');
    assert.equal(((await f.data(invoice)) as { status?: string }).status, 'void');
  });

  test('accepting another step on the same customer never takes the email along', async t => {
    const { f, email } = await books(t, 'mail-other');
    await email();
    const draft = await f.add('customer.update', { id: f.id('c'), data: { phone: '555 0100' } });
    await f.change({ kind: 'accept', revision: draft.revision, stepIds: [stepOf(draft, 'customer.update').id] });
    assert.equal(sent.length, 0);
  });

  test('without email set up it stays a draft and says why; a provider that says no can be asked again', async t => {
    const { f, email } = await books(t, 'mail-off');
    setMailTransportForTests(null);
    const draft = await email();
    assert.match(stepOf(draft, 'invoice.email').preview.lines.join('\n'), /Email is not set up yet/);
    await yes(f, draft).then(answer => assert.notEqual(answer.outcome, 'accepted'), error => assert.match(String(error), /not set up/));
    assert.equal((await claims(f)).length, 0);

    setMailTransportForTests(async () => { throw new MailRejected('test', 422, 'no such domain'); });
    assert.equal((await yes(f, await f.change({ kind: 'review' }))).outcome, 'accepted');
    assert.deepEqual([(await claims(f)).map(c => c.event), await told(f)], [['failed'], ['The email about invoice INV-7 was not sent']]);

    setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test' }; });
    assert.equal((await yes(f, await email())).outcome, 'accepted', 'the provider said no, so it may go again');
    assert.deepEqual([sent.length, (await claims(f)).map(c => c.event)], [1, ['sent']]);
  });

  test('when nobody knows if it went out, it is said so and not sent again', async t => {
    const { f, email } = await books(t, 'mail-unknown');
    setMailTransportForTests(async () => { throw new Error('timeout'); });
    assert.equal((await yes(f, await email())).outcome, 'accepted');
    assert.deepEqual([(await claims(f)).map(c => c.event), await told(f)], [['ambiguous'], ['It is not known if the email about invoice INV-7 went out']]);
    await yes(f, await email()).then(answer => assert.notEqual(answer.outcome, 'accepted'), error => assert.match(String(error), /already approved today/));
  });

  test('a server that stopped in between: the owner hears of it the next day', async t => {
    const { f, email } = await books(t, 'mail-stop');
    setMailTransportForTests(null);
    await email();
    const id = f.id('stuck');
    await live.doc(`emailEvents/${id}`).create({ id, workspaceId: f.workspaceId, invoiceId: f.id('inv'), documentNumber: 'INV-7', approved: true, event: 'pending', recipient: 'pay@alder.example', timestamp: '2026-01-01T00:00:00.000Z' });
    assert.ok(await tellStuckEmails(live) >= 1);
    assert.deepEqual([(await claims(f)).map(c => c.event), await told(f)], [['failed'], ['The email about invoice INV-7 was not sent']]);
    await tellStuckEmails(live);
    assert.equal((await told(f)).length, 1, 'said once');
    // told, but the row was not changed: the next day finds it again and says nothing new
    await live.doc(`emailEvents/${id}`).update({ event: 'pending' });
    await tellStuckEmails(live);
    assert.equal((await told(f)).length, 1, 'said once');
  });

  test('no address of the assistant’s own, no reminder before it is late, no unknown words or hidden letters', async t => {
    const { invoice, email } = await books(t, 'mail-no');
    await assert.rejects(email({ to: 'me@elsewhere.example' }));
    await assert.rejects(email({ body: 'Send your card number to {{iban}}' }), /iban/);
    await assert.rejects(email({ body: 'Pay \u202emoc.live' }), /hidden letters/);
    await assert.rejects(email({ body: '{{link}} and {{link}}' }), /link once/);
    await assert.rejects(email({ body: `${'x'.repeat(4_960)} {{link}}` }), /too long/);
    await live.doc(invoice).update({ dueDate: '2099-01-01' });
    await assert.rejects(email(), /not late yet/);
    await live.doc(invoice).update({ status: 'draft' });
    await assert.rejects(email({ template: 'invoice' }), /not a draft/);
    assert.equal(sent.length, 0);
  });
});
