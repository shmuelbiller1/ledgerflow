/**
 * TB-13 (#2086): the three account states the owner's test books accepted without a word.
 *
 * 1. a bank account that still holds money is archived, so the money has no account a picker offers;
 * 2. what customers owe is given another kind while invoices are open on it;
 * 3. a payment is put into an expense account as its money side.
 *
 * The first two are read in `chartaccount.update` where the change is saved (the balance from the same place the
 * reports read it, `balancesAsOf`, and the open invoices from their own rows); the third is refused inside the
 * payment save, so no route reaches past it. The figures below are worked by hand in the run's own currency
 * (USD, and the same test again on yen and dinar books).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { chartAccountUpdateCommand } from '../server/commands/chartAccounts';
import { paymentReceiveCommand } from '../server/commands/payments';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { expectedMoney } from './helpers/currencyExpectations';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { archiveMoneyProblem, receivableKindProblem } from '../areas/accounting/domain/accountGuards';

const OWNER = 'owner-1';
const WS = 'ws-tb13';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [chartAccountUpdateCommand];
const PAYMENTS: AnyCommandDefinition[] = [paymentReceiveCommand];

/** A bank account holding 125000 minor units, an open invoice on the receivable account, and a second bank with nothing. */
function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY,
    members: [OWNER], roles: { [OWNER]: 'owner' },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('idle'), name: 'Old Harbor Bank', type: 'asset', category: 'Cash', code: '1020' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  // 125000 minor units came into the bank: the account holds that much, debit positive
  db.seed(`transactions/${id('t1')}`, {
    workspaceId: WS, uid: OWNER, date: '2020-02-10', status: 'completed', description: 'First sale',
    lines: [{ accountId: id('bank'), amountCents: 125000 }, { accountId: id('sales'), amountCents: -125000 }],
  });
  db.seed(`invoices/${id('inv')}`, {
    workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status: 'sent',
    date: '2020-02-11', arAccountId: id('ar'),
  });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

test('TB-13: a bank account that still holds money is not archived, and the refusal says how much', async () => {
  const h = await harness();
  try {
    const refused = await h.run(OWNER, 'chartaccount.update', { id: id('bank'), archived: true });
    const answer = await refused.json() as { error?: string; message?: string; code?: string };
    assert.equal(refused.status, 409, JSON.stringify(answer));
    assert.equal(answer.code, 'CONFLICT');
    const words = String(answer.error ?? answer.message ?? '');
    assert.match(words, /still holds/);
    assert.ok(words.includes(expectedMoney(125000)), `the amount in the books' currency: ${words}`);
    assert.doesNotMatch(words, /undefined|null|\[object|NaN/, 'no internal words reach the person');
    assert.equal(h.db.read(`chartAccounts/${id('bank')}`)?.isArchived, undefined, 'nothing was archived');
    // but the same account is archived once the money has moved out
    h.db.seed(`transactions/${id('t2')}`, {
      workspaceId: WS, uid: OWNER, date: '2020-03-01', status: 'completed', description: 'Moved to the other bank',
      lines: [{ accountId: id('bank'), amountCents: -125000 }, { accountId: id('idle'), amountCents: 125000 }],
    });
    const emptied = await h.run(OWNER, 'chartaccount.update', { id: id('bank'), archived: true });
    assert.equal(emptied.status, 200, await emptied.text());
    assert.equal(h.db.read(`chartAccounts/${id('bank')}`)?.isArchived, true);
    // the account that now holds the money is the one refused
    assert.equal((await h.run(OWNER, 'chartaccount.update', { id: id('idle'), archived: true })).status, 409);
  } finally { await h.close(); }
});

test('TB-13: money is not hidden in a plain account either, and an account with nothing archives quietly', async () => {
  const h = await harness();
  try {
    const idle = await h.run(OWNER, 'chartaccount.update', { id: id('idle'), archived: true });
    assert.equal(idle.status, 200, await idle.text());
    // a revenue account with history is not a cash account: archiving it moves no money, so it stays allowed
    const sales = await h.run(OWNER, 'chartaccount.update', { id: id('sales'), archived: true });
    assert.equal(sales.status, 200, await sales.text());
  } finally { await h.close(); }
});

test('TB-13: the receivable account keeps its kind while invoices are open on it', async () => {
  const h = await harness();
  try {
    const refused = await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'other_asset' });
    const answer = await refused.json() as { error?: string; message?: string; code?: string };
    assert.equal(refused.status, 409, JSON.stringify(answer));
    assert.equal(answer.code, 'CONFLICT');
    const words = String(answer.error ?? answer.message ?? '');
    assert.match(words, /1 open invoice is/);
    assert.match(words, /what customers owe you/);
    assert.equal(h.db.read(`chartAccounts/${id('ar')}`)?.subtype, undefined, 'the kind did not change');
    // the same kind, said again, is no change; another account's kind is not what invoices stand on
    assert.equal((await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'receivable' })).status, 200);
    assert.equal((await h.run(OWNER, 'chartaccount.update', { id: id('idle'), subtype: 'savings' })).status, 200);
  } finally { await h.close(); }
});

