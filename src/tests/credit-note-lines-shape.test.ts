/** #2151 item 6: credit note lines from the browser path have the same shape and 500-line cap as the API. */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { creditLinesCountProblem } from '../areas/accounting/domain/creditSource';
import { useAuthStore } from '../stores/useAuthStore';
import { loadGuestCompany } from '../lib/guestCompany';
import { endGuestDatabase, guestRows, guestSession } from '../lib/db/guestDatabase';

const initial = useAuthStore.getState();
afterEach(() => {
  useAuthStore.getState().setIsGuest(false);
  useAuthStore.setState(initial);
  endGuestDatabase();
  sessionStorage.clear();
});

function sample() {
  useAuthStore.setState({ user: null, isGuest: false });
  useAuthStore.getState().setIsGuest(true);
  loadGuestCompany();
}

const ctx = () => ({ workspaceId: 'guest', actorUid: 'owner-sample', sampleSession: guestSession() });

describe('#2151 item 6: credit note line shape guard', () => {
  test('allows absent/valid lines and refuses bad shapes and more than 500 lines', () => {
    assert.equal(creditLinesCountProblem({}), null);
    assert.equal(creditLinesCountProblem({ lines: [] }), null);
    assert.equal(creditLinesCountProblem({ lines: [{ description: 'Returned item', quantity: 2, rateCents: 500, amountCents: 1000, accountId: 'acc-1', dimensions: { dept: 'ops' } }] }), null);
    assert.equal(creditLinesCountProblem({ lines: [{ description: null, quantity: null, rateCents: null, amountCents: 1000, accountId: null, dimensions: null }] }), null, 'older lines with null optional fields are allowed, as the migration allows');
    assert.match(creditLinesCountProblem({ lines: [{ amountCents: null }] }) || '', /amountCents must be a non-negative whole number/);
    assert.match(creditLinesCountProblem({ lines: 'not a list' }) || '', /must be a list/);
    assert.match(creditLinesCountProblem({ lines: ['not an object'] }) || '', /line 1 must be an object/);
    assert.match(creditLinesCountProblem({ lines: [{ description: 'Bad', amountCents: 1000, injected: true }] }) || '', /unsupported field "injected"/);
    assert.match(creditLinesCountProblem({ lines: [{ description: 'Bad', amountCents: -1 }] }) || '', /amountCents must be a non-negative whole number/);
    assert.match(creditLinesCountProblem({ lines: [{ description: 'Bad', amountCents: 1.5 }] }) || '', /amountCents must be a non-negative whole number/);
    assert.match(creditLinesCountProblem({ lines: [{ description: 'Bad' }] }) || '', /amountCents must be a non-negative whole number/);
    assert.match(creditLinesCountProblem({ lines: [{ description: 7, amountCents: 100 }] }) || '', /description must be text/);
    assert.match(creditLinesCountProblem({ lines: [{ amountCents: 100, quantity: 0 }] }) || '', /quantity must be a positive number/);
    assert.match(creditLinesCountProblem({ lines: [{ amountCents: 100, rateCents: 1.2 }] }) || '', /rateCents must be a non-negative whole number/);
    assert.match(creditLinesCountProblem({ lines: [{ amountCents: 100, dimensions: { dept: 5 } }] }) || '', /dimensions values must be text/);
    assert.match(creditLinesCountProblem({ lines: Array.from({ length: 501 }, () => ({ amountCents: 100 })) }) || '', /at most 500 lines/);
  });

  test('the guest browser transport refuses bad lines on create and edit, keeps a valid save, and deletes it', async () => {
    sample();
    const customerId = String(guestRows('customers')[0]?.id || 'customer-1');
    const { guestCommandTransport } = await import('../services/commandTransportService');
    const base = {
      id: 'guest-credit-shape', workspaceId: 'guest', uid: 'owner-sample', customerId, customerName: 'Guest Customer',
      number: 'CN-SHAPE', date: '2026-12-31', amountCents: 1000, status: 'draft', currency: 'USD',
    };

    await assert.rejects(
      () => guestCommandTransport.execute('creditnote.create', { creditNote: { ...base, lines: [{ description: 'Bad', amountCents: 1000, surprise: 'x' }] } }, ctx()),
      /unsupported field "surprise"/,
    );
    assert.equal(guestRows('creditNotes').some(row => row.id === base.id), false, 'a refused create writes no row');

    const validLine = { description: 'Returned item', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'acc-1' };
    const created = await guestCommandTransport.execute('creditnote.create', { creditNote: { ...base, lines: [validLine] } }, ctx());
    assert.deepEqual(created, { id: base.id });
    const savedLines = () => (guestRows('creditNotes').find(row => row.id === base.id)?.data.lines as Array<{ amountCents?: number }> | undefined)?.[0]?.amountCents;
    assert.equal(savedLines(), 1000);

    await assert.rejects(
      () => guestCommandTransport.execute('creditnote.update', { id: base.id, data: { lines: [{ description: 'Bad', amountCents: '1000' }] } }, ctx()),
      /amountCents must be a non-negative whole number/,
    );
    assert.equal(savedLines(), 1000, 'the refused edit leaves the saved lines');

    await assert.rejects(
      () => guestCommandTransport.execute('creditnote.update', { id: base.id, data: { lines: Array.from({ length: 501 }, () => validLine) } }, ctx()),
      /at most 500 lines/,
    );

    assert.deepEqual(await guestCommandTransport.execute('creditnote.delete', { id: base.id }, ctx()), { id: base.id });
    assert.equal(guestRows('creditNotes').some(row => row.id === base.id), false);
  });
});
