/**
 * #1087 (Codex on #1085): the app and the database must agree on how many decimals each currency is stored in.
 * The database's balance check (`public.lf_currency_digits`, the newest migration that defines it) converts and
 * persists home amounts with its own table; `currencyDigits` uses the same table, never the runtime's Intl data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { currencyDigits, THREE_DECIMAL_CURRENCIES, FOUR_DECIMAL_CURRENCIES, ZERO_DECIMAL_CURRENCIES } from '../lib/currencyMinorUnits';

function sqlTable(): { three: string[]; four: string[]; zero: string[] } {
  const dir = path.join(process.cwd(), 'supabase/migrations');
  const file = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort().reverse()
    .find(f => fs.readFileSync(path.join(dir, f), 'utf8').includes('function public.lf_currency_digits'));
  assert.ok(file, 'a migration defines public.lf_currency_digits');
  const sql = fs.readFileSync(path.join(dir, file!), 'utf8');
  const body = sql.slice(sql.indexOf('function public.lf_currency_digits'), sql.indexOf('$$;', sql.indexOf('function public.lf_currency_digits')));
  const list = (digits: number) => {
    const m = new RegExp(String.raw`in \(([^)]*)\)\s*then ${digits}\b`).exec(body);
    return m ? [...m[1].matchAll(/'([A-Z]{3})'/g)].map(x => x[1]).sort() : [];
  };
  return { three: list(3), four: list(4), zero: list(0) };
}

test('the app\'s stored-decimals table is exactly the database\'s (#1087)', () => {
  const sql = sqlTable();
  assert.deepEqual([...THREE_DECIMAL_CURRENCIES].sort(), sql.three);
  assert.deepEqual([...FOUR_DECIMAL_CURRENCIES].sort(), sql.four);
  assert.deepEqual([...ZERO_DECIMAL_CURRENCIES].sort(), sql.zero);
});

test('stored decimals never come from the runtime: HUF is 0 whatever Intl says, unknown codes are 2', () => {
  assert.equal(currencyDigits('HUF'), 0);
  assert.equal(currencyDigits('JPY'), 0);
  assert.equal(currencyDigits('KWD'), 3);
  assert.equal(currencyDigits('CLF'), 4);
  assert.equal(currencyDigits('USD'), 2);
  assert.equal(currencyDigits('EUR'), 2);
  assert.equal(currencyDigits('XYZ'), 2);
  assert.equal(currencyDigits(''), 2);
  assert.equal(currencyDigits(null), 2);
});
