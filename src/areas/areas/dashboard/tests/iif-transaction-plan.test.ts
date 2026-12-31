/**
 * E-54 (#1477 Q7): the review/preview computation over a parsed IIF file — what is ready to post,
 * what is refused, and the stable identity a re-import is detected by.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIifAmount, parseIifTransactions } from '../lib/iifTransactions';
import { planIifTransactions, iifTransactionIds, iifPostingTransactions, findIifAccount, MAX_ENTRY_LINES } from '../lib/iifTransactionPlan';
import { TransactionSchema } from '../schemas';

const ACCOUNTS = [
  { id: 'checking', uid: 'u', workspaceId: 'ws', code: '1010', name: 'Checking', type: 'asset', balanceCents: 0 },
  { id: 'office', uid: 'u', workspaceId: 'ws', code: '5000', name: 'Office Costs', type: 'expense', balanceCents: 0 },
];

const FILE = [
  '!HDR\tPROD\tVER\tREL\tIIFVER\tDATE\tTIME\tACCTNT\tACCNTNT\tSPLITTIME',
  'HDR\tLedgerFlow\tVersion 1.0\tRelease 1\t1\t12/22/2026\t10:00:00\tN\t\t',
  '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO\tREFNUM',
  '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
  'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t-100.00\t\tCHK-42',
  'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00\tPaper',
  'ENDTRNS',
  'TRNS\tJOURNAL\t12/20/2026\tChecking\tBad journal\t35.00',
  'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t10.00\tBroken',
  'ENDTRNS',
  '',
].join('\n');

test('Q7: the plan splits groups into ready and refused, and every refusal carries its line number', () => {
  const groups = parseIifTransactions(FILE, 'USD');
  assert.equal(groups.length, 2);
  const { ready, refused } = planIifTransactions(groups, ACCOUNTS);
  assert.deepEqual(ready.map(r => r.group.line), [5], 'the balanced group is ready');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].group.line, 8, 'the unbalanced group is refused');
  assert.match(refused[0].reasons.join(' '), /does not balance/);
  assert.match(refused[0].reasons.join(' '), /line 8/);
});

test('Q7: a group whose account is missing from the workspace is refused, never guessed', () => {
  const groups = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t-100.00',
    'SPL\tJOURNAL\t12/20/2026\tGhost Office\t\t100.00\tPaper',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const { ready, refused } = planIifTransactions(groups, ACCOUNTS);
  assert.equal(ready.length, 0);
  assert.equal(refused.length, 1);
  assert.match(refused[0].reasons.join(' '), /Ghost Office.*not in this workspace/);
});

test('Q7: description prefers the memo, then the name, then the type', () => {
  const groups = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t-100.00\t\t',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00\tNote',
    'ENDTRNS',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tLabel\t-100.00\t\t',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00\tNote',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const { ready } = planIifTransactions(groups, ACCOUNTS);
  // the memo cell is empty on the TRNS, so the name is what shows
  assert.equal(ready[0].description, 'Payroll');
  assert.equal(ready[1].description, 'Label');
});

test('Q7: stable ids come from (workspace, source id) and identical groups get occurrence suffixes', async () => {
  const groups = parseIifTransactions(FILE, 'USD');
  const ready = planIifTransactions(groups, ACCOUNTS).ready;
  const [first] = await iifTransactionIds('ws', ready);
  const [again] = await iifTransactionIds('ws', ready);
  const [otherWs] = await iifTransactionIds('other-ws', ready);
  assert.equal(first, again, 'a retry of the same file replays the same ids');
  assert.notEqual(first, otherWs, 'a workspace never collides with another');
  assert.match(first, /^tx-iif-/);

  // two identical groups in one file: same source id, different occurrence
  const identical = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\t\t-50.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t50.00',
    'ENDTRNS',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\t\t-50.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t50.00',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const ids = await iifTransactionIds('ws', planIifTransactions(identical, ACCOUNTS).ready);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1], 'identical groups are told apart by their occurrence');
  assert.match(ids[1], /-1$/);
});

test('Q7: the posting entries are double-entry, workspace-scoped and carry the import metadata', async () => {
  const groups = parseIifTransactions(FILE, 'USD');
  const ready = planIifTransactions(groups, ACCOUNTS).ready;
  const ids = await iifTransactionIds('ws', ready);
  const entries = iifPostingTransactions(ready, ids, { workspaceId: 'ws', userId: 'user-1', bookCurrency: 'USD' });
  assert.equal(entries.length, 1);
  const [entry] = entries;
  assert.equal(entry.id, ids[0]);
  assert.equal(entry.workspaceId, 'ws');
  assert.equal(entry.uid, 'user-1');
  assert.equal(entry.date, '2026-12-20');
  assert.equal(entry.reference, 'CHK-42');
  assert.equal(entry.type, 'journal');
  assert.equal(entry.currency, 'USD');
  const lines = entry.lines as Array<{ accountId: string; amountCents: number }>;
  assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0, 'a balanced group posts double-entry lines that sum to zero');
  assert.equal(entry.totalAmountCents, 10000);
  assert.equal((entry.metadata as { importedFrom?: string }).importedFrom, 'quickbooks');
});

test('Q7: two different bills with the same REFNUM are two transactions, never one', async () => {
  // two balanced bills numbered 42 — a different vendor, date and amount — are different
  // transactions; the number alone is not an identity
  const bills = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tREFNUM',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tBILL\t12/20/2026\tChecking\tAmazon\t-520.00\t42',
    'SPL\tBILL\t12/20/2026\tOffice Costs\t\t520.00',
    'ENDTRNS',
    'TRNS\tBILL\t12/21/2026\tChecking\tStaples\t-1,180.50\t42',
    'SPL\tBILL\t12/21/2026\tOffice Costs\t\t1,180.50',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const ready = planIifTransactions(bills, ACCOUNTS).ready;
  assert.equal(ready.length, 2, 'both balanced bills are ready');
  const [first, second] = await iifTransactionIds('ws', ready);
  assert.notEqual(first, second, 'the same number in two different bills must not collide');
  assert.match(first, /^tx-iif-/);
  assert.match(second, /^tx-iif-/);
});

test('Q7: re-importing the same file replays the same ids, so nothing is posted twice', async () => {
  const groups = parseIifTransactions(FILE, 'USD');
  const ready = planIifTransactions(groups, ACCOUNTS).ready;
  const [first] = await iifTransactionIds('ws', ready);
  const [again] = await iifTransactionIds('ws', ready);
  assert.equal(first, again, 'a second import of the same file replays the same ids');
  assert.equal(planIifTransactions(groups, ACCOUNTS).ready.length, 1);
});

test('Q7: two accounts with one name refuse the group and name the line', () => {
  const ambiguous = [
    { id: 'a', uid: 'u', workspaceId: 'ws', code: '1010', name: 'Checking', type: 'asset', balanceCents: 0 },
    { id: 'b', uid: 'u', workspaceId: 'ws', code: '1010', name: 'Checking', type: 'asset', balanceCents: 0 },
  ];
  const groups = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t-100.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const { ready, refused } = planIifTransactions(groups, [...ambiguous, ...ACCOUNTS.filter(a => a.id !== 'checking')]);
  assert.equal(ready.length, 0, 'an ambiguous account never posts');
  assert.equal(refused.length, 1);
  assert.match(refused[0].reasons.join(' '), /ambiguous/);
  assert.match(refused[0].reasons.join(' '), /line 3/);
});

test('Q7: a yen and a dinar refusal reads in the books\u2019 currency, never as cents', () => {
  // JPY: whole yen, the TRNS row (5000) and its split (5000) add up to 10000, not zero
  const yen = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t5,000',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t5,000',
    'ENDTRNS',
    '',
  ].join('\n'), 'JPY');
  const yenRefused = planIifTransactions(yen, ACCOUNTS).refused;
  assert.match(yenRefused[0].reasons.join(' '), /¥5,000/);
  assert.match(yenRefused[0].reasons.join(' '), /¥10,000/);
  assert.doesNotMatch(yenRefused[0].reasons.join(' '), /50\.00/);

  // KWD: three-decimal fils — the refusal must read 1.234, never 1.23 cents
  const dinar = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t1.234',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t1.234',
    'ENDTRNS',
    '',
  ].join('\n'), 'KWD');
  const dinarRefused = planIifTransactions(dinar, ACCOUNTS).refused;
  assert.match(dinarRefused[0].reasons.join(' '), /KWD\s1\.234/);
  assert.match(dinarRefused[0].reasons.join(' '), /KWD\s2\.468/);
});

test('Q7: accounts match by exact (trimmed, lower-case) name, never anything else', () => {
  const match = findIifAccount(ACCOUNTS, '  CHECKING ');
  assert.equal(match?.id, 'checking');
  assert.equal(findIifAccount(ACCOUNTS, 'Checking Account'), undefined);
  assert.equal(findIifAccount(ACCOUNTS, ''), undefined);
});

test('Q7: the balance rule refuses a group whose TRNS and splits do not sum to zero (never posted)', () => {
  const groups = parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\t\t-100.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t50.00',
    'ENDTRNS',
    '',
  ].join('\n'), 'USD');
  const { ready, refused } = planIifTransactions(groups, ACCOUNTS);
  assert.equal(ready.length, 0);
  assert.equal(refused.length, 1);
  assert.match(refused[0].reasons.join(' '), /does not balance/);
});

test('Q7: an amount with other signs or words in it is refused, never read as another number', () => {
  for (const bad of ['1e3', '-1e3', '12 pcs', '1,50', '1.2.3', '5-', '--5', '1e3 CR', '(5']) assert.equal(parseIifAmount(bad, 'USD'), null, bad);
  const good: Array<[string, string, number]> = [['-70', 'USD', -7000], ['1,234.50', 'USD', 123450], ['(12.00)', 'USD', -1200], ['-$5', 'USD', -500], ['7.00 CR', 'USD', -700], ['5000', 'JPY', 5000], ['1.234', 'KWD', 1234]];
  for (const [text, currency, minor] of good) assert.equal(parseIifAmount(text, currency), minor, `${text} ${currency}`);
});

test('Q7: a transaction with more lines than one entry can have is refused, and the longest allowed one is not', async () => {
  const file = (splits: number) => parseIifTransactions([
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tAMOUNT', '!SPL\tTRNSTYPE\tDATE\tACCNT\tAMOUNT',
    `TRNS\tJOURNAL\t12/20/2026\tChecking\t-${splits}`, ...Array.from({ length: splits }, () => 'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t1'), 'ENDTRNS',
  ].join('\n'), 'USD');
  const { ready } = planIifTransactions(file(MAX_ENTRY_LINES - 1), ACCOUNTS);
  assert.equal(ready[0].lines.length, MAX_ENTRY_LINES);
  const entryFor = (lines: unknown[]) => ({ ...iifPostingTransactions(ready, ['tx-1'], { workspaceId: 'ws', userId: 'u', bookCurrency: 'USD' })[0], lines });
  assert.equal(TransactionSchema.safeParse(entryFor(ready[0].lines)).success, true);
  assert.equal(TransactionSchema.safeParse(entryFor([...ready[0].lines, ready[0].lines[0]])).success, false, 'the limit here is the server\'s');
  assert.match(planIifTransactions(file(MAX_ENTRY_LINES), ACCOUNTS).refused[0].reasons.join(' '), /line 3: this transaction has 101 lines; one entry can have 100 at most/);
});