test('TB-13: once the invoices are paid or closed, the kind may change', async () => {
  const h = await harness();
  try {
    for (const status of ['paid', 'void']) {
      h.db.seed(`invoices/${id('inv')}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status, date: '2020-02-11', arAccountId: id('ar'),
      });
      const changed = await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'other_asset' });
      assert.equal(changed.status, 200, `${status}: ${await changed.text()}`);
      h.db.seed(`chartAccounts/${id('ar')}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' });
    }
  } finally { await h.close(); }
});

test('TB-13: an invoice that names no receivable account stands where the posting puts it', async () => {
  const h = await commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      // a retainage account filed under Receivables with a lower code, as a builder's books have
      db.seed(`chartAccounts/${id('retainage')}`, {
        workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('retainage'), name: 'Retainage Receivable',
        type: 'asset', category: 'Receivables', code: '1090',
      });
      // the invoice names no account of its own: the posting puts it on Accounts Receivable (1100), not on 1090
      db.seed(`invoices/${id('inv')}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status: 'sent', date: '2020-02-11',
      });
    },
  });
  try {
    const retainage = await h.run(OWNER, 'chartaccount.update', { id: id('retainage'), subtype: 'other_asset' });
    assert.equal(retainage.status, 200, `the retained account holds no open invoice: ${await retainage.text()}`);
    const receivable = await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'other_asset' });
    assert.equal(receivable.status, 409, 'the invoice stands on the ordinary receivable account');
    const answer = await receivable.json() as { message?: string };
    assert.match(String(answer.message), /1 open invoice is/);
  } finally { await h.close(); }
});

test("TB-13: the invoice keeps standing on the account its own posting used, after the books' default moves", async () => {
  const h = await commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      db.seed(`chartAccounts/${id('retainage')}`, {
        workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('retainage'), name: 'Retainage Receivable',
        type: 'asset', category: 'Receivables', code: '1090',
      });
      // the books' default receivable is moved to the retainage account after the invoice was issued
      db.seed(`workspaces/${WS}`, {
        uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY,
        members: [OWNER], roles: { [OWNER]: 'owner' }, defaultAccountMappings: { receivable: id('retainage') },
      });
      // the invoice names no account; its own posting put the debt on Accounts Receivable (1100)
      db.seed(`invoices/${id('inv')}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status: 'sent', date: '2020-02-11',
      });
      db.seed(`transactions/${id('accrual')}`, {
        workspaceId: WS, uid: OWNER, date: '2020-02-11', status: 'completed', type: 'invoice-accrual',
        metadata: { type: 'invoice-accrual', invoiceId: id('inv') },
        lines: [{ accountId: id('ar'), amountCents: 30000 }, { accountId: id('sales'), amountCents: -30000 }],
      });
    },
  });
  try {
    const refused = await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'other_asset' });
    const answer = await refused.json() as { message?: string };
    assert.equal(refused.status, 409, `the invoice still stands on 1100: ${JSON.stringify(answer)}`);
    assert.match(String(answer.message), /1 open invoice is/);
    // and the account the default points at holds nothing: its kind may change
    assert.equal((await h.run(OWNER, 'chartaccount.update', { id: id('retainage'), subtype: 'other_asset' })).status, 200);
  } finally { await h.close(); }
});

