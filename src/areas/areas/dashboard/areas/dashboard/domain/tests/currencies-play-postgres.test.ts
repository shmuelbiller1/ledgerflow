/**
 * Money in other currencies, played (#1659): invoices and bills in two foreign currencies, rates that move every day, payments
 * and part payments at another day's rate, several documents in one payment, payments and documents taken back, and the
 * credits used at another rate and paid back, month-end revaluation done, done twice, undone and done again, in books kept in USD, EUR, JPY and KWD.
 * The second calculation is written from the rules, in whole smallest units (BigInt), and never calls the program's own:
 *   a document stands in the books at its own rate; a part paid takes its share at that rate, the last part takes the rest;
 *   the bank gets the money at the rate of the day it was paid; the difference, and nothing else, is in the exchange account;
 *   a revaluation brings what is open to the rate of its day and is gone the day after.
 * After every step the trial balance of any day, the balance sheet and the documents must say the same.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays that one, LF_PLAY_STEPS sets how long, LF_PLAY_STORY=1 tells it.
 */
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';
import { playCurrencies } from './helpers/currenciesPlay';

const SEEDS = process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : [1, 2, 3, 4];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 40;

describe('money in other currencies, played', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('currencies-play'); });
  after(() => app?.stop());

  for (const seed of SEEDS) test(`play ${seed}`, { timeout: 300_000 }, () => playCurrencies(app, seed, STEPS));
});
