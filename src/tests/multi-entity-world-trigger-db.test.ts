/**
 * #1319 / #1493 Prelint finding 1: the browser guard trigger must enforce per-world period locks
 * exactly like src/lib/periodLock.ts `postingLock`, while the whole-book lock keeps working.
 * Runs only on a disposable PostgreSQL test database (LF_TEST_DATABASE_URL, migrations applied).
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Client } from 'pg';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('database trigger enforces per-world period locks (#1319)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_worldlock_${suffix}`;
  const owner = `owner_worldlock_${suffix}`;
  const accountant = `acct_worldlock_${suffix}`;
  const bookkeeper = `book_worldlock_${suffix}`;
  let client: Client;

  async function setWorkspace(lock: Record<string, unknown>) {
    await client.query('update public.workspaces set data = $2::jsonb where id = $1', [ws, JSON.stringify({
      uid: owner, name: 'World Lock', currency: 'USD', members: [owner, accountant, bookkeeper],
      roles: { [accountant]: 'accountant', [bookkeeper]: 'bookkeeper' },
      dimensions: [{ id: 'world', name: 'Entity', isWorld: true }],
      ...lock,
    })]);
  }

  // Ledger documents are server-only since AF-12 (authenticated has read-only access). In one
  // rolled-back transaction, grant the browser role write access to the real invoices table and
  // restore its dated guard rule, so the real lf_guard trigger runs exactly as it did before AF-12.
  async function asInvoicesBrowser<T>(uid: string, operation: () => Promise<T>): Promise<T> {
    await client.query('begin');
    try {
      await client.query("update public.lf_rules set allowed_keys = null, dated = true, date_required = true, immutable_keys = '{}' where table_name = 'invoices'");
      await client.query('alter table public.invoices disable row level security');
      await client.query('grant insert, update, delete on public.invoices to authenticated');
      await client.query('set local role authenticated');
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal1' })]);
      return await operation();
    } finally {
      await client.query('rollback');
    }
  }

  async function browserInsert(uid: string, id: string, data: Record<string, unknown>) {
    return asInvoicesBrowser(uid, () => client.query('insert into public.invoices (id, data) values ($1, $2::jsonb)', [id, JSON.stringify(data)]));
  }

  before(async () => {
    const { default: pg } = await import('pg');
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    await client.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)', [ws, JSON.stringify({ uid: owner, name: 'World Lock', currency: 'USD' })]);
  });

  after(async () => {
    if (client) {
      await client.query('delete from public.invoices where workspace_id = $1', [ws]);
      await client.query('delete from public.workspaces where id = $1', [ws]);
      await client.end();
    }
  });

  test('a browser write into a closed world is refused by the trigger; another open world still posts', async () => {
    await setWorkspace({ worldPeriodLocks: { east: { lockDate: '2026-10-31', updatedAt: '2026-11-01T00:00:00.000Z' } } });

    // Header dimensions tag east: refused on insert.
    await assert.rejects(
      browserInsert(bookkeeper, `${ws}_east_header`, {
        workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'east' },
      }),
      { code: '42501' },
      'browser insert into closed world east (header dimensions) must be refused',
    );
    // Line/item dimensions tag east: refused too.
    await assert.rejects(
      browserInsert(bookkeeper, `${ws}_east_item`, {
        workspaceId: ws, status: 'draft', date: '2026-10-15', items: [{ description: 'x', dimensions: { world: 'east' } }],
      }),
      { code: '42501' },
      'browser insert into closed world east (items dimensions) must be refused',
    );
    // The same date in west (open) still posts.
    await browserInsert(bookkeeper, `${ws}_west`, {
      workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'west' },
    });
    // An untagged row is controlled by the whole-book lock only, which is open.
    await browserInsert(bookkeeper, `${ws}_untagged`, {
      workspaceId: ws, status: 'draft', date: '2026-10-15',
    });

    // Moving the open west invoice into the closed world is refused.
    await assert.rejects(
      asInvoicesBrowser(bookkeeper, async () => {
        await client.query(
          'insert into public.invoices (id, data) values ($1, $2::jsonb)',
          [`${ws}_west_move`, JSON.stringify({ workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'west' } })],
        );
        return client.query(
          `select public.lf_update('invoices', $1, $2::jsonb)`,
          [`${ws}_west_move`, JSON.stringify({ dimensions: { world: 'east' } })],
        );
      }),
      { code: '42501' },
      'moving an invoice into closed world east must be refused',
    );
  });

  test('whole-book lock still blocks every world, including entries with no world tag', async () => {
    await setWorkspace({
      lockDate: '2026-10-31',
      worldPeriodLocks: { east: { lockDate: '2026-10-31', updatedAt: '2026-11-01T00:00:00.000Z' } },
    });
    for (const [name, data] of [
      ['west', { workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'west' } }],
      ['untagged', { workspaceId: ws, status: 'draft', date: '2026-10-15' }],
      ['east', { workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'east' } }],
    ] as const) {
      await assert.rejects(
        browserInsert(bookkeeper, `${ws}_whole_${name}`, data),
        { code: '42501' },
        `whole-book lock must refuse ${name}`,
      );
    }
  });

  test('per-world soft close allows the owner and accountant, refuses the bookkeeper; a world exception reopens that world', async () => {
    await setWorkspace({ worldPeriodLocks: { east: { softLockDate: '2026-10-31', updatedAt: '2026-11-01T00:00:00.000Z' } } });
    for (const [name, uid] of [['book', bookkeeper], ['acct', accountant], ['owner', owner]] as const) {
      const attempt = () => browserInsert(uid, `${ws}_soft_${name}`, {
        workspaceId: ws, status: 'draft', date: '2026-10-15', dimensions: { world: 'east' },
      });
      if (name === 'book') await assert.rejects(attempt(), { code: '42501' }, 'bookkeeper cannot post into a soft-closed world');
      else await attempt();
    }

    await setWorkspace({
      worldPeriodLocks: {
        east: {
          lockDate: '2026-10-31',
          lockException: { fromDate: '2026-10-05', toDate: '2026-10-06', reason: 'Late bill' },
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      },
    });
    // Inside the exception range the bookkeeper may post again; outside it is still closed.
    await browserInsert(bookkeeper, `${ws}_exception_in`, {
      workspaceId: ws, status: 'draft', date: '2026-10-06', dimensions: { world: 'east' },
    });
    await assert.rejects(
      browserInsert(bookkeeper, `${ws}_exception_out`, {
        workspaceId: ws, status: 'draft', date: '2026-10-07', dimensions: { world: 'east' },
      }),
      { code: '42501' },
      'a world exception must not open dates outside its range',
    );
  });
});
