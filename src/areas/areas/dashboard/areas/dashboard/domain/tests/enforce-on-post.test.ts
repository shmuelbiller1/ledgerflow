import test from 'node:test';
import assert from 'node:assert/strict';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import { labelRoleProblems } from '../lib/labelRoles';
import type { Transaction } from '../types';

const dimensions = [{ id: 'property', name: 'Property', role: 'attributed' as const, enforceOnPost: true }];
const context = {
  workspaceId: 'ws-enforce', user: { uid: 'owner' },
  wsData: { currency: 'USD', dimensions } as never,
  accountsMap: new Map([['cash', { workspaceId: 'ws-enforce', name: 'Cash' }], ['income', { workspaceId: 'ws-enforce', name: 'Income' }]]),
};
const entry = (tagged: boolean) => ({
  id: `tx_${tagged ? 'tagged' : 'missing'}`, uid: 'owner', workspaceId: 'ws-enforce', date: '2026-12-01',
  description: 'Strict axis test', totalAmountCents: 100, currency: 'USD', status: 'completed', type: 'journal',
  lines: [
    { accountId: 'cash', accountName: 'Cash', amountCents: 100, ...(tagged ? { dimensions: { property: 'p1' } } : {}) },
    { accountId: 'income', accountName: 'Income', amountCents: -100, ...(tagged ? { dimensions: { property: 'p1' } } : {}) },
  ],
});

test('enforceOnPost refuses missing axis values but allows a fully labelled balanced entry', async () => {
  await assert.rejects(TransactionValidator.validateAndPrepare(entry(false), context), /strict Property dimension policy \(unlabelled\)/);
  const validated = await TransactionValidator.validateAndPrepare(entry(true), context);
  assert.equal(validated.lines.length, 2);
});

test('enforceOnPost blocks self-balancing values that do not net to zero', async () => {
  const selfBalancing = { ...context, wsData: { currency: 'USD', dimensions: [{ id: 'property', name: 'Property', role: 'self-balancing', enforceOnPost: true }] } as never };
  const unbalanced = entry(true);
  unbalanced.lines[0].dimensions = { property: 'p1' };
  unbalanced.lines[1].dimensions = { property: 'p2' };
  await assert.rejects(TransactionValidator.validateAndPrepare(unbalanced, selfBalancing), /strict Property dimension policy \(unbalanced\)/);
});

test('self-balancing checks home-currency base amounts as well as native amounts', () => {
  const dims = [{ id: 'property', name: 'Property', role: 'self-balancing' as const, enforceOnPost: true }];
  const entry = (base: number[][]) => ({
    id: 'tx_fx_self', uid: 'owner', workspaceId: 'ws-enforce', date: '2026-12-01', description: 'FX self-balancing',
    totalAmountCents: 200, currency: 'EUR', status: 'completed', type: 'journal',
    lines: [
      { accountId: 'cash', accountName: 'Cash', amountCents: 100, baseAmountCents: base[0][0], dimensions: { property: 'p1' } },
      { accountId: 'income', accountName: 'Income', amountCents: -100, baseAmountCents: base[0][1], dimensions: { property: 'p1' } },
      { accountId: 'cash', accountName: 'Cash', amountCents: 100, baseAmountCents: base[1][0], dimensions: { property: 'p2' } },
      { accountId: 'income', accountName: 'Income', amountCents: -100, baseAmountCents: base[1][1], dimensions: { property: 'p2' } },
    ],
  }) as never;
  const unbalanced = labelRoleProblems(entry([[120, -110], [110, -120]]), dims);
  assert.deepEqual(unbalanced.map(p => [p.value, p.kind, p.cents]), [['p1', 'unbalanced', 10], ['p2', 'unbalanced', -10]]);
  assert.deepEqual(labelRoleProblems(entry([[120, -120], [110, -110]]), dims), [], 'balanced in both currencies is accepted');
});

test('the exact reversal bypass is limited to a matching server reversal, not ordinary entries or mismatched lines', async () => {
  const original = entry(false) as unknown as Transaction;
  await assert.rejects(
    TransactionValidator.validateAndPrepare(entry(false), context, undefined, undefined, { exactReversalOf: original }),
    /strict Property dimension policy/, 'an ordinary unlabelled entry cannot use the reversal bypass',
  );
  const wrongReversal = {
    ...entry(false), id: 'tx_wrong_reversal', type: 'reversal',
    metadata: { isReversal: true, reversesTxId: original.id },
    lines: [{ accountId: 'cash', accountName: 'Cash', amountCents: -50 }, { accountId: 'income', accountName: 'Income', amountCents: 50 }],
  };
  await assert.rejects(
    TransactionValidator.validateAndPrepare(wrongReversal, context, undefined, undefined, { exactReversalOf: original }),
    /strict Property dimension policy/, 'lines that are not exact opposites do not get the reversal bypass',
  );
  const documentReversal = {
    ...entry(false), id: 'tx_document_reversal', type: 'actual',
    metadata: { isReversal: true, reversesTxId: original.id },
    lines: [
      { accountId: 'cash', accountName: 'Cash', amountCents: -100 },
      { accountId: 'income', accountName: 'Income', amountCents: 100 },
    ],
  };
  const reversed = await TransactionValidator.validateAndPrepare(documentReversal, context, undefined, undefined, { exactReversalOf: original });
  assert.equal(reversed.lines.length, 2, 'a document reversal posted as an actual entry is still an exact reversal');
});

test('the default advisory mode does not refuse an entry for a missing informational-axis value', async () => {
  const advisory = { ...context, wsData: { currency: 'USD', dimensions: [{ id: 'property', name: 'Property' }] } as never };
  const validated = await TransactionValidator.validateAndPrepare(entry(false), advisory);
  assert.equal(validated.lines.length, 2);
});
