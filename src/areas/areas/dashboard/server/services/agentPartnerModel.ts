/**
 * #1470: what an outside assistant is told about how these books work, in its first answer (`capabilities`, field `model`).
 *
 * An assistant that knows other bookkeeping programs takes the books for a list of transactions, and makes a new account or
 * a new set of books for every branch, project or vehicle. Here every line has coordinates. This file says so, says where a
 * label goes in each action this connection may prepare, and gives examples with the labels these books really have
 * (`books.labels`, agentOverview.ts). It only names what works: outside-assistant-labels-postgres.test.ts sends every
 * example that is given here.
 */
import type { AgentGrantContext } from '../auth/agentGrant';
import { PARTNER_SIDE_BY_SIDE_REPORTS, type PartnerBooksShape, type PartnerModel } from '../../lib/agentPartnerContract';
import { partnerActionNames } from './agentPrepare';

const IDEA = 'These books are not a list of transactions. Every line of every entry has its own coordinates: account, date, currency, tax, and one value of each label the books keep (such as company, branch, project or vehicle). Reports can be asked for any combination of the labels, so one set of books answers every such question at once.';
const RULES = [
  'Before you prepare anything, look at the labels and values that are there and use them. Ask the person when it is not clear which value fits.',
  'Do not make a new account, customer or set of books for a branch, project, vehicle or company: that is a label value. An account says what the money was for (rent, fuel); a label says where or for whom.',
  'Labels sit on lines, not only on the whole entry. Lines of one bill, invoice or entry can carry different values, and one line can carry a value of every label at once.',
  'A value on the line counts before a value on the whole entry. A line without a value is "Unassigned" in reports.',
  'Cash flow by label also needs the label on the bank line of the entry; an entry of journal.create can give it there. Profit by label needs only the lines of income and cost.',
  'Currency, tax and labels do not depend on each other. Each document keeps its own currency, tax has its own lines, and reports are in the currency of the books.',
];

/** Where a label goes in each action. One that this connection may not prepare is left out. */
const WHERE: Readonly<Record<string, string>> = {
  'journal.create': 'transaction.lines[].dimensions',
  'bill.create': 'bill.splits[].dimensions',
  'invoice.create': 'invoice.items[].dimensions',
  'reconciliations.banklinesplit': 'splits[].dimensions',
};

function exampleOf(books: PartnerBooksShape | undefined): { label: string; first: string; second: string } {
  const labels = books?.labels ?? [];
  const label = labels.find(row => !row.isCompany && row.values.length > 1) ?? labels.find(row => !row.isCompany && row.values.length) ?? labels.find(row => row.values.length) ?? labels.find(row => !row.isCompany) ?? labels[0];
  return { label: label?.id ?? 'project', first: label?.values[0]?.id ?? 'A', second: label?.values[1]?.id ?? 'B' };
}

export function partnerModel(context: AgentGrantContext, books?: PartnerBooksShape): PartnerModel {
  const { label, first, second } = exampleOf(books);
  const names = new Set(context.operations.includes('drafts.prepare') ? partnerActionNames(context) : []);
  const where = Object.fromEntries(Object.entries(WHERE).filter(([action]) => names.has(action)));
  return {
    idea: IDEA, rules: RULES,
    ...(Object.keys(where).length ? {
      labelling: {
        form: `"dimensions": {"<label id>": "<value id>"}, for example {"${label}": "${first}"}. Give a value of every label that applies.`, where,
        ...(names.has('journal.create') ? {
          split: `To share one line of an entry over several values give it "splitAllocations": [{"dimensions": {"${label}": "${first}"}, "weight": 0.6}, {"dimensions": {"${label}": "${second}"}, "weight": 0.4}]. The weights add up to 1 and no cent is lost. One share can carry several labels, and what all shares have in common goes in the line’s own dimensions. On a bill or an invoice, write one line for each value.`,
        } : {}),
        ...(names.has('workspace.dimensionnodes') ? { newValue: 'The action workspace.dimensionnodes adds values to a label; it is prepared like any other.' } : {}),
        ...(names.has('bill.create') ? {
          example: {
            action: 'bill.create',
            input: { bill: {
              vendorId: '<id of the vendor>', vendorName: '<name>', number: '<bill number>', date: '2026-03-20', dueDate: '2026-04-20', status: 'pending', amountCents: 90000, currency: books?.currency ?? '<currency>',
              splits: [
                { description: 'First part', amountCents: 60000, accountId: '<id of the account>', dimensions: { [label]: first } },
                { description: 'Second part', amountCents: 30000, accountId: '<id of the account>', dimensions: { [label]: second } },
              ],
            } },
          },
        } : {}),
        newLabel: 'A new label, such as "Vehicle", is added by a person in Settings. Suggest it when they want to follow something no label covers.',
      },
    } : {}),
    // with one company only for assistants, full reports are refused, so none is offered
    ...(books && !books.onlyCompany ? {
      sideBySide: {
        reports: [...PARTNER_SIDE_BY_SIDE_REPORTS],
        example: { report: 'by-label', params: { dimensionId: label, startDate: '2026-01-01', endDate: '2026-12-31' } },
        note: 'by-label: profit and loss with a column for every value of one label, which add up to the whole (columnsLeftOut says how many are not shown). balance-sheet-by-label: the balances of one value, and what carries none.',
      },
    } : {}),
  };
}
