import { z } from '../../lib/validation';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { WORLD_CURRENCIES } from '../../lib/currencyMinorUnits';
import { planCurrencyCorrection, renameCurrency, type CorrectionBlocker, type CorrectionPlan } from '../../lib/homeCurrencyCorrection';
import { recordMatchesOn } from '../../lib/scheduledWork';
import { MOST_ROWS, readCurrencyRows } from '../db/pg/currencyCorrectionRows';
import { RESTORE_COLLECTIONS } from '../services/workspaceRestoreService';
import { CommandRefusal } from '../utils/commandExecutor';
import { OWNERS, type CommandContext, type CommandDefinition } from './types';

const code = z.string().trim().length(3).transform(value => value.toUpperCase());
/** `from`: the currency the person saw as the books' own, so a page left open cannot correct twice. */
export const correctCurrencyInput = z.object({ from: code, to: code }).strict();
type Input = z.output<typeof correctCurrencyInput>;
interface CorrectCurrencyResult { workspaceId: string; from: string; to: string; records: number; reversible: boolean }

const TABLES = [...RESTORE_COLLECTIONS.map(table => table.coll), 'banks', 'integrationConnections'];

/** Why the numbers may not simply be named in another currency; the screen says the same in the person's language. */
const WHY: Record<CorrectionBlocker, string> = {
  decimals: 'the two currencies have a different number of decimals',
  closed: 'a month is closed',
  taxReturn: 'a tax return is saved',
  payroll: 'there are pay runs',
  otherCurrency: 'something is recorded in another currency',
  rate: 'something was converted with an exchange rate',
  bank: 'a connected bank reports its lines in the old currency',
  online: 'a payment went through an online payment service',
  linkedBooks: 'an entry is linked to another set of books',
  drafts: 'prepared work is still waiting for someone’s review',
  tooMany: `there are more than ${MOST_ROWS} records`,
  moved: 'the business already moved to another home currency',
};

type Reader = Parameters<typeof readCurrencyRows>[0];
async function plan(ctx: Pick<CommandContext, 'workspaceId'>, workspace: Record<string, unknown>, reader: Reader, input: Input): Promise<CorrectionPlan> {
  const home = bookCurrencyFrom(workspace as never);
  if (!home) throw new CommandRefusal('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
  if (home !== input.from) throw new CommandRefusal(`These books are kept in ${home}. Reload the page and look again.`, 409, 'CONFLICT');
  if (input.to === home || !(WORLD_CURRENCIES as readonly string[]).includes(input.to)) {
    throw new CommandRefusal(`Choose another currency than ${home} from the list`, 400, 'INVALID_INPUT');
  }
  const { rows, tooMany, openDrafts } = await readCurrencyRows(reader, ctx.workspaceId, TABLES);
  const found = planCurrencyCorrection({ workspace, rows, openDrafts }, input.from, input.to);
  if (tooMany) found.blockers.push('tooMany');
  if (found.blockers.length) {
    throw new CommandRefusal(`The home currency cannot simply be corrected: ${found.blockers.map(blocker => WHY[blocker]).join('; ')}. Nothing was changed.`,
      409, 'CONFLICT', { blockers: found.blockers, currencies: found.others });
  }
  return found;
}

/**
 * The home currency was picked wrong when the books were opened (#1319 ANY-8 a). Every amount keeps its number and only the
 * currency it is named in changes, in one transaction. A business that moved to another currency is refused here by what its
 * books hold, because its old amounts were right.
 */
export const workspaceCorrectCurrencyCommand: CommandDefinition<typeof correctCurrencyInput, CorrectCurrencyResult> = {
  name: 'workspace.correctcurrency', apiKeyScope: 'write:workspaces', peopleOnly: true, input: correctCurrencyInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const workspace = (await tx.get(ref)).data() as Record<string, unknown>;
    const { changes, already } = await plan(ctx, workspace, tx, input);
    // the books first: the database compares each entry with the currency its books are kept in
    tx.update(ref, { currency: input.to, ...(workspace.priceLists ? { priceLists: renameCurrency(workspace.priceLists, input.from, input.to) } : {}) });
    for (const change of changes) tx.update(ctx.db.collection(change.collection).doc(change.id), change.fields);
    return { workspaceId: ctx.workspaceId, from: input.from, to: input.to, records: changes.length, reversible: already === 0 };
  },
  async preview(ctx, input) {
    const workspace = ctx.workspace as Record<string, unknown>;
    const { changes, sentInvoices } = await plan(ctx, workspace, ctx.db, input);
    const matching = recordMatchesOn(workspace, input.from) ? 1 : 0;
    return {
      title: `Correct the home currency from ${input.from} to ${input.to}`,
      lines: [
        `Every number stays the same: 100 ${input.from} becomes 100 ${input.to}. Nothing is converted`,
        `${changes.length} records change their currency name`,
        ...(sentInvoices ? [`${sentInvoices} invoices were already sent in ${input.from}; tell those customers`] : []),
        ...(matching ? ['Recording clear bank matches without asking turns off until you set its amount again'] : []),
      ],
      counts: { records: changes.length, sentInvoices, matching },
    };
  },
  audit(_input, result) {
    return {
      action: 'HOME_CURRENCY_CORRECTED', entityType: 'workspaces', entityId: result.workspaceId,
      description: `Home currency corrected from ${result.from} to ${result.to}: no number changed, ${result.records} records renamed`,
      details: { from: result.from, to: result.to, records: result.records },
    };
  },
  inverse(_input, result) {
    // something was already in the new currency before: turning it back would rename that too
    return result.reversible ? { command: 'workspace.correctcurrency', input: { from: result.to, to: result.from } } : null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Correct a home currency that was picked wrong when the books were opened: every number stays and only its currency name changes; do not use it for a business that moved to another currency or to convert amounts.',
    example: { from: 'USD', to: 'EUR' },
    refusals: [
      { code: 'CONFLICT', when: 'The books hold something that shows the old currency was right, or that cannot be renamed: another currency, a rate, a closed month, a tax return, pay runs, a bank’s own lines, an online payment, linked books or prepared work.', next: 'Read the reasons in the answer; if the business really moved, open new books from the day it moved.' },
      { code: 'INVALID_INPUT', when: 'The new currency is unknown or the same as the old one.', next: 'Choose another currency from the list.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to correct it.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and correct it in Settings → Currencies.' },
    ],
  },
};
