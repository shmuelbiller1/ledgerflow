/**
 * #1456: no question, answer, amount, name or key reaches the server's logs, whoever writes the line. Real errors of the
 * database, of Node and of the bank provider's own client, with made-up data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import express from 'express';
import pg from 'pg';
import { Configuration, PlaidApi } from 'plaid';
import { guardConsole, logLine } from '../server/utils/logger';
import { logSafeDetail, logSafeFields, logSafeMessage } from '../server/utils/logSafe';
import { sendError } from '../server/http/serverKit';

/** What a guarded `console` would really print. */
function printed(write: (out: Console) => void): string {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => { lines.push(util.format(...args)); };
  const out = { log: keep, info: keep, warn: keep, error: keep, debug: keep } as unknown as Console;
  guardConsole(out); guardConsole(out);
  write(out);
  return lines.join('\n');
}
const caught = async (run: () => unknown): Promise<Error> => { try { await run(); } catch (err) { return err as Error; } throw new Error('expected an error'); };

test('a network error of the bank provider keeps its reason and loses our secret and the bank token', async () => {
  const plaid = new PlaidApi(new Configuration({ basePath: 'http://127.0.0.1:9', baseOptions: { proxy: false, headers: { 'PLAID-SECRET': 'made-up-secret' } } }));
  const err = await caught(() => plaid.transactionsSync({ access_token: 'access-made-up' }));
  assert.match(util.inspect(err), /made-up-secret/, 'printed as it is, it shows the secret');
  const line = printed(out => out.error('[Plaid] sync:', err));
  assert.doesNotMatch(line, /made-up-secret|access-made-up/);
  assert.match(line, /\[Plaid\] sync:.*ECONNREFUSED/);
  const promise = Promise.reject(err); promise.catch(() => {});
  assert.doesNotMatch(printed(out => out.error('Unhandled', promise, 'reason:', err)), /made-up-secret|access-made-up/);
});

test('a refused row and a clashing value of the database stay out; the code, table and rule stay', { skip: !process.env.LF_TEST_DATABASE_URL }, async t => {
  const db = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
  await db.connect(); t.after(() => db.end());
  await db.query(`create temp table guarded (id text primary key, data jsonb constraint has_ok check (data->>'ok' is not null))`);
  const row = JSON.stringify({ customer: 'Willow (Studio)', memo: 'line one\nline two', amountCents: 123456 });
  const refused = await caught(() => db.query('insert into guarded values ($1,$2)', ['a', row]));
  const clash = await (async () => { await db.query(`insert into guarded values ('Willow=(1) Studio','{"ok":1}')`); return caught(() => db.query(`insert into guarded values ('Willow=(1) Studio','{"ok":1}')`)); })();
  const cast = await caught(() => db.query('select $1::text::int', ['Willow 5300']));
  for (const err of [refused, clash, cast]) {
    assert.match(util.inspect(err), /Willow/, 'printed as it is, it shows the data');
    for (const line of [printed(out => out.error('failed:', err)), printed(out => out.error('failed:', new Error('save failed', { cause: err }))), JSON.stringify(logLine('warn', 'job failed', { error: err }))]) {
      assert.doesNotMatch(line, /Willow|123456|5300|line two/, line);
    }
  }
  assert.match(logSafeDetail(refused), /code=23514 \| table=guarded \| constraint=has_ok/);
  assert.match(logSafeDetail(clash), /Key \(id\)=\(…\) already exists/);
});

test('an answer of a model that was not JSON is not quoted', async () => {
  for (const answer of ['Your cash is 5,300 dollars', '{"answer": "Willow owes 5300" oops']) {
    const err = await caught(() => JSON.parse(answer));
    const lines = [printed(out => out.warn('Gemini chat failed', err)), printed(out => out.warn(`Gemini chat failed: ${err.message}`)), JSON.stringify(logLine('warn', 'job failed', { error: err.message }))];
    for (const line of lines) assert.doesNotMatch(line, /Your cash|5,?300|Willow/, line);
  }
});

test('a refusal is logged without names, amounts, field values, search words or the private link', async t => {
  const lines: string[] = [];
  for (const level of ['warn', 'error'] as const) t.mock.method(console, level, (...args: unknown[]) => { lines.push(util.format(...args)); });
  const app = express();
  app.get('/api/v1/invoices/public/portal/:token', (_req, res) => { sendError(res, 'Bill "Willow Studio" owes $1,250.00, more than 900.50 USD', 409, { customer: 'Willow Studio', amountCents: 125000 }); });
  const server = app.listen(0); t.after(() => server.close());
  const answer = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/invoices/public/portal/private-code?q=Willow`);
  assert.match(await answer.text(), /Willow Studio.*1,250\.00/, 'the person still gets the whole sentence');
  const line = lines.join('\n');
  assert.doesNotMatch(line, /Willow|1,250|900\.50|125000|private-code/, line);
  assert.match(line, /409: Bill "…" owes \[amount\], more than \[amount\] USD .*portal\/\[redacted\].*fields: customer, amountCents/);
  assert.equal(logSafeMessage('Closed on 2026-12-01, version 1.2.3, step 4 of 5'), 'Closed on 2026-12-01, version 1.2.3, step 4 of 5');
  assert.equal(logSafeFields([{ code: 'invalid_type', path: ['lines', '0', 'amountCents'], input: 'Willow' }]), 'fields: invalid_type lines.0.amountCents');
});

test('the guard is on before any route, and nothing on the server writes around it', () => {
  const root = path.resolve('src/server');
  assert.match(fs.readFileSync(path.join(root, 'http/securityMiddleware.ts'), 'utf8'), /guardConsole\(\);\n[^]*app\.use\(requestContext\(\)\)/);
  const around = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && file !== path.join('utils', 'logger.ts'))
    .filter(file => /process\.(?:stdout|stderr)\.write|new console\.Console|from ['"](?:node:)?console['"]/.test(fs.readFileSync(path.join(root, file), 'utf8')));
  assert.deepEqual(around, [], 'log with `logger` or `console`; both go through the same rule');
});
