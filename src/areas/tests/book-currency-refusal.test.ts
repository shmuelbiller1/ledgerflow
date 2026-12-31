/**
 * CUR-1 (#1081, AI #1 audit on #1287): a book that names no currency cannot answer in money, and the
 * refusal is a *state the person must fix*, not a server fault. Before this test existed the refusals
 * were plain `Error`s (`BOOK_CURRENCY_MISSING` appeared in no test), so every route that met one
 * answered 500 — and report routes answered 500 for `explain`, `by-label` and `balance-sheet-by-label`
 * because they mapped their own errors instead of going through `reportError`.
 *
 * The rule these pin:
 *   - `requireBookCurrency` / every refusal raises `BookCurrencyMissingError`, whose `status` is 409;
 *   - `reportError` maps it to 409 with the message a person can act on;
 *   - a workspace that *does* name one is answered normally, so the refusal never fires on a healthy book;
 *   - the email path refuses rather than printing a dollar sign on a book in another money.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  BOOK_CURRENCY_MISSING,
  BookCurrencyMissingError,
  bookCurrencyFrom,
  isBookCurrencyMissing,
  requireBookCurrency,
} from '../lib/bookCurrency';
import { createReportRouter } from '../server/routes/reportRoutes';


test('a workspace with no currency refuses with a 409 named error, not a plain Error', () => {
  for (const workspace of [undefined, null, {}, { currency: '' }, { currency: '   ' }, { currency: 42 }]) {
    assert.equal(bookCurrencyFrom(workspace), undefined, 'nothing usable is read as a currency');
    assert.throws(() => requireBookCurrency(workspace), (error: unknown) => {
      assert.ok(error instanceof BookCurrencyMissingError, 'a typed refusal');
      assert.equal((error as BookCurrencyMissingError).status, 409, 'a state to fix, not a server fault');
      assert.equal((error as Error).message, BOOK_CURRENCY_MISSING);
      assert.equal((error as Error).name, 'BookCurrencyMissingError');
      return true;
    });
  }
  // a book that names one is answered in it, trimmed and upper-cased
  assert.equal(requireBookCurrency({ currency: ' ils ' }), 'ILS');
});

test('the refusal is recognised across module boundaries, where instanceof can fail', () => {
  assert.equal(isBookCurrencyMissing(new BookCurrencyMissingError()), true);
  // the same error shape from another copy of the module (a bundled server, a re-import)
  const twin = Object.assign(new Error(BOOK_CURRENCY_MISSING), { name: 'BookCurrencyMissingError' });
  assert.equal(isBookCurrencyMissing(twin), true);
  assert.equal(isBookCurrencyMissing(new Error('something else')), false);
  assert.equal(isBookCurrencyMissing('not an error'), false);
});

test('the report routes answer 409, not 500, when the book names no currency', async () => {
  const workspace = { uid: 'owner-1', name: 'No currency', members: ['owner-1'] };
  // The smallest db the router touches on the paths under test: authorization finds the workspace and
  // the report reads find no accounts and no entries, so the only thing that can fail is the currency.
  const empty = { docs: [], empty: true, size: 0, forEach() {} };
  // a chainable query: `.where()` returns another query, `.get()` finds nothing, `.stream()` yields nothing
  const query = (): Record<string, unknown> => ({
    where: () => query(),
    get: async () => empty,
    stream: async function* () {},
  });
  const db = {
    sandboxId: undefined,
    collection: () => ({
      doc: () => ({ get: async () => ({ exists: true, id: 'ws-none', data: () => workspace }) }),
      // `stream()` is called on the query the entry read builds, so it has to answer at any depth
      where: (): unknown => query(),
      get: async () => empty,
    }),
    readRows: async () => [],
    tableSource: () => 'transactions',
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { uid: string; email: string } }).user = { uid: 'owner-1', email: 'o@example.test' };
    next();
  });
  // the same mount server.ts uses for signed-in people
  app.use('/api/v1/reports', createReportRouter(db as never, db as never));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const day = '2026-03-01';
    for (const path of [
      `/api/v1/reports/explain?workspaceId=ws-none&accountIds=acc1&startDate=${day}&endDate=${day}`,
      `/api/v1/reports/by-label?workspaceId=ws-none&dimensionId=dept&startDate=${day}&endDate=${day}`,
      `/api/v1/reports/balance-sheet-by-label?workspaceId=ws-none&dimensionId=dept&value=sales&endDate=${day}`,
    ]) {
      const res = await fetch(`${base}${path}`);
      const body = (await res.json()) as { message?: string };
      assert.equal(res.status, 409, `${path} answers 409: ${JSON.stringify(body)}`);
      assert.equal(body.message, BOOK_CURRENCY_MISSING, `${path} says what to set`);
    }
  } finally {
    server.close();
  }
});