test('TB-13: the kind and the category leaving in one update still cannot take open invoices with them', async () => {
  const h = await commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      // an account that says what customers owe by its kind *and* by its category and name (codex review's books)
      db.seed(`chartAccounts/${id('cust')}`, {
        workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('cust'), name: 'Customer balances',
        type: 'asset', category: 'Receivables', code: '1120', subtype: 'receivable',
      });
      db.seed(`invoices/${id('inv')}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status: 'sent', date: '2020-02-11',
      });
      db.seed(`transactions/${id('accrual')}`, {
        workspaceId: WS, uid: OWNER, date: '2020-02-11', status: 'completed', type: 'invoice-accrual',
        metadata: { type: 'invoice-accrual', invoiceId: id('inv') },
        lines: [{ accountId: id('cust'), amountCents: 30000 }, { accountId: id('sales'), amountCents: -30000 }],
      });
    },
  });
  try {
    // neither field alone is what held the invoices: the save is read as the account it leaves behind
    const together = await h.run(OWNER, 'chartaccount.update', { id: id('cust'), subtype: null, category: 'Other Assets' });
    const answer = await together.json() as { message?: string };
    assert.equal(together.status, 409, JSON.stringify(answer));
    assert.match(String(answer.message), /1 open invoice is/);
    // the kind is not what held them on its own — its category still says what customers owe — so the name and the
    // category leaving with it is refused as the same save, and the kind alone is read as the account it leaves
    const alone = await h.run(OWNER, 'chartaccount.update', { id: id('cust'), subtype: null });
    assert.equal(alone.status, 200, `the category still says Receivables: ${await alone.text()}`);
    const renamed = await h.run(OWNER, 'chartaccount.update', { id: id('cust'), name: 'Office equipment' });
    assert.equal(renamed.status, 200, `the category still says Receivables: ${await renamed.text()}`);
    const byCategory = await h.run(OWNER, 'chartaccount.update', { id: id('cust'), category: 'Other Assets' });
    assert.equal(byCategory.status, 409, JSON.stringify(await byCategory.clone().json()));
  } finally { await h.close(); }
});

test('TB-13: an accrual its reversal cancelled no longer says where the debt stands', async () => {
  const h = await commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      db.seed(`chartAccounts/${id('ar2')}`, {
        workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('ar2'), name: 'Accounts Receivable (new)',
        type: 'asset', category: 'Receivables', code: '1110',
      });
      db.seed(`invoices/${id('inv')}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-1', amountCents: 30000, status: 'sent', date: '2020-02-11',
      });
      // reposted after the receivable moved: the old accrual and its reversal, then the one that stands
      db.seed(`transactions/${id('accrual-old')}`, {
        workspaceId: WS, uid: OWNER, date: '2020-02-11', status: 'completed', type: 'invoice-accrual',
        metadata: { type: 'invoice-accrual', invoiceId: id('inv') },
        lines: [{ accountId: id('ar'), amountCents: 30000 }, { accountId: id('sales'), amountCents: -30000 }],
      });
      db.seed(`transactions/${id('reversal')}`, {
        workspaceId: WS, uid: OWNER, date: '2020-02-12', status: 'completed', type: 'invoice-accrual-reversal',
        metadata: { type: 'invoice-reversal', isReversal: true, reversesTxId: id('accrual-old'), invoiceId: id('inv') },
        lines: [{ accountId: id('ar'), amountCents: -30000 }, { accountId: id('sales'), amountCents: 30000 }],
      });
      db.seed(`transactions/${id('accrual-new')}`, {
        workspaceId: WS, uid: OWNER, date: '2020-02-13', status: 'completed', type: 'invoice-accrual',
        metadata: { type: 'invoice-accrual', invoiceId: id('inv') },
        lines: [{ accountId: id('ar2'), amountCents: 30000 }, { accountId: id('sales'), amountCents: -30000 }],
      });
    },
  });
  try {
    // the account that holds the debt today keeps its kind
    const current = await h.run(OWNER, 'chartaccount.update', { id: id('ar2'), subtype: 'other_asset' });
    const answer = await current.json() as { message?: string };
    assert.equal(current.status, 409, JSON.stringify(answer));
    assert.match(String(answer.message), /1 open invoice is/);
    // the one the reversal emptied may change: nothing stands on it any more
    const former = await h.run(OWNER, 'chartaccount.update', { id: id('ar'), subtype: 'other_asset' });
    assert.equal(former.status, 200, JSON.stringify(await former.clone().json()));
  } finally { await h.close(); }
});

