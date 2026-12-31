/**
 * PQ-4: `workspace.addmember` by email adds the person's real account, never an id made up from the email (it used
 * to fall back to `uid_<md5(email)>`). No account for the email: refused with NO_ACCOUNT, pointing to an invitation.
 */
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

const dbUrl = process.env.LF_TEST_DATABASE_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;

describe('PQ-4: add a member by email', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const created: string[] = [];
  after(async () => {
    const { getDb } = await import('../server/db/firestore');
    await getDb().pool.query('delete from auth.users where id = any($1::uuid[])', [created]);
    await getDb().terminate();
  });

  test('an email with no account is refused with NO_ACCOUNT, and no id is invented', async () => {
    const { workspaceMemberAddCommand } = await import('../server/commands/workspaceApi');
    const email = `nobody-${crypto.randomBytes(6).toString('hex')}@example.test`;
    await assert.rejects(workspaceMemberAddCommand.prepare!({} as never, { email }),
      (err: { code?: string; status?: number }) => err.code === 'NO_ACCOUNT' && err.status === 404);
  });

  test('an email with an account resolves to that account, any letter case', async () => {
    const { getDb } = await import('../server/db/firestore');
    const { workspaceMemberAddCommand } = await import('../server/commands/workspaceApi');
    const id = crypto.randomUUID();
    const email = `member-${crypto.randomBytes(6).toString('hex')}@example.test`;
    created.push(id);
    await getDb().pool.query('insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1, $2, now(), $3)',
      [id, email, JSON.stringify({ provider: 'email', providers: ['email'] })]);
    assert.equal(await workspaceMemberAddCommand.prepare!({} as never, { email: email.toUpperCase() }), id);
  });
});
