/**
 * TB-18 (#2086) review: the queue the review pause is measured by is a count of *drafts*, and what a draft is differs
 * by door. A prepared batch is one draft, however many steps it carries (up to 50). A standalone bill proposal —
 * `bills.propose` saved through `reviewSandbox` with `kind: 'add'` — names no batch, and used to be counted by its
 * connection's sandbox: two connections leaving 150 proposals each counted as two drafts, not 300, and their drafts
 * walked straight past the 200-draft pause.
 *
 * On real PostgreSQL, against the rows the store keeps: a step that names no batch is its own draft, and a batch id
 * still groups its steps into one.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { waitingDraftsInBooks } from '../server/db/pg/sandboxReviewStore';

const url = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL;

describe('TB-18: the waiting queue counts standalone proposals one by one', { skip: !url && 'no test database' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_tb18q_${tag}`;
  const appSandbox = crypto.randomUUID();
  const batchSandbox = crypto.randomUUID();
  let client: { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>; end: () => Promise<void> } | undefined;

  before(async () => {
    const pg = (await import('pg')).default;
    const connected = new pg.Client({ connectionString: url });
    await connected.connect();
    client = connected as unknown as typeof client;
    // two connections of these books, each holding one open sandbox
    for (const [sandbox, name] of [[appSandbox, 'Proposals One'], [batchSandbox, 'Batches Two']] as const) {
      await connected.query(
        `insert into sandbox.sandboxes (id, workspace_id, person_id, status, expires_at) values ($1, $2, $3, 'open', now() + interval '1 day')`,
        [sandbox, ws, `person_${tag}`],
      );
      await connected.query(
        `insert into public."agentGrants" (id, data) values ($1, $2::jsonb)`,
        [`gr_${tag}_${name.replace(/\s/g, '')}`, JSON.stringify({ workspaceId: ws, clientId: `client_${name.replace(/\s/g, '')}_${tag}`, personId: `person_${tag}`, status: 'active', expiresAt: '2099-01-01T00:00:00.000Z', clientName: name, openSandboxId: sandbox })],
      );
    }
  });

  after(async () => {
    if (!client) return;
    await client.query(`delete from public."agentGrants" where workspace_id = $1`, [ws]);
    await client.query(`delete from sandbox.sandboxes where workspace_id = $1`, [ws]);
    await client.end();
  });

  const step = async (sandbox: string, position: number, state: string, preview: Record<string, unknown>) => {
    await client!.query(
      `insert into sandbox."sandboxSteps" (sandbox_id, id, position, command_name, input, preview, state)
       values ($1, $2, $3, 'bills.create', '{}'::jsonb, $4::jsonb, $5)`,
      [sandbox, crypto.randomUUID(), position, JSON.stringify(preview), state],
    );
  };

  test('three standalone proposals from one connection are three drafts, not one', async () => {
    for (const position of [1, 2, 3]) await step(appSandbox, position, 'pending', { submittedApp: 'Proposals One' });
    assert.equal(await waitingDraftsInBooks(client as never, ws), 3);
  });

  test('a batch of three steps under one draft id is still one draft, and the two are counted together', async () => {
    for (const position of [1, 2, 3]) {
      await step(batchSandbox, position, 'pending', { submittedApp: 'Batches Two', submittedDraft: `dr_${tag}` });
    }
    assert.equal(await waitingDraftsInBooks(client as never, ws), 4, 'three proposals and one batch');
  });

  test('a settled step is not waiting, and neither is one of a person’s own sandboxes', async () => {
    await step(appSandbox, 4, 'accepted', { submittedApp: 'Proposals One' });
    assert.equal(await waitingDraftsInBooks(client as never, ws), 4, 'the accepted one is done');
    const ownSandbox = crypto.randomUUID();
    await client!.query(
      `insert into sandbox.sandboxes (id, workspace_id, person_id, status, expires_at) values ($1, $2, $3, 'open', now() + interval '1 day')`,
      [ownSandbox, ws, `person_${tag}`],
    );
    await step(ownSandbox, 1, 'pending', {});
    assert.equal(await waitingDraftsInBooks(client as never, ws), 4, 'a person’s own draft is not one a connection left');
  });
});
