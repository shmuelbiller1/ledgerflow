/**
 * The currency ratchet (owner, 22 Nov): risky money spots can only go down. See
 * scripts/currency-patterns.ts for what is counted and why, and AGENTS.md ("Money and currency").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scan, scanSource, counts, sites, counted, KINDS, LANES, BASELINE, SITES, type Counts } from '../../scripts/currency-patterns';

const found = scan();
const now = counts(found);
const HOW = 'Never format or convert money without its currency: pass it (formatCurrency(cents, currency), '
  + 'readAmountCents(text, currency), getCurrencyDivisor(currency)…), never assume USD or two decimals.';

test('currency-risk counts never rise (per kind and lane)', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Counts;
  const rises: string[] = [];
  for (const kind of KINDS) for (const lane of LANES) {
    if (now[kind][lane] > (baseline[kind]?.[lane] ?? 0)) {
      rises.push(`${kind}/${lane}: ${now[kind][lane]} > baseline ${baseline[kind]?.[lane] ?? 0}`);
    }
  }
  assert.deepEqual(rises, [], `${HOW}\n${rises.join('\n')}`);
});

test('no new currency-risk place, even where another was fixed', () => {
  const baseline = JSON.parse(fs.readFileSync(SITES, 'utf8')) as Record<string, number>;
  const current = sites(found);
  const additions = Object.entries(current)
    .filter(([key, n]) => n > (baseline[key] ?? 0))
    .map(([key, n]) => {
      const [kind, file, name] = key.split('|');
      const where = counted(found).filter(f => f.kind === kind && f.file === file && f.name === name).map(f => `${f.file}:${f.line} ${f.text}`);
      return `${key}: ${n} > ${baseline[key] ?? 0}\n    ${where.join('\n    ')}`;
    });
  assert.deepEqual(additions, [], `${HOW}\nNew places need the currency passed, not a higher baseline:\n${additions.join('\n')}`);
});

test('a lower count is written down, so the slack cannot be spent on a new mistake', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Counts;
  const drops: string[] = [];
  for (const kind of KINDS) for (const lane of LANES) {
    if (now[kind][lane] < (baseline[kind]?.[lane] ?? 0)) drops.push(`${kind}/${lane}: ${baseline[kind][lane]} → ${now[kind][lane]}`);
  }
  assert.deepEqual(drops, [], `Well done — now run \`npm run currency:scan -- --write-baseline\` and commit ${BASELINE} and ${SITES}:\n${drops.join('\n')}`);
});

test('the scanner finds each kind, honours currency-fixed, and skips rates and percentages', () => {
  const kinds = (rel: string, text: string) => scanSource(rel, text).filter(f => !f.fixedBy).map(f => `${f.kind}/${f.lane}`);
  // CUR-1: a home currency that silently becomes USD
  assert.deepEqual(kinds('src/lib/x.ts', `function toHome(a: number, home?: string) { return conv(a, home || 'USD'); }`), ['usd-fallback/owner']);
  assert.deepEqual(kinds('src/lib/x.ts', `export function f(amount: number, currency = 'USD') { return amount; }`), ['usd-fallback/owner']);
  assert.deepEqual(kinds('src/components/x.tsx', `const c = ws?.currency ?? 'USD';`), ['usd-fallback/screens']);
  // a money helper without the currency
  assert.deepEqual(kinds('src/components/x.tsx', `formatCurrency(row.amountCents); formatCurrency(row.amountCents, currency);`), ['no-currency/screens']);
  assert.deepEqual(kinds('src/components/x.tsx', `readAmountCents(text); readAmountCents(text, baseCurrency);`), ['no-currency/screens']);
  assert.deepEqual(kinds('src/server/x.ts', `csvMoney(1); csvMoneyForCurrency(1, 'JPY');`), ['no-currency/owner']);
  // two decimals assumed
  assert.deepEqual(kinds('src/components/x.tsx', `const c = Math.round(parseFloat(input) * 100); const d = amountCents / 100;`), ['fixed-hundred/screens', 'fixed-hundred/screens']);
  assert.deepEqual(kinds('src/components/x.tsx', `const s = (totalCents / 100).toFixed(2);`), ['to-fixed-2/screens', 'fixed-hundred/screens']);
  // not money: rates, percentages, basis points
  assert.deepEqual(kinds('src/components/x.tsx', `const p = ratePct / 100; const r = (taxRate * 100).toFixed(2); const b = bp / 100; const s = Math.round(share * 10000) / 100;`), []);
  // correct by law in one currency: listed, not counted
  const marked = scanSource('src/lib/tax/x.ts', `// currency-fixed: USD (IRS form 941)\nconst wages = totalWages / 100;`);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].fixedBy, 'USD (IRS form 941)');
  assert.deepEqual(counted(marked), []);
});

test('the scanner reads the real tree, both lanes, and still sees the money helpers', () => {
  assert.ok(found.some(f => f.lane === 'owner'), 'server/lib not scanned');
  assert.ok(found.some(f => f.lane === 'screens'), 'components not scanned');
  assert.ok(!found.some(f => f.file.startsWith('src/tests/') || /\.test\.tsx?$/.test(f.file)), 'tests must not be counted');
  // the one place a missing currency is allowed to mean USD: the last-resort default inside the helpers
  assert.ok(found.some(f => f.file === 'src/lib/moneyFormat.ts' && f.kind === 'usd-fallback'), 'moneyFormat fallbacks are expected to be seen');
});
