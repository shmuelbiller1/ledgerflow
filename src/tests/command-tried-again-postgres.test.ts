/**
 * A command's transaction may be stopped by another save and is then tried again from the start. What the first try did must
 * be gone by then: a merge that had committed on its own answered "Customer not found" to the person for whom it had worked.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { startCompanies, type Company, type Companies } from './helpers/companyJourney';
import { contactDeleteCommand, contactMergeCommand, portalLinkCreateCommand, reportScheduleSendCommand } from '../server/commands/workspaceHousekeeping';
import { setMailTransportForTests } from '../server/services/mailer';

const skip = process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set';

describe('a command tried again does its work once', { skip }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('tried-again');
    c = await app.company({ name: 'Tidewell Cafe', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
  });
  after(async () => { await app?.stop(); });

  /** The handler in a transaction that is stopped once at its end, as by another save. */
  const triedAgain = async (command: { handler: (...args: never[]) => Promise<unknown> }, input: Record<string, unknown>, prepared?: unknown) => {
    let tries = 0;
    const ctx = { db: app.db, workspaceId: c.id, actor: app.owner, email: '', prepared, afterCommit: () => {} };
    const answer = await app.db.runTransaction(async (tx: unknown) => {
      const result = await command.handler(ctx as never, tx as never, { workspaceId: c.id, ...input } as never);
      tries += 1;
      if (tries === 1) throw Object.assign(new pg.DatabaseError('could not serialize access', 0, 'error'), { code: '40001' });
      return result;
    });
    // other tests save in the same database at the same time and may stop it for real as well, so it can be more than two
    assert.ok(tries >= 2, `it was tried again: ${tries}`);
    return answer as Record<string, unknown>;
  };
  const written = async (action: string) => (await c.rows('auditLogs')).filter(row => row.action === action).length;

  test('merging two customers, deleting one, a new portal link', async () => {
    await c.importRows('customers', [{ name: 'Marrow Bakery' }, { name: 'Marrow Bakery Ltd' }, { name: 'Saltmarsh Books' }]);
    const [keep, copy, unused] = await Promise.all(['Marrow Bakery', 'Marrow Bakery Ltd', 'Saltmarsh Books'].map(name => c.idOf('customers', name)));
    assert.equal((await triedAgain(contactMergeCommand, { side: 'customer', keepId: keep, mergeId: copy })).removed, copy);
    await triedAgain(contactDeleteCommand, { side: 'customer', id: unused });
    assert.deepEqual((await c.rows('customers')).map(row => row.name), ['Marrow Bakery']);
    assert.match(String((await triedAgain(portalLinkCreateCommand, { customerId: keep })).token), /./);
    assert.deepEqual([await written('CUSTOMER_MERGED'), await written('CUSTOMER_DELETED'), await written('CUSTOMER_PORTAL_LINK')], [1, 1, 1]);
  });

  test('a scheduled report sent now goes out once', async () => {
    const schedule = { id: 'sch1', report: 'profit-and-loss', frequency: 'monthly', recipients: ['reader@example.test'] };
    await app.db.collection('workspaces').doc(c.id).update({ scheduledReports: [schedule] });
    const sent: string[] = [];
    setMailTransportForTests(async message => { sent.push(String(message.to)); return { delivered: true, provider: 'test' }; });
    try {
      await triedAgain(reportScheduleSendCommand, { scheduleId: 'sch1' }, await reportScheduleSendCommand.prepare!({} as never, {} as never));
    } finally { setMailTransportForTests(null); }
    assert.deepEqual(sent, ['reader@example.test']);
  });
});
