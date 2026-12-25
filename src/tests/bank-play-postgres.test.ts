/**
 * The bank, played (#1659): money moves at two banks, statements come in twice, overlapping, oldest or newest first, and
 * their lines are booked, split, paid, matched, turned into entries, unmatched, taken back and agreed, in random order.
 * The second calculation knows only these rules and never calls the program's own:
 *   every move of money at a bank is one bank line, however often a statement shows it, and two equal moves are two lines;
 *   a line waits or it is matched to one entry that moved the same money at the same bank;
 *   an entry taken back on its own day never was, so its line waits again; on a later day both days count and the line stays;
 *   a statement is agreed only at the figure the bank's own moves add up to.
 * After every step the trial balance of any day, the bank lines, the documents and the clearance report must say the same.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays that one, LF_PLAY_STEPS sets how long, LF_PLAY_STORY=1 tells it.
 */
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';
import { playBank } from './helpers/bankPlay';
import { playsOf } from './helpers/dice';

const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;

describe('the bank, played', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('bank-play'); });
  after(() => app?.stop());

  for (const seed of playsOf([1, 2, 3, 4])) test(`play ${seed}`, { timeout: 300_000 }, () => playBank(app, seed, STEPS));
});
