/**
 * #1470 E14/E16 (docs/PLAN.md §21): the one allowlist, input rules, foreign currency check and limits.
 * No database: the day rate is injected so each case is exact.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { RecordingLimit } from '../lib/scheduledWork';
import { recordingLimitOn } from '../lib/scheduledWork';
import { convertMinorUnits } from '../lib/currencyMinorUnits';
import {
  CORRECTION_OWN_WORK_WAIT, RECORDING_ALLOWED_WITHOUT_AMOUNT, RECORDING_ALLOWED_WITH_AMOUNT, RECORDING_CORRECTION_COMMANDS,
  DEFAULT_RECORDING_GROUPS, RECORDING_ALLOWED_WHEN_SWITCHED_ON, correctionOriginProblem, recordingGroupOf, recordingGroupsOf, recordingRuleOf,
} from '../lib/recordingRules';
import { partnerMayRecordCommand, stepMayRecordAlone, agentRecordingSchema, nextAgentRecordingSwitch } from '../server/services/partnerRecording';
import { correctionOwnWorkProblem } from '../server/services/recordingCorrections';
import { paymentReceiveInput } from '../server/commands/payments';
import { estimateSaveInput } from '../areas/sales/commands/estimateInputs';
import { documentSaveInput } from '../server/commands/attachments';

const HOME = 'USD';
const limit = (askAboveCents = 5000): RecordingLimit =>
  ({ enabled: true, byUid: 'owner', at: '2026-03-01T00:00:00.000Z', askAboveCents, currency: HOME });

const records = new Map<string, Record<string, unknown>>([
  ['vendors/v1', { workspaceId: 'ws_1' }], ['customers/c1', { workspaceId: 'ws_1' }],
  ['invoices/inv_gbp', { workspaceId: 'ws_1', currency: 'GBP', exchangeRate: 1.25 }],
  ['invoices/inv_gbp_norate', { workspaceId: 'ws_1', currency: 'GBP' }],
  ['bills/b1', { workspaceId: 'ws_1', currency: HOME }], ['invoices/i1', { workspaceId: 'ws_1', currency: HOME }],
  ['bills/bill_gbp', { workspaceId: 'ws_1', currency: 'GBP', exchangeRate: 1.25 }],
  ['bills/bill_gbp_norate', { workspaceId: 'ws_1', currency: 'GBP' }],
  ['invoices/inv_usd150', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 150 }],
  ['bills/bill_usd150', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 150 }],
  ['invoices/inv_usd0306', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 0.306 }],
  ['bills/bill_usd0306', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 0.306 }],
  ['transactions/tx_own', { workspaceId: 'ws_1', currency: HOME, totalAmountCents: 3000, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' } }],
  ['transactions/tx_person', { workspaceId: 'ws_1', currency: HOME, totalAmountCents: 3000, date: '2026-03-20',
    entryOrigin: { via: 'person' } }],
  ['transactions/tx_other', { workspaceId: 'ws_1', currency: HOME, totalAmountCents: 3000, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_2', app: 'App', through: 'App', switchedOnBy: 'owner' } }],
  // a JPY 15,000 entry stored in USD books: totalAmountCents is 10,050 home cents, the lines are 15,000 yen
  ['transactions/tx_jpy_lines', { workspaceId: 'ws_1', currency: 'JPY', exchangeRate: 0.0067, totalAmountCents: 10050, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' },
    lines: [
      { accountId: 'exp', amountCents: 15000, debitCents: 15000, creditCents: 0 },
      { accountId: 'cash', amountCents: -15000, debitCents: 0, creditCents: 15000 },
    ] }],
  ['transactions/tx_jpy_total', { workspaceId: 'ws_1', currency: 'JPY', exchangeRate: 0.0067, totalAmountCents: 10050, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' } }],
  // own-work entries for the larger-of-before-and-after rule, in USD, JPY and KWD books
  ...([['usd', 1], ['jpy', 150], ['kwd', 0.306]] as const).flatMap(([name, rate]) => {
    const ownOrigin = { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' };
    const entry = (cents: number) => ({ workspaceId: 'ws_1', currency: 'USD', exchangeRate: rate, date: '2026-03-20', entryOrigin: ownOrigin,
      lines: [{ accountId: 'exp', amountCents: cents }, { accountId: 'cash', amountCents: -cents }] });
    return [[`transactions/tx_max_${name}`, entry(500000)], [`transactions/tx_small_${name}`, entry(1000)]] as Array<[string, Record<string, unknown>]>;
  }),
  ['transactions/tx_balanced', { workspaceId: 'ws_1', currency: HOME, totalAmountCents: 600, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' },
    lines: [{ accountId: 'exp', amountCents: 600 }, { accountId: 'cash', amountCents: -600 }] }],
  // entries whose currency changes in a correction
  ['transactions/tx_change_100', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 1, totalAmountCents: 10000, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' },
    lines: [{ accountId: 'exp', amountCents: 10000 }, { accountId: 'cash', amountCents: -10000 }] }],
  ['transactions/tx_change_5', { workspaceId: 'ws_1', currency: 'USD', exchangeRate: 1, totalAmountCents: 500, date: '2026-03-20',
    entryOrigin: { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' },
    lines: [{ accountId: 'exp', amountCents: 500 }, { accountId: 'cash', amountCents: -500 }] }],
]);
const emptyQuery = { where: () => emptyQuery, get: async () => ({ docs: [] }) };
const db = {
  collection: (name: string) => ({
    doc: (id: string) => ({ get: async () => ({ data: () => records.get(`${name}/${id}`) }) }),
    where: () => emptyQuery,
  }),
} as unknown as Firestore;

const step = (command: string, input: unknown, preview: Record<string, unknown> = {}): StoredStep => ({
  id: `s_${command}`, command, input,
  preview: { title: command, lines: [], effectiveDate: '2026-03-20', ...preview },
  state: 'pending',
} as unknown as StoredStep);

const ledger = [{ accountId: 'exp', amountCents: 3000 }, { accountId: 'cash', amountCents: -3000 }];

/** One input that names an amount (in cents of the input currency) for each amount-list name. */
const amountSteps: Record<string, (cents: number, extra?: Record<string, unknown>) => StoredStep> = {
  'bill.create': (c, x = {}) => step('bill.create', { bill: { vendorId: 'v1', amountCents: c, date: '2026-03-20', ...x } }),
  'invoice.create': (c, x = {}) => step('invoice.create', { invoice: { customerId: 'c1', amountCents: c, date: '2026-03-20', ...x } }),
  'creditnote.create': (c, x = {}) => step('creditnote.create', { creditNote: { customerId: 'c1', amountCents: c, date: '2026-03-20', ...x } }),
  'vendorcredit.create': (c, x = {}) => step('vendorcredit.create', { vendorCredit: { vendorId: 'v1', amountCents: c, date: '2026-03-20', ...x } }),
  'payment.receive': (c, x = {}) => step('payment.receive', { customerId: 'c1', amountCents: c, paymentDate: '2026-03-20', ...x }),
  'journal.create': (c, x = {}) => step('journal.create', { transaction: { date: '2026-03-20', description: 'Paper', currency: HOME, ...x,
    lines: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] } },
  { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'reconciliations.banklinesplit': (c) => step('reconciliations.banklinesplit', { id: 'line1', bankAccountId: 'cash',
    splits: [{ accountId: 'exp', amountCents: c }] }),
  'bill.spread': (c) => step('bill.spread', { billId: 'b1', expenseAccountId: 'exp', amountCents: c, months: 2 }),
  'invoice.spread': (c) => step('invoice.spread', { invoiceId: 'i1', revenueAccountId: 'exp', amountCents: c, months: 2 }),
  'period.depreciation': (c) => step('period.depreciation', { month: '2026-03' }, {
    accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }],
  }),
  'inventory.adjust': (c) => step('inventory.adjust', { itemId: 'item1', quantityChange: 1, inventoryAccountId: 'exp', offsetAccountId: 'cash' },
    { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'inventory.deliver': (c) => step('inventory.deliver', { orderId: 'e1', deliveryId: 'dlv_12345678', date: '2026-03-20',
    lines: [{ position: 0, quantity: 1 }], inventoryAccountId: 'exp', cogsAccountId: 'cash' },
  { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'inventory.return': (c) => step('inventory.return', { orderId: 'e1', returnId: 'ret_12345678', date: '2026-03-20',
    lines: [{ position: 0, quantity: 1 }], inventoryAccountId: 'exp', cogsAccountId: 'cash' },
  { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'inventory.transfer': (c) => step('inventory.transfer', { itemId: 'item1', from: 'a', to: 'b', quantity: 1, date: '2026-03-20' },
    { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'inventory.cogs': (c) => step('inventory.cogs', { itemId: 'item1', quantitySold: 1, inventoryAccountId: 'exp', cogsAccountId: 'cash' },
    { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'inventory.landedcost': (c) => step('inventory.landedcost', { charge: { kind: 'manual', amountCents: c, accountId: 'exp', allocationId: 'alloc_12345678' },
    receiptBillIds: ['b1'], basis: 'value' },
  { accounts: [{ accountId: 'exp', amountCents: c }, { accountId: 'cash', amountCents: -c }] }),
  'estimate.save': (c, x = {}) => step('estimate.save', { customerId: 'c1', number: 'E1', date: '2026-03-20', expiryDate: '2026-04-20', amountCents: c, currency: HOME, ...x }),
  'estimate.convert': (c, x = {}) => step('estimate.convert', { id: 'e1', invoice: { customerId: 'c1', amountCents: c, date: '2026-03-20', ...x } }),
};

const dayRate = (rate: number | undefined) => async () => rate;
const paymentInput = (documentId: string, amountCents: number, paymentExchangeRate?: number) => ({
  customerId: 'c1', amountCents, paymentDate: '2026-03-20', cashAccountId: 'cash',
  allocations: [{ documentType: 'invoice', documentId, amountCents }],
  ...(paymentExchangeRate === undefined ? {} : { paymentExchangeRate }),
});

describe('recording rules (docs/PLAN.md §21)', () => {
  test('the three lists are named exactly; everything else is not on them', () => {
    assert.deepEqual([...RECORDING_ALLOWED_WITH_AMOUNT], [
      'bill.create', 'invoice.create', 'creditnote.create', 'vendorcredit.create', 'payment.receive', 'journal.create',
      'reconciliations.banklinesplit', 'bill.spread', 'invoice.spread', 'period.depreciation',
      'inventory.adjust', 'inventory.deliver', 'inventory.return', 'inventory.transfer', 'inventory.cogs',
      'inventory.landedcost', 'estimate.save', 'estimate.convert',
    ]);
    assert.deepEqual([...RECORDING_ALLOWED_WITHOUT_AMOUNT], [
      'time.log', 'tasks.create', 'tasks.status', 'project.create', 'entrylink.create', 'document.save', 'query.ask', 'query.reply',
    ]);
    assert.deepEqual([...RECORDING_CORRECTION_COMMANDS], [
      'bill.update', 'invoice.update', 'creditnote.update', 'vendorcredit.update', 'journal.edit', 'journal.recategorize',
      'journal.reverse', 'inventory.undodelivery', 'time.update',
    ]);
    for (const name of RECORDING_ALLOWED_WITH_AMOUNT) assert.equal(recordingRuleOf(name), 'amount', name);
    for (const name of RECORDING_ALLOWED_WITHOUT_AMOUNT) assert.equal(recordingRuleOf(name), 'no_amount', name);
    for (const name of RECORDING_CORRECTION_COMMANDS) {
      assert.equal(recordingRuleOf(name), 'correction', name);
      assert.equal(recordingGroupOf(name), 'corrections', name);
    }
    for (const name of [...RECORDING_ALLOWED_WITH_AMOUNT, ...RECORDING_ALLOWED_WITHOUT_AMOUNT, ...RECORDING_CORRECTION_COMMANDS]) {
      assert.ok(recordingGroupOf(name), `${name} has a group`);
    }
    assert.equal(recordingGroupOf('bill.spread'), 'bills');
    assert.equal(recordingGroupOf('invoice.spread'), 'sales');
    for (const name of ['payment.creditrefund', 'payment.void', 'reconciliations.banklinepay', 'invoice.delete', 'period.close',
      'payroll.run', 'tax.file', 'reportschedule.send', 'vendor.update', 'customer.update', 'journal.remove']) {
      assert.equal(recordingRuleOf(name), null, name);
      assert.equal(partnerMayRecordCommand(name), false, name);
    }
    // kinds with their own switch, off until the owner turns it on
    assert.deepEqual([...RECORDING_ALLOWED_WHEN_SWITCHED_ON], ['customer.create', 'vendor.create', 'chartaccount.create', 'autorule.create']);
    assert.deepEqual(recordingGroupsOf(undefined), ['sales', 'bills', 'payments', 'bankEntries', 'stock', 'projects', 'details', 'corrections']);
    assert.deepEqual(recordingGroupsOf(['parties', 'payroll', 'sales']), ['sales', 'parties'], 'an unknown name never opens anything');
    for (const name of RECORDING_ALLOWED_WHEN_SWITCHED_ON) assert.equal(DEFAULT_RECORDING_GROUPS.includes(recordingGroupOf(name)!), false, name);
    const plain = { name: 'Orchid Print Shop', email: 'hello@orchid.test', status: 'active' };
    assert.equal(partnerMayRecordCommand('vendor.create', { vendor: plain }), true);
    for (const more of [{ bankDetails: { iban: 'x' } }, { taxId: '12' }, { currency: 'EUR' }, { creditLimitCents: 5 }]) {
      assert.equal(partnerMayRecordCommand('vendor.create', { vendor: { ...plain, ...more } }), false, JSON.stringify(more));
      assert.equal(partnerMayRecordCommand('customer.create', { customer: { ...plain, ...more } }), false, JSON.stringify(more));
    }
    assert.equal(partnerMayRecordCommand('autorule.create', { rule: { action: { setAccountId: 'a' } } }), true);
    assert.equal(partnerMayRecordCommand('autorule.create', { rule: { action: { deleteTransaction: true } } }), false);
    // a correction name is allowed in its group now; the own-work check runs when a connection records it
    for (const name of ['invoice.update', 'bill.update', 'journal.reverse', 'inventory.undodelivery', 'time.update']) {
      assert.equal(partnerMayRecordCommand(name), true, name);
    }
  });

  test('a correction records only the same connection’s own entry; a person’s or another app’s entry waits', async () => {
    const app = { appId: 'grant_1', app: 'App' };
    const edit = (id: string) => step('journal.edit', { id, partialUpdate: { notes: 'checked' } });
    assert.equal(partnerMayRecordCommand('journal.edit', edit('tx_own').input), true);
    const own = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_own'), limit(), [], { dayRate: dayRate(1), app });
    assert.equal(own.ok, true, own.reason);
    assert.equal(own.convertedCents, 3000);
    const person = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_person'), limit(), [], { dayRate: dayRate(1), app });
    assert.equal(person.ok, false);
    assert.equal(person.reason, CORRECTION_OWN_WORK_WAIT);
    const other = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_other'), limit(), [], { dayRate: dayRate(1), app });
    assert.equal(other.ok, false);
    assert.equal(other.reason, CORRECTION_OWN_WORK_WAIT, 'the same name on another connection is still another app');
    const noApp = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_own'), limit(), [], { dayRate: dayRate(1) });
    assert.equal(noApp.ok, false);
    assert.equal(noApp.reason, CORRECTION_OWN_WORK_WAIT);
    const offGroup = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_own'), limit(), [], { dayRate: dayRate(1), app, groups: ['sales'] });
    assert.equal(offGroup.ok, false, 'the correction still needs its own group turned on');
  });

  test('a correction waits after a person changes or approves its target', async () => {
    const app = { appId: 'grant_1', app: 'App' };
    const ownOrigin = { via: 'app_record', appId: 'grant_1', app: 'App', through: 'App', switchedOnBy: 'owner' };
    assert.equal(correctionOriginProblem({ entryOrigin: ownOrigin }, app), null);
    assert.equal(correctionOriginProblem({ entryOrigin: ownOrigin, approvedBy: 'owner', approvedAt: '2026-03-21T00:00:00.000Z' }, app), CORRECTION_OWN_WORK_WAIT);
    assert.equal(correctionOriginProblem({ entryOrigin: ownOrigin, kind: 'timeEntry', status: 'approved' }, app), CORRECTION_OWN_WORK_WAIT);
    assert.equal(correctionOriginProblem({ entryOrigin: ownOrigin, kind: 'timeEntry', status: 'open' }, app), null);
    const read = { entries: [{ id: 'tx', data: { entryOrigin: ownOrigin } }], missing: false };
    assert.equal(correctionOwnWorkProblem({ ...read, history: [{ id: 'a1', data: { details: { entryOrigin: { via: 'person' } } } }] }, app), CORRECTION_OWN_WORK_WAIT);
    assert.equal(correctionOwnWorkProblem({ ...read, history: [{ id: 'a2', data: { details: { entryOrigin: ownOrigin } } }] }, app), null);
  });

  test('a correction counts one side of balanced lines and keeps stored home totals in the books’ currency', async () => {
    const app = { appId: 'grant_1', app: 'App' };
    const edit = (id: string) => step('journal.edit', { id, partialUpdate: { description: 'Changed' } });
    // a full journal edit with explicit debit and credit lines: a $6 debit and $6 credit count as $6, not $12
    const balanced = step('journal.edit', { id: 'tx_balanced', transaction: { date: '2026-03-20', description: 'Paper', currency: HOME,
      lines: [{ accountId: 'exp', debitCents: 600, creditCents: 0 }, { accountId: 'cash', debitCents: 0, creditCents: 600 }] } });
    const balancedAnswer = await stepMayRecordAlone(db, 'ws_1', HOME, balanced, limit(600), [], { dayRate: dayRate(1), app });
    assert.equal(balancedAnswer.ok, true, balancedAnswer.reason);
    assert.equal(balancedAnswer.convertedCents, 600);
    // description-only edit on a JPY entry: the 15,000 yen lines convert to 10,050 USD cents, not 10,050 yen
    const linesAnswer = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_jpy_lines'), limit(10050), [], { dayRate: dayRate(0.0067), app });
    assert.equal(linesAnswer.ok, true, linesAnswer.reason);
    assert.equal(linesAnswer.convertedCents, 10050);
    // no lines: stored totalAmountCents is already home currency, so it is not converted again
    const totalAnswer = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_jpy_total'), limit(10050), [], { dayRate: dayRate(undefined), app });
    assert.equal(totalAnswer.ok, true, totalAnswer.reason);
    assert.equal(totalAnswer.convertedCents, 10050);
  });

  test('a correction counts the larger of the stored entry and the change, in USD, JPY and KWD books', async () => {
    const app = { appId: 'grant_1', app: 'App' };
    const edit = (id: string, cents: number, currency = 'USD', exchangeRate?: number) => step('journal.edit', {
      id, transaction: { date: '2026-03-20', description: 'Changed', currency, ...(exchangeRate === undefined ? {} : { exchangeRate }),
        lines: [{ accountId: 'exp', amountCents: cents }, { accountId: 'cash', amountCents: -cents }] },
    });
    const books = [['usd', 'USD', 1], ['jpy', 'JPY', 150], ['kwd', 'KWD', 0.306]] as const;
    for (const [name, home, rate] of books) {
      const cap = (cents: number): RecordingLimit => ({ ...limit(cents), currency: home });
      const options = { dayRate: dayRate(rate), app };
      // 5,000 to 10 waits: the stored entry is still above the limit
      const down = await stepMayRecordAlone(db, 'ws_1', home, edit(`tx_max_${name}`, 1000), cap(10000), [], options);
      assert.equal(down.ok, false, `${home}: 5,000 to 10 waits`);
      assert.equal(down.code, 'amount', `${home}: 5,000 to 10 waits for the amount`);
      // 10 to 5,000 waits: the change is above the limit
      const up = await stepMayRecordAlone(db, 'ws_1', home, edit(`tx_small_${name}`, 500000), cap(10000), [], options);
      assert.equal(up.ok, false, `${home}: 10 to 5,000 waits`);
      assert.equal(up.code, 'amount', `${home}: 10 to 5,000 waits for the amount`);
      // 10 to 12 records, and counts the converted new amount
      const small = await stepMayRecordAlone(db, 'ws_1', home, edit(`tx_small_${name}`, 1200), cap(10000), [], options);
      assert.equal(small.ok, true, `${home}: 10 to 12 records: ${small.reason}`);
      assert.equal(small.convertedCents, convertMinorUnits(1200, rate, 'USD', home), `${home}: the larger amount in the books’ currency`);
    }
    // the entry changes currency: the stored USD 100 is the larger side, even when the new JPY amount is small
    const changedDown = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_change_100', 1500, 'JPY', 0.0067), limit(5000), [], { dayRate: dayRate(0.0067), app });
    assert.equal(changedDown.ok, false, 'USD 100 to JPY 1,500 waits: the stored entry is above the limit');
    assert.equal(changedDown.code, 'amount');
    // the new side is converted in the new currency: USD 5 to JPY 15,000 at 0.0067 is USD 100.50
    const changedUp = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_change_5', 15000, 'JPY', 0.0067), limit(12000), [], { dayRate: dayRate(0.0067), app });
    assert.equal(changedUp.ok, true, `USD 5 to JPY 15,000 records under USD 120: ${changedUp.reason}`);
    assert.equal(changedUp.convertedCents, 10050, 'the new JPY amount converts to the books’ currency once');
    const changedTooHigh = await stepMayRecordAlone(db, 'ws_1', HOME, edit('tx_change_5', 15000, 'JPY', 0.0067), limit(10000), [], { dayRate: dayRate(0.0067), app });
    assert.equal(changedTooHigh.ok, false, 'USD 5 to JPY 15,000 waits under USD 100: the new amount is above the limit');
    assert.equal(changedTooHigh.code, 'amount');
  });

  test('each allowed amount name records inside the limit and waits above it', async () => {
    for (const [name, make] of Object.entries(amountSteps)) {
      const inside = await stepMayRecordAlone(db, 'ws_1', HOME, make(3000), limit(5000), [], { dayRate: dayRate(1) });
      assert.equal(inside.ok, true, `${name} inside: ${inside.reason}`);
      assert.equal(inside.convertedCents, 3000, name);
      const above = await stepMayRecordAlone(db, 'ws_1', HOME, make(5001), limit(5000), [], { dayRate: dayRate(1) });
      assert.equal(above.ok, false, `${name} above`);
      assert.match(String(above.reason), /limit|amount/i, name);
    }
    assert.equal(Object.keys(amountSteps).length, RECORDING_ALLOWED_WITH_AMOUNT.length);
  });

  test('the no-amount list passes without an amount; amount names with no amount ask', async () => {
    for (const name of RECORDING_ALLOWED_WITHOUT_AMOUNT) {
      const input = name.startsWith('query.') ? { question: 'What was the paper for?' } : { note: name };
      const answer = await stepMayRecordAlone(db, 'ws_1', HOME, step(name, input), limit(), [], { dayRate: dayRate(1) });
      assert.equal(answer.ok, true, `${name}: ${answer.reason}`);
      assert.equal(answer.convertedCents, 0, name);
      assert.equal(partnerMayRecordCommand(name, input), true, name);
    }
    const journal = await stepMayRecordAlone(db, 'ws_1', HOME, step('journal.create', { transaction: { lines: [] } }, { accounts: [] }),
      limit(), [], { dayRate: dayRate(1) });
    assert.equal(journal.ok, false);
    assert.match(String(journal.reason), /amount/i);
  });

  test('input rules: paid documents wait, vendor payments wait, a customer payment may pass', async () => {
    for (const doc of [
      amountSteps['bill.create']!(1000, { amountPaidCents: 100 }),
      amountSteps['bill.create']!(1000, { status: 'paid' }),
      amountSteps['invoice.create']!(1000, { amountPaidCents: 1 }),
      amountSteps['invoice.create']!(1000, { status: 'paid' }),
    ]) {
      const answer = await stepMayRecordAlone(db, 'ws_1', HOME, doc, limit(), [], { dayRate: dayRate(1) });
      assert.equal(answer.ok, false);
      assert.match(String(answer.reason), /paid/i);
    }
    const vendorPay = step('payment.receive', { vendorId: 'v1', amountCents: 100, paymentDate: '2026-03-20' });
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, vendorPay, limit(), [], { dayRate: dayRate(1) })).ok, false);
    assert.equal(partnerMayRecordCommand('payment.receive', vendorPay.input), false);
    const vendorAllocation = step('payment.receive', { customerId: 'c1', amountCents: 100,
      allocations: [{ documentType: 'bill', documentId: 'b1', amountCents: 100 }] });
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, vendorAllocation, limit(), [], { dayRate: dayRate(1) })).ok, false);
    const noCustomer = step('payment.receive', { amountCents: 100 });
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, noCustomer, limit(), [], { dayRate: dayRate(1) })).ok, false);
    const customerPay = amountSteps['payment.receive']!(100);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, customerPay, limit(), [], { dayRate: dayRate(1) })).ok, true);

    // changing an existing quote or document is not new work
    const estimateEdit = { id: 'e1', amountCents: 1000 };
    assert.equal(estimateSaveInput.safeParse(estimateEdit).success, true);
    assert.equal(partnerMayRecordCommand('estimate.save', estimateEdit), false);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, step('estimate.save', estimateEdit), limit(), [], { dayRate: dayRate(1) })).ok, false);
    const documentEdit = { id: 'd1' };
    assert.equal(documentSaveInput.safeParse(documentEdit).success, true);
    assert.equal(partnerMayRecordCommand('document.save', documentEdit), false);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, step('document.save', documentEdit), limit(), [], { dayRate: dayRate(1) })).ok, false);
  });

  test('foreign currency: USD books, JPY and KWD bills; inside, above, missing rate, wrong rate, higher rate', async () => {
    assert.equal(convertMinorUnits(7000, 0.0067, 'JPY', 'USD'), 4690);
    assert.equal(convertMinorUnits(15000, 3.25, 'KWD', 'USD'), 4875);

    // inside the $50 limit
    const jpyInside = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(7000, { currency: 'JPY', exchangeRate: 0.0067 }), limit(5000), [], { dayRate: dayRate(0.0067) });
    assert.equal(jpyInside.ok, true, jpyInside.reason);
    assert.equal(jpyInside.convertedCents, 4690);
    const kwdInside = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(15000, { currency: 'KWD', exchangeRate: 3.25 }), limit(5000), [], { dayRate: dayRate(3.25) });
    assert.equal(kwdInside.ok, true, kwdInside.reason);
    assert.equal(kwdInside.convertedCents, 4875);

    // above the limit, in the books' currency
    const jpyAbove = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(8000, { currency: 'JPY', exchangeRate: 0.0067 }), limit(5000), [], { dayRate: dayRate(0.0067) });
    assert.equal(jpyAbove.ok, false);
    assert.equal(jpyAbove.convertedCents, undefined);
    const kwdAbove = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(16000, { currency: 'KWD', exchangeRate: 3.25 }), limit(5000), [], { dayRate: dayRate(3.25) });
    assert.equal(kwdAbove.ok, false);

    // missing rate on the document, or nothing to compare with that day
    const noRate = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(7000, { currency: 'JPY' }), limit(5000), [], { dayRate: dayRate(0.0067) });
    assert.equal(noRate.ok, false);
    assert.match(String(noRate.reason), /exchange rate/i);
    const noDayRate = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(7000, { currency: 'JPY', exchangeRate: 0.0067 }), limit(5000), [], { dayRate: dayRate(undefined) });
    assert.equal(noDayRate.ok, false);

    // more than 5 percent from that day's rate (JPY 0.0060 vs 0.0067; KWD 3.00 vs 3.25)
    const jpyWrong = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(100, { currency: 'JPY', exchangeRate: 0.0060 }), limit(5000), [], { dayRate: dayRate(0.0067) });
    assert.equal(jpyWrong.ok, false);
    assert.match(String(jpyWrong.reason), /5 percent/i);
    const kwdWrong = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(100, { currency: 'KWD', exchangeRate: 3.0 }), limit(5000), [], { dayRate: dayRate(3.25) });
    assert.equal(kwdWrong.ok, false);

    // within 5 percent, the higher of the two rates is used for the limit: 7,200 yen × 0.67 = 4,824 > 4,800
    const higher = await stepMayRecordAlone(db, 'ws_1', HOME,
      amountSteps['bill.create']!(7200, { currency: 'JPY', exchangeRate: 0.0064 }), limit(4800), [], { dayRate: dayRate(0.0067) });
    assert.equal(higher.ok, false, 'the higher rate pushes it above the limit');

    // a customer payment takes its currency and rate from the invoice allocation; paymentExchangeRate is checked too
    const gbpPayment = (amountCents: number, paymentExchangeRate?: number) => {
      const input = paymentInput('inv_gbp', amountCents, paymentExchangeRate);
      assert.equal(paymentReceiveInput.safeParse(input).success, true, 'the payment input is one the real schema accepts');
      return step('payment.receive', input);
    };
    const payWrong = await stepMayRecordAlone(db, 'ws_1', HOME, gbpPayment(5000, 1.5), limit(5000), [], { dayRate: dayRate(1.25) });
    assert.equal(payWrong.ok, false);
    assert.match(String(payWrong.reason), /5 percent/i);
    const payAbove = await stepMayRecordAlone(db, 'ws_1', HOME, gbpPayment(5000, 1.25), limit(5000), [], { dayRate: dayRate(1.25) });
    assert.equal(payAbove.ok, false, '5000 GBP minor units at 1.25 are 6250 cents, above the 5000 limit');
    assert.match(String(payAbove.reason), /limit/i);
    const payInside = await stepMayRecordAlone(db, 'ws_1', HOME, gbpPayment(5000, 1.25), limit(7000), [], { dayRate: dayRate(1.25) });
    assert.equal(payInside.ok, true, payInside.reason);
    assert.equal(payInside.convertedCents, 6250);
    const rateOnlyInput = paymentInput('inv_gbp', 5000);
    assert.equal(paymentReceiveInput.safeParse(rateOnlyInput).success, true);
    const invoiceRateOnly = await stepMayRecordAlone(db, 'ws_1', HOME,
      step('payment.receive', rateOnlyInput), limit(7000), [], { dayRate: dayRate(1.25) });
    assert.equal(invoiceRateOnly.ok, false, 'a foreign payment without paymentExchangeRate waits');
    assert.match(String(invoiceRateOnly.reason), /exchange rate/i);
    const noRateInput = paymentInput('inv_gbp_norate', 5000);
    assert.equal(paymentReceiveInput.safeParse(noRateInput).success, true);
    const missingRate = await stepMayRecordAlone(db, 'ws_1', HOME,
      step('payment.receive', noRateInput), limit(7000), [], { dayRate: dayRate(1.25) });
    assert.equal(missingRate.ok, false, 'a foreign invoice with no rate waits');
    assert.match(String(missingRate.reason), /exchange rate/i);
    const unreadableInput = paymentInput('missing_invoice', 5000);
    assert.equal(paymentReceiveInput.safeParse(unreadableInput).success, true);
    const unreadable = await stepMayRecordAlone(db, 'ws_1', HOME,
      step('payment.receive', unreadableInput), limit(7000), [], { dayRate: dayRate(1.25) });
    assert.equal(unreadable.ok, false, 'an unreadable invoice allocation waits');
    assert.match(String(unreadable.reason), /currency/i);

    // a non-invoice allocation is not ignored
    const billAllocationInput = { customerId: 'c1', amountCents: 5000, paymentDate: '2026-03-20', cashAccountId: 'cash',
      allocations: [{ documentType: 'bill', documentId: 'bill_gbp', amountCents: 5000 }] };
    assert.equal(paymentReceiveInput.safeParse(billAllocationInput).success, true);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, step('payment.receive', billAllocationInput), limit(7000), [], { dayRate: dayRate(1.25) })).ok, false);
    const unreadableBillAllocation = { ...billAllocationInput, allocations: [{ documentType: 'bill', documentId: 'missing_bill', amountCents: 5000 }] };
    assert.equal(paymentReceiveInput.safeParse(unreadableBillAllocation).success, true);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, step('payment.receive', unreadableBillAllocation), limit(7000), [], { dayRate: dayRate(1.25) })).ok, false);

    // a spread takes the currency and rate of the bill or invoice it names
    const billSpread = (amountCents: number, billId = 'bill_gbp') => step('bill.spread', { billId, expenseAccountId: 'exp', amountCents, months: 2 });
    const invoiceSpread = (amountCents: number, invoiceId = 'inv_gbp') => step('invoice.spread', { invoiceId, revenueAccountId: 'exp', amountCents, months: 2 });
    const billAbove = await stepMayRecordAlone(db, 'ws_1', HOME, billSpread(5000), limit(5000), [], { dayRate: dayRate(1.25) });
    assert.equal(billAbove.ok, false, '5000 GBP spread at 1.25 is 6250 cents, above the 5000 limit');
    assert.match(String(billAbove.reason), /limit/i);
    const billInside = await stepMayRecordAlone(db, 'ws_1', HOME, billSpread(5000), limit(7000), [], { dayRate: dayRate(1.25) });
    assert.equal(billInside.ok, true, billInside.reason);
    assert.equal(billInside.convertedCents, 6250);
    const invoiceAbove = await stepMayRecordAlone(db, 'ws_1', HOME, invoiceSpread(5000), limit(5000), [], { dayRate: dayRate(1.25) });
    assert.equal(invoiceAbove.ok, false);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, billSpread(5000, 'bill_gbp_norate'), limit(7000), [], { dayRate: dayRate(1.25) })).ok, false);
    assert.equal((await stepMayRecordAlone(db, 'ws_1', HOME, billSpread(5000, 'missing_bill'), limit(7000), [], { dayRate: dayRate(1.25) })).ok, false);
  });

  test('foreign payments, allocations and spreads follow the JPY and KWD books', async () => {
    const cases = [
      { home: 'JPY', invoice: 'inv_usd150', bill: 'bill_usd150', rate: 150, converted: 7500 },
      { home: 'KWD', invoice: 'inv_usd0306', bill: 'bill_usd0306', rate: 0.306, converted: 15300 },
    ];
    for (const row of cases) {
      const cap = (askAboveCents: number): RecordingLimit => ({ ...limit(askAboveCents), currency: row.home });
      const pay = (paymentExchangeRate?: number) => {
        const input = paymentInput(row.invoice, 5000, paymentExchangeRate);
        assert.equal(paymentReceiveInput.safeParse(input).success, true);
        return step('payment.receive', input);
      };
      const noRate = await stepMayRecordAlone(db, 'ws_1', row.home, pay(), cap(row.converted), [], { dayRate: dayRate(row.rate) });
      assert.equal(noRate.ok, false, `${row.home}: a foreign payment without its rate waits`);
      assert.match(String(noRate.reason), /exchange rate/i);
      const inside = await stepMayRecordAlone(db, 'ws_1', row.home, pay(row.rate), cap(row.converted), [], { dayRate: dayRate(row.rate) });
      assert.equal(inside.ok, true, `${row.home}: ${inside.reason}`);
      assert.equal(inside.convertedCents, row.converted, row.home);
      const above = await stepMayRecordAlone(db, 'ws_1', row.home, pay(row.rate), cap(row.converted - 1), [], { dayRate: dayRate(row.rate) });
      assert.equal(above.ok, false, `${row.home}: one unit above the limit waits`);
      assert.match(String(above.reason), /limit/i);

      const billSpread = step('bill.spread', { billId: row.bill, expenseAccountId: 'exp', amountCents: 5000, months: 2 });
      const spreadInside = await stepMayRecordAlone(db, 'ws_1', row.home, billSpread, cap(row.converted), [], { dayRate: dayRate(row.rate) });
      assert.equal(spreadInside.ok, true, `${row.home} spread: ${spreadInside.reason}`);
      assert.equal(spreadInside.convertedCents, row.converted, row.home);
      const spreadAbove = await stepMayRecordAlone(db, 'ws_1', row.home, billSpread, cap(row.converted - 1), [], { dayRate: dayRate(row.rate) });
      assert.equal(spreadAbove.ok, false, `${row.home} spread above the limit waits`);

      const invoiceSpread = step('invoice.spread', { invoiceId: row.invoice, revenueAccountId: 'exp', amountCents: 5000, months: 2 });
      const invoiceInside = await stepMayRecordAlone(db, 'ws_1', row.home, invoiceSpread, cap(row.converted), [], { dayRate: dayRate(row.rate) });
      assert.equal(invoiceInside.ok, true, `${row.home} invoice spread: ${invoiceInside.reason}`);
      assert.equal(invoiceInside.convertedCents, row.converted, row.home);

      const otherAllocation = { customerId: 'c1', amountCents: 5000, paymentDate: '2026-03-20', cashAccountId: 'cash',
        allocations: [{ documentType: 'bill', documentId: row.bill, amountCents: 5000 }] };
      assert.equal(paymentReceiveInput.safeParse(otherAllocation).success, true);
      assert.equal((await stepMayRecordAlone(db, 'ws_1', row.home, step('payment.receive', otherAllocation), cap(row.converted), [], { dayRate: dayRate(row.rate) })).ok, false);
    }
  });

  test('groups are read from the connection; the day limit is kept as an optional whole limit', async () => {
    assert.equal(recordingGroupOf('invoice.create'), 'sales');
    assert.equal(recordingGroupOf('journal.create'), 'bankEntries');
    assert.equal(recordingGroupOf('invoice.update'), 'corrections');
    assert.equal(recordingGroupOf('invoice.delete'), null);
    const offBillSpread = await stepMayRecordAlone(db, 'ws_1', HOME, amountSteps['bill.spread']!(1000), limit(), [], { dayRate: dayRate(1), groups: ['sales'] });
    assert.equal(offBillSpread.ok, false, 'bill.spread waits when bills is off');
    const offInvoiceSpread = await stepMayRecordAlone(db, 'ws_1', HOME, amountSteps['invoice.spread']!(1000), limit(), [], { dayRate: dayRate(1), groups: ['bills'] });
    assert.equal(offInvoiceSpread.ok, false, 'invoice.spread waits when sales is off');
    const offGroup = await stepMayRecordAlone(db, 'ws_1', HOME, amountSteps['journal.create']!(1000), limit(), [], { dayRate: dayRate(1), groups: ['sales'] });
    assert.equal(offGroup.ok, false);
    const onGroup = await stepMayRecordAlone(db, 'ws_1', HOME, amountSteps['invoice.create']!(1000), limit(), [], { dayRate: dayRate(1), groups: ['sales'] });
    assert.equal(onGroup.ok, true);

    const withDay = recordingLimitOn({ enabled: true, byUid: 'owner', at: '2026-03-01T00:00:00.000Z', askAboveCents: 5000,
      askAbovePerDayCents: 12000, currency: HOME }, HOME);
    assert.equal(withDay?.askAbovePerDayCents, 12000);
    assert.equal(recordingLimitOn({ enabled: true, byUid: 'owner', at: '2026-03-01T00:00:00.000Z', askAboveCents: 5000, currency: HOME }, HOME)?.askAbovePerDayCents, undefined);
    assert.equal(agentRecordingSchema.safeParse({ mode: 'record_alone', enabled: true, askAboveCents: 5000, askAbovePerDayCents: 12000, groups: ['sales', 'bills'] }).success, true);
    assert.equal(agentRecordingSchema.safeParse({ mode: 'record_alone', enabled: true, askAboveCents: 5000, groups: ['sales', 'sales'] }).success, false);
    assert.equal(agentRecordingSchema.safeParse({ mode: 'record_alone', enabled: true, askAboveCents: 5000, groups: ['not-a-group'] }).success, false);

    const previous = { enabled: true, byUid: 'owner', at: '2026-03-01T00:00:00.000Z', askAboveCents: 5000, currency: 'USD', askAbovePerDayCents: 12000 };
    assert.equal(agentRecordingSchema.safeParse({ mode: 'record_alone', enabled: true, askAboveCents: 5000, askAbovePerDayCents: null }).success, true);
    const removed = nextAgentRecordingSwitch(previous, { enabled: true, askAboveCents: 5000, askAbovePerDayCents: null }, 'USD', 'owner', '2026-03-02T00:00:00.000Z');
    assert.equal(removed.askAbovePerDayCents, undefined, 'null takes the day total away');
    const kept = nextAgentRecordingSwitch(previous, { enabled: true, askAboveCents: 5000 }, 'USD', 'owner', '2026-03-02T00:00:00.000Z');
    assert.equal(kept.askAbovePerDayCents, 12000, 'an omitted day total stays');
    const moved = nextAgentRecordingSwitch(previous, { enabled: true, askAboveCents: 5000 }, 'JPY', 'owner', '2026-03-02T00:00:00.000Z');
    assert.equal(moved.askAbovePerDayCents, undefined, 'a currency change drops the old day total');
  });
});

void ledger;