test('TB-13: the two guards are pure, so their words are worked out on their own', () => {
  // the literals are read as written: an account's `type` is a closed list, so a bare `string` is not an account
  const bank = { id: 'acct_bn', name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' } as const;
  // a cash account holding money: refused, in the books' currency
  const holding = archiveMoneyProblem(bank, 98765, TEST_CURRENCY);
  assert.ok(holding?.includes(expectedMoney(98765)), String(holding));
  assert.equal(archiveMoneyProblem(bank, 0, TEST_CURRENCY), null, 'an empty account is archived quietly');
  assert.equal(archiveMoneyProblem({ ...bank, type: 'income', category: 'Revenue', name: 'Sales' }, 98765, TEST_CURRENCY), null,
    'a revenue account with a history holds no money to move');

  const ar = { id: 'acct_ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' } as const;
  assert.match(String(receivableKindProblem(ar, 'other_asset', 3)), /3 open invoices are/);
  assert.equal(receivableKindProblem(ar, 'other_asset', 0), null, 'nothing open: the kind may change');
  assert.equal(receivableKindProblem(ar, null, 3), null, 'taking the kind back is not giving it another one');
  assert.equal(receivableKindProblem(ar, 'receivable', 3), null, 'saying the same kind again is no change');
  assert.equal(receivableKindProblem({ ...ar, type: 'liability', category: 'Payables', name: 'Accounts Payable' }, 'credit_card', 3), null,
    'what suppliers are owed is a different question');
});

/**
 * TB-13 (3): the money side of a payment is never a profit-and-loss account. It is refused inside the payment save,
 * so the screen, the route, Flo and a connected app all get the same answer.
 */
const PAY_WS = 'ws-tb13-pay';
const payId = (name: string) => `${PAY_WS}_${name}`;

function seedPayments(db: MemoryDb): void {
  db.seed(`workspaces/${PAY_WS}`, {
    uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY,
    members: [OWNER], roles: { [OWNER]: 'owner' }, defaultAccountMappings: { ar: payId('ar'), ap: payId('ap') },
  });
  for (const account of [
    { id: payId('cash'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: payId('card'), name: 'Company Card', type: 'liability', category: 'Credit Cards', subtype: 'credit_card', code: '2100' },
    { id: payId('exp'), name: 'Office Supplies', type: 'expense', category: 'Expense', code: '6000' },
    { id: payId('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: payId('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: PAY_WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${payId('c')}`, { id: payId('c'), workspaceId: PAY_WS, uid: OWNER, name: 'Bright Side Co', status: 'active' });
  db.seed(`vendors/${payId('v')}`, { id: payId('v'), workspaceId: PAY_WS, uid: OWNER, name: 'Harbor Print Shop', status: 'active' });
}

test('TB-13: a payment is not put into an expense account, and a card is still a place money comes from', async () => {
  const h = await commandHarness({ commands: PAYMENTS, workspaceId: PAY_WS, seed: seedPayments });
  try {
    const received = (cashAccountId: string, extra: Record<string, unknown> = {}) => h.run(OWNER, 'payment.receive', {
      amountCents: 4500, paymentDate: '2020-02-10', cashAccountId, customerId: payId('c'), allocations: [], ...extra,
    });
    const refused = await received(payId('exp'));
    const answer = await refused.json() as { error?: string; message?: string };
    assert.equal(refused.status, 400, JSON.stringify(answer));
    const words = String(answer.message ?? answer.error ?? '');
    assert.match(words, /Office Supplies/);
    assert.match(words, /expense account/);
    assert.match(words, /bank, cash, card or loan account/);
    assert.equal(h.db.entries('payments').length, 0, 'nothing was recorded');

    const bank = await received(payId('cash'));
    assert.equal(bank.status, 200, await bank.text());
    assert.equal(h.db.entries('payments').length, 1);
    // a card is a liability account, and a payment made from it is ordinary work: the guard is about expense accounts
    const byCard = await h.run(OWNER, 'payment.receive', {
      amountCents: 2500, paymentDate: '2020-02-11', cashAccountId: payId('card'), vendorId: payId('v'), allocations: [],
    });
    assert.equal(byCard.status, 200, await byCard.text());
  } finally { await h.close(); }
});
