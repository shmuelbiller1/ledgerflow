/**
 * Two bank accounts merged into one, worked out by hand, and a contact replaced wherever a record names it.
 * Wharf bank opened with 100.00; its March statement agreed +50.00 (150.00), its May one +20.00 (170.00). Yard bank opened with
 * nothing; its April statement agreed +300.00 (300.00). The one account they become stood at 150.00 in March (Yard had nothing
 * yet), 450.00 in April and 470.00 in May, and the next statement goes on from 470.00.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { mergeProblem, replaceAccountId } from '../lib/accountMerge';
import { entriesToAgree, statementsTogether, waitsForBankLine } from '../areas/banking/domain/bankAgreement';
import { reconciliationDrift } from '../areas/banking/domain/reconciliationDrift';
import { contactInPlace, meansAnother } from '../server/services/contactReferences';
import type { ChartAccount, Transaction } from '../types';

const entry = (id: string, lines: Array<[accountId: string, amountCents: number]>) => ({ id, date: '2026-03-10', status: 'completed', currency: 'EUR', lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })) }) as unknown as Transaction;
const said = (id: string, statementDate: string, statementBalanceCents: number, reconciledTransactionIds: string[]) => ({ id, statementDate, statementBalanceCents, reconciledTransactionIds, completedAt: `${statementDate}T09:00:00Z` });

describe('two bank accounts that become one', () => {
  const yard = { id: 'yard', openingCents: 0, finished: [said('april', '2026-04-30', 300_00, ['b'])] };
  const entries = [entry('a', [['wharf', 50_00], ['sales', -50_00]]), entry('b', [['yard', 300_00], ['sales', -300_00]]), entry('c', [['wharf', 20_00], ['sales', -20_00]])];

  test('each statement stands at what both were agreed at by then', () => {
    const wharf = { id: 'wharf', openingCents: 100_00, finished: [said('may', '2026-05-31', 170_00, ['c']), said('march', '2026-03-31', 150_00, ['a'])] };
    assert.deepEqual(Object.fromEntries(statementsTogether(wharf, yard, entries, 'EUR')), { march: 150_00, april: 450_00, may: 470_00 });
    assert.deepEqual(statementsTogether(yard, wharf, entries, 'EUR'), statementsTogether(yard, wharf, [...entries].reverse(), 'EUR'));
  });

  test('a transfer between them is nothing in the one account, whether one bank or both had shown it', () => {
    // 40.00 from Wharf to Yard: Wharf's statement has it in March (150.00 - 40.00), Yard's only in April (300.00 + 40.00)
    const moved = [...entries, entry('t', [['yard', 40_00], ['wharf', -40_00]])];
    const wharf = { id: 'wharf', openingCents: 100_00, finished: [said('march', '2026-03-31', 110_00, ['a', 't'])] };
    assert.deepEqual(Object.fromEntries(statementsTogether(wharf, yard, moved, 'EUR')), { march: 150_00, april: 450_00 });
    const shown = { ...yard, finished: [said('april', '2026-04-30', 340_00, ['b', 't'])] };
    assert.deepEqual(Object.fromEntries(statementsTogether(wharf, shown, moved, 'EUR')), { march: 150_00, april: 450_00 });
  });

  test('such a transfer is not offered for a statement and waits for no bank line', () => {
    const inAndOut = entry('t', [['wharf', 40_00], ['wharf', -40_00]]), other = entry('u', [['wharf', 40_00], ['yard', -40_00]]);
    assert.deepEqual(entriesToAgree([inAndOut, other], { id: 'wharf' }, '2026-03-31', [], [], 'EUR').map(o => o.entry.id), ['u']);
    const waits = waitsForBankLine([], new Set(['wharf', 'yard']), []);
    assert.deepEqual([waits(inAndOut), waits(other)], [false, true]);
  });

  test('of two statements of one day the nightly check takes the one finished last', () => {
    const account = { id: 'wharf', name: 'Wharf', type: 'asset' } as ChartAccount;
    const { baselines } = reconciliationDrift([account], [], [{ ...said('late', '2026-03-31', 2, []), accountId: 'wharf', completedAt: '2026-04-02T10:00:00Z' }, { ...said('early', '2026-03-31', 1, []), accountId: 'wharf' }], {}, 'EUR');
    assert.deepEqual(baselines, { late: -2 });
  });

  test('an account of income kept as "revenue", the older name, is the same kind', () => {
    const account = (id: string, type: string) => ({ id, name: id, type }) as ChartAccount;
    assert.equal(mergeProblem(account('Workshops', 'revenue'), account('Sales', 'income')), null);
    assert.match(String(mergeProblem(account('Workshops', 'revenue'), account('Rent', 'expense'))), /only accounts of the same kind/);
  });
});

test('a contact in the place of another: its own name beside it, amounts by contact kept, and never the other side\'s', () => {
  const item = {
    customerItemCodes: [{ customerId: 'dup', customerName: 'Old Mill Cafe', customerCode: 'M1' }, { customerId: 'else', customerName: 'Else', customerCode: 'E1' }],
    // an import may give a supplier the same id as a customer
    vendorQuotes: [{ vendorId: 'dup', vendorName: 'Dup Paper' }],
    rates: { dup: 5, keep: 7 }, limits: { dup: 9 }, history: ['dup'], customerName: 'untouched',
  };
  assert.deepEqual(contactInPlace(item, 'customer', 'dup', { id: 'keep', name: 'Mill Cafe' }), {
    customerItemCodes: [{ customerId: 'keep', customerName: 'Mill Cafe', customerCode: 'M1' }, { customerId: 'else', customerName: 'Else', customerCode: 'E1' }],
    vendorQuotes: [{ vendorId: 'dup', vendorName: 'Dup Paper' }],
    rates: { keep: 7 }, limits: { keep: 9 }, history: ['keep'], customerName: 'untouched',
  });
});

describe('a merge of one id leaves what has the same id by chance (an import gives its own)', () => {
  const record = { id: '1001', number: '1001', itemId: '1001', projectIds: ['1001'], lines: [{ accountId: '1001', accountName: 'Till', dimensions: { project: '1001', customer: '1001' } }], label: { dimensionId: 'project', value: '1001' }, customerId: '1001' };

  test('a customer: the entry, its account, item and project stay, its own label follows', () => {
    assert.deepEqual(contactInPlace(record, 'customer', '1001', { id: 'c2', name: 'Mill Cafe' }), {
      ...record, lines: [{ accountId: '1001', accountName: 'Till', dimensions: { project: '1001', customer: 'c2' } }], customerId: 'c2',
    });
  });

  test('an account: only the account of the line follows, with its name', () => {
    assert.deepEqual(replaceAccountId(record, '1001', 'a2', 'Cash box'), { value: { ...record, lines: [{ ...record.lines[0], accountId: 'a2', accountName: 'Cash box' }] }, changes: 1 });
    // a default account may be kept under any name, amounts by account too; shares by project are not by account
    assert.deepEqual(replaceAccountId({ defaults: { 'customer deposits': '1001' }, amounts: { 1001: 5 }, projectShares: { 1001: 5 } }, '1001', 'a2', 'Cash box').value, { defaults: { 'customer deposits': 'a2' }, amounts: { a2: 5 }, projectShares: { 1001: 5 } });
  });

  test('a contact id says whose it is by what stands beside it', () => {
    const asked: Array<[Record<string, unknown>, 'customer' | 'vendor' | 'both']> = [
      [{ contactId: 'x', direction: 'received' }, 'customer'], [{ contactId: 'x', direction: 'made' }, 'vendor'],
      // money given back to a customer is made, not received
      [{ contactId: 'x', customerId: 'x', direction: 'made' }, 'customer'],
      [{ partyId: 'x', side: 'payable' }, 'vendor'], [{ partyId: 'x', side: 'receivable', documentType: 'invoice' }, 'customer'],
      [{ contactId: 'x', billId: 'b' }, 'vendor'], [{ contactId: 'x', contactKind: 'customer' }, 'customer'], [{ contactId: 'x' }, 'both'],
    ];
    for (const [holder, whose] of asked) {
      const field = 'partyId' in holder ? 'partyId' : 'contactId';
      assert.deepEqual([meansAnother(holder, field, 'customer'), meansAnother(holder, field, 'vendor')], [whose === 'vendor', whose === 'customer'], JSON.stringify(holder));
    }
    assert.deepEqual(['customer', 'customers', 'invoice'].map(entityType => meansAnother({ entityType, entityId: 'x' }, 'entityId', 'customer')), [false, false, true]);
  });
});
