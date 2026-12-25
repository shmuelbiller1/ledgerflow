/**
 * Closing, played (#1659): half a year of one set of books for two companies, on a real PostgreSQL. Months are closed for
 * bookkeepers or for everybody, for all the books or for one company, opened again, opened for a few days, corrected and
 * closed again, and the year is closed in between, in random order and by three people. A second calculation written here
 * from the rules (docs/CLOSED_PERIODS and the words on the close page) says who may do what on which day, and what every
 * account holds. After every step:
 *   - each press was accepted or refused as the rules say;
 *   - the trial balance and the profit of any days, for the whole books and for each company, are the entries accepted;
 *   - a month that was closed shows exactly the accounts that changed since, and none when nothing did;
 *   - the year on file keeps the figures it was closed with, until its days are opened for good;
 *   - no draft is left where nobody may post, change or delete it.
 * Every play has a number: LF_PLAY_SEED=7 plays that one again, LF_PLAY_STEPS sets how long, LF_PLAY_STORY=1 tells it.
 */
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';
import { playClosing } from './helpers/closingPlay';

const steps = Number(process.env.LF_PLAY_STEPS) || 50;
const SEEDS = process.env.LF_PLAY_SEED ? [Number(process.env.LF_PLAY_SEED)] : [1, 2, 3, 4];

describe('backups, played', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('backup-play'); });
  after(() => app?.stop());

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, () => playClosing(app, seed, { steps, backups: true }));
});
