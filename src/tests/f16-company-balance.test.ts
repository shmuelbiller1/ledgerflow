/**
 * F-16 (missing capability 3, findings 9, 10, 38): entries must balance inside each company.
 * Planted problems: a small company imbalance, a foreign-currency company imbalance, and a
 * company that balances while one of its lines has no company.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import { checkLedgerEntry } from '../server/services/ledgerDoor';
import { serverAnswerIn } from '../server/services/serverAnswers';
import { buildHealthCheckReport } from '../lib/ledgerHealthCheck';
import { buildCloseChecklist, readyToClose } from '../lib/closeChecklist';
import { DATA_CHECKS } from '../lib/dataChecks';
import { parseLabelExpression, resolveLabelExpression } from '../lib/labelExpression';
import { historyNote } from '../server/reports/labelledReports';
import { makeTransaction } from './fixtures';
import type { ChartAccount, DimensionDefinition, DimensionNode, Transaction, TransactionLine } from '../types';
import type { PeriodLockSettings } from '../lib/periodLock';

const dimensions = [
  { id: 'world', name: 'Company', isWorld: true },
  { id: 'property', name: 'Property', role: 'informational' },
] as DimensionDefinition[];
const nodes: DimensionNode[] = [
  { id: 'OPS', dimensionId: 'world', description: 'Operating company', defaultCurrency: 'USD' },
  { id: 'PERSONAL', dimensionId: 'world', description: 'Personal company', defaultCurrency: 'USD' },
  { id: 'EU', dimensionId: 'world', description: 'EU company', defaultCurrency: 'EUR' },
];
const accounts = [
  { id: 'cash', name: 'Cash', type: 'asset', workspaceId: 'w' },
  { id: 'groceries', name: 'Groceries', type: 'expense', workspaceId: 'w' },
  { id: 'revenue', name: 'Sales', type: 'revenue', workspaceId: 'w' },
] as ChartAccount[];
const ctx = {
  workspaceId: 'w',
  user: { uid: 'u' },
  wsData: { currency: 'USD', dimensions } as PeriodLockSettings,
  db: {} as never,
  accountsMap: new Map(accounts.map(a => [a.id, { workspaceId: 'w', name: a.name }])),
};

const line = (accountId: string, amountCents: number, company?: string, extra: Partial<TransactionLine> = {}): TransactionLine => ({
  accountId, amountCents,
  ...(company ? { dimensions: { world: company } } : {}),
  ...extra,
});

const small = (id = 'small'): Transaction => makeTransaction({
  id, date: '2026-03-10', currency: 'USD', status: 'completed',
  description: 'Operating cash and personal groceries',
  lines: [
    line('cash', -8540, 'OPS'),
    line('groceries', 8540, 'PERSONAL'),
  ],
});

const foreign = (id = 'foreign'): Transaction => makeTransaction({
  id, date: '2026-03-11', currency: 'EUR', status: 'completed',
  description: 'EU company out by ten euro',
  lines: [
    line('cash', 10000, 'EU', { baseAmountCents: 10800 }),
    line('revenue', -9000, 'EU', { baseAmountCents: -9720 }),
    line('revenue', -1000, 'OPS', { baseAmountCents: -1080 }),
  ],
});

const missing = (id = 'missing'): Transaction => makeTransaction({
  id, date: '2026-03-12', currency: 'USD', status: 'completed',
  description: 'Company balances with an unlabelled line',
  lines: [
    line('cash', 5000, 'OPS'),
    line('revenue', -2500, 'OPS'),
    line('revenue', -2500),
  ],
});

describe('F-16: one shared company balance rule at save and in the screens', () => {
  test('an entry balanced overall but not inside a company is refused, naming the company and the difference', async () => {
    await assert.rejects(
      TransactionValidator.validateAndPrepare({ ...small(), workspaceId: 'w', uid: 'u' } as never, ctx),
      /Company (OPS|PERSONAL) does not balance by USD 85\.40\./,
    );
    assert.throws(
      () => checkLedgerEntry({ ...small(), workspaceId: 'w' } as unknown as Record<string, unknown>, 'USD'),
      /Company (OPS|PERSONAL) does not balance by USD 85\.40\./,
    );
  });

  test('the refusal is the same in Hebrew and Spanish', () => {
    const english = 'Company OPS does not balance by USD 85.40.';
    assert.equal(serverAnswerIn(english, 'he'), 'החברה OPS אינה מתאזנת בפער של USD 85.40.');
    assert.equal(serverAnswerIn(english, 'es'), 'La empresa OPS no cuadra por USD 85.40.');
    const both = 'Company EU does not balance by EUR 10.00 (USD 10.80 in the books).';
    assert.equal(serverAnswerIn(both, 'he'), 'החברה EU אינה מתאזנת בפער של EUR 10.00 (USD 10.80 בספרים).');
    assert.equal(serverAnswerIn(both, 'es'), 'La empresa EU no cuadra por EUR 10.00 (USD 10.80 en los libros).');
  });

  test('a foreign-currency company off by a small amount is refused in its own currency and the books currency', async () => {
    await assert.rejects(
      TransactionValidator.validateAndPrepare({ ...foreign(), workspaceId: 'w', uid: 'u' } as never, ctx),
      /Company EU does not balance by EUR 10\.00 \(USD 10\.80 in the books\)\./,
    );
  });

  test('safe default: a line with no company takes the sole company named on its lines; a mixed entry is refused', async () => {
    const allowed = await TransactionValidator.validateAndPrepare({ ...missing(), workspaceId: 'w', uid: 'u' } as never, ctx);
    assert.equal(allowed.lines.length, 3, 'a sole company is used for the line without one, nothing invented');
    const mixed = makeTransaction({
      id: 'mixed', date: '2026-03-13', currency: 'USD', status: 'completed',
      lines: [
        line('cash', 1000, 'OPS'),
        line('cash', -500, 'PERSONAL'),
        line('revenue', -500),
      ],
    });
    await assert.rejects(
      TransactionValidator.validateAndPrepare({ ...mixed, workspaceId: 'w', uid: 'u' } as never, ctx),
      /This entry mixes lines without a company and lines of more than one company \(OPS, PERSONAL\)\. Give every line a company\./,
    );
    const mixedEnglish = 'This entry mixes lines without a company and lines of more than one company (OPS, PERSONAL). Give every line a company.';
    assert.equal(serverAnswerIn(mixedEnglish, 'he'), 'הרישום הזה מערבב שורות בלי חברה ושורות של יותר מחברה אחת (OPS, PERSONAL). יש לתת לכל שורה חברה.');
    assert.equal(serverAnswerIn(mixedEnglish, 'es'), 'Este asiento mezcla líneas sin empresa y líneas de más de una empresa (OPS, PERSONAL). Asigna una empresa a cada línea.');
  });

  test('the company balance sheet says plainly when a company does not balance, never "need not balance"', () => {
    const catalog = { dimensions: [{ id: 'world', name: 'Company' }, { id: 'property', name: 'Property' }], nodes, free: [], worldAxis: 'world', homeCurrency: 'USD' };
    const company = resolveLabelExpression(parseLabelExpression('world=OPS'), catalog);
    const note = historyNote(company, 0, { differenceCents: -8540, currency: 'USD' });
    assert.equal(note.company, true);
    assert.doesNotMatch(note.note, /need not balance/);
    assert.match(note.note, /The company does not balance by USD 85\.40\./);
    const other = resolveLabelExpression(parseLabelExpression('property=P1'), { ...catalog, nodes: [...nodes, { id: 'P1', dimensionId: 'property', description: 'Property 1' }] });
    assert.equal(historyNote(other, 0).company, undefined);
  });

  test('Data Health lists a company imbalance inside the existing unbalanced check', () => {
    const unbalanced = DATA_CHECKS.find(check => check.id === 'unbalanced')!;
    const findings = unbalanced.run({
      transactions: [small(), foreign(), missing()], accounts, invoices: [], bills: [], recurring: [],
      today: '2026-03-31', baseCurrency: 'USD', dimensions,
    });
    assert.ok(findings.some(f => /Company (OPS|PERSONAL) does not balance by USD 85\.40\./.test(f.title)));
    assert.ok(findings.some(f => /Company EU does not balance by EUR 10\.00 \(USD 10\.80 in the books\)\./.test(f.title)));
    assert.ok(findings.some(f => /without a company/.test(f.title)));
  });
});

describe('F-16: health check and month-end checklist flag each planted company problem', () => {
  const health = (tx: Transaction) => buildHealthCheckReport([tx], [], 'USD', { dimensions, nodes }).results.find(r => r.id === 'company-balance')!;

  test('health check: a small company imbalance', () => {
    const result = health(small());
    assert.equal(result.status, 'fail');
    assert.match(result.message, /Company (Operating company|Personal company) does not balance by USD 85\.40\./);
  });

  test('health check: a company off in a foreign currency', () => {
    const result = health(foreign());
    assert.equal(result.status, 'fail');
    assert.match(result.message, /Company EU company does not balance by EUR 10\.00 \(USD 10\.80 in the books\)\./);
  });

  test('health check: a company that balances with a line missing its company', () => {
    const result = health(missing());
    assert.equal(result.status, 'fail');
    assert.match(result.message, /without a company/);
    assert.match(result.message, /Operating company/);
  });

  const checklist = (tx: Transaction) => buildCloseChecklist({
    month: '2026-03', baseCurrency: 'USD', dimensions, nodes,
    transactions: [tx], bankLines: [], invoices: [], bills: [],
  });
  const companyItem = (tx: Transaction) => {
    const items = checklist(tx);
    return { items, item: items.find(i => i.id === 'company-balance')!, ready: readyToClose(items) };
  };

  test('month-end checklist: a small company imbalance blocks closing', () => {
    const { item, ready } = companyItem(small());
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /Company (Operating company|Personal company) does not balance by USD 85\.40\./);
    assert.equal(ready.ready, false);
    assert.match(String(ready.reason), /does not balance/);
  });

  test('month-end checklist: a foreign-currency company imbalance blocks closing in its own currency', () => {
    const { item, ready } = companyItem(foreign());
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /Company EU company does not balance by EUR 10\.00 \(USD 10\.80 in the books\)\./);
    assert.equal(ready.ready, false);
  });

  test('month-end checklist: a company that balances with a line missing its company blocks closing', () => {
    const { item, ready } = companyItem(missing());
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /without a company/);
    assert.equal(ready.ready, false);
  });
});
