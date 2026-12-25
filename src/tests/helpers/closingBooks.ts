/** Books of two companies for the small tests of closing: new ones for each test, and what the tests press in them. */
import { after, before, beforeEach } from 'node:test';
import { startCompanies, type Companies, type Company } from './companyJourney';

export function closingBooks(name: string) {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies(name); });
  after(() => app?.stop());
  beforeEach(async () => {
    c = await app.company({ name: 'Heron Supplies', currency: 'JPY', timezone: 'UTC', labels: {}, kinds: ['holding_company'] } as never);
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for two companies
    await c.run('workspace.dimensionnodes', { nodes: ['NORTH', 'SOUTH'].map(id => ({ id, dimensionId: 'world', description: `${id} Ltd` })) });
  });
  const codes = async () => new Map((await c.rows('chartAccounts')).map(a => [String(a.code), String(a.id)]));
  const post = async (date: string, world?: string, status = 'completed') => {
    const at = await codes(), label = world ? { dimensions: { world } } : {};
    return c.refused('journal.create', { transaction: { workspaceId: c.id, date, description: 'Work', currency: 'JPY', type: 'actual', status, lines: [{ accountId: at.get('1010'), amountCents: 700, ...label }, { accountId: at.get('4000'), amountCents: -700, ...label }] } });
  };
  const says = async (name: string, input: Record<string, unknown>) => { const { status, body } = await c.refused(name, input); return status < 300 ? 'done' : String(body.message ?? body.error); };
  const open = (fromDate: string, toDate: string, more = {}) => c.run('period.unlock', { fromDate, toDate, reason: 'A bill came late', ...more });
  /** What the record of each month says about itself. */
  const months = async () => Object.fromEntries((await c.rows('periods')).map(p => [String(p.periodId), String(p.status)]).toSorted((a, b) => a[0].localeCompare(b[0])));
  /** the books of the test that is running */
  return { books: () => c, codes, post, says, open, months };
}
