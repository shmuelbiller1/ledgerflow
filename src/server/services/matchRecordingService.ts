/**
 * Recording clear bank matches alone (docs/PLAN.md §20). Once a day, and only for books where an owner turned it on.
 *
 * What is certain is decided by `matchBankLines`; this file only adds the owner's amount and does it. Each payment goes
 * through the same command a person's press does, in the owner's name, so the closed month, the approval limit, the plan
 * and the history all count. Inside the save, the switch and the line are read once more and the same question is asked
 * again (`findBankLineMatches`): turning the switch off, a line the bank changed, or a bill, an entry or a second bank
 * line that came meanwhile stops it. It never pays anyone, sends anything or
 * deletes anything.
 *
 * A line that no open invoice or bill fits, and that a rule an owner approved covers (`matchLinesByRules`), goes to the
 * rule's account in the same way, under the same switch and amount.
 */
import crypto from 'node:crypto';
import { getDb, type Firestore, type Transaction } from '../db/firestore';
import { mayRecordByRule, type RuledBankLine } from '../../areas/banking/domain/bankLineRules';
import type { BankLineMatch, WaitingBankLine } from '../../areas/banking/domain/bankLineMatches';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatCurrency } from '../../lib/moneyFormat';
import { workspaceRole } from '../../lib/periodLock';
import { automationStopped, booksAtRest, RECORD_MATCHES, recordMatchesOn, type RecordMatchesSwitch } from '../../lib/scheduledWork';
import type { BankStatementLine } from '../../types';
import { bankLinePayCommand, bankLineSplitCommand } from '../../areas/banking/commands/reconciliations';
import { OWNERS, type CommandContext } from '../commands/types';
import { CommandRefusal, runRegisteredCommand } from '../utils/commandExecutor';
import { withEntryOrigin } from '../utils/entryOriginContext';
import { syntheticReq } from './agentRunWorkerSupport';
import { findBankLineMatches, type ReadRates } from '../../areas/banking/server/bankLineMatchService';
import { prepareSplitBankLineBudget, splitBankLineInTransaction } from '../../areas/banking/server/bankLineService';
import { notify } from './notificationService';
import { byCodeUnit } from '../../lib/codeUnitOrder';

/** At most this many for one set of books a day; the rest wait for the next day. */
const A_DAY = 100;
const onceFor = (lineId: string) => `match:${crypto.createHash('sha256').update(lineId).digest('hex').slice(0, 40)}`;
const UNSURE = 'Something else may fit this bank line now';
const stop = (why: string) => new CommandRefusal(why, 409, 'NOT_CERTAIN_ANY_MORE');

type Certain = BankLineMatch & { verdict: 'clear' };
export interface RecordedMatch { lineId: string; documentId: string; documentKind: 'invoice' | 'bill'; amountCents: number; transactionId: string }

/** Inside the save: the switch still stands and the bank line is still the one that was looked at. */
async function stillTheSame(ctx: CommandContext, tx: Transaction, on: Required<RecordMatchesSwitch>, line: Pick<WaitingBankLine, 'id' | 'amountCents' | 'date' | 'accountId' | 'description'>, homeCents: number) {
  const now = recordMatchesOn(ctx.workspace, bookCurrencyFrom(ctx.workspace as never) ?? '');
  if (automationStopped(ctx.workspace) || !now || now.byUid !== on.byUid || homeCents > now.askAboveCents) throw stop('The switch was changed');
  const ref = ctx.db.collection('bankLines').doc(line.id);
  const stored = (await tx.get(ref)).data() as BankStatementLine | undefined;
  if (stored?.workspaceId !== ctx.workspaceId || stored.status !== 'pending' || stored.bankChange || stored.recordedAlone
    || stored.amountCents !== line.amountCents || String(stored.date).slice(0, 10) !== line.date || stored.accountId !== line.accountId || String(stored.description || '') !== line.description) throw stop('The bank line changed');
  return ref;
}

/** Certain, on a known bank account, and not above the owner's amount, which is in the books' currency. */
export const mayRecordAlone = (match: BankLineMatch, on: RecordMatchesSwitch): match is Certain =>
  match.verdict === 'clear' && match.documents.length === 1 && !!match.line.accountId && match.homeCents !== null && match.homeCents <= (on.askAboveCents ?? 0);

/** One match, recorded once: the bank line's id is the key, so a second worker or a second day changes nothing. */
export async function recordMatchAlone(db: Firestore, workspaceId: string, on: Required<RecordMatchesSwitch>, match: Certain, rates: ReadRates = new Map(), worldScope?: string): Promise<{ recorded: RecordedMatch } | { refused: string }> {
  const { line, documents: [doc] } = match;
  const definition: typeof bankLinePayCommand = {
    ...bankLinePayCommand,
    roles: OWNERS,
    async handler(ctx, tx, input) {
      const lineRef = await stillTheSame(ctx, tx, on, line, match.homeCents!);
      const { matches } = await findBankLineMatches(ctx.db, workspaceId, ctx.workspace, { saving: { tx, amountCents: line.amountCents }, rates, ...(worldScope ? { worldScope } : {}) });
      const now = matches.find(match => match.line.id === line.id);
      if (!now?.documents.some(({ kind, id }) => kind === doc.kind && id === doc.id)) throw stop(`The ${doc.kind} changed`);
      if (!mayRecordAlone(now, on)) throw stop(UNSURE);
      const result = await bankLinePayCommand.handler(ctx, tx, input);
      const recordedAlone: BankStatementLine['recordedAlone'] = { at: new Date().toISOString(), paymentId: result.paymentId, transactionId: result.transactionId, switchedOnBy: on.byUid };
      tx.update(lineRef, { recordedAlone });
      return result;
    },
    audit(input, result) {
      const said = bankLinePayCommand.audit(input, result);
      return { ...(Array.isArray(said) ? said[0] : said), description: `Recorded without asking: bank line ${line.id} pays ${doc.kind} ${doc.number || doc.id}, the only one that fits` };
    },
  };
  const input = { id: line.id, bankAccountId: line.accountId, allocations: [{ documentId: doc.id, amountCents: doc.dueCents }] };
  const outcome = await withEntryOrigin({ via: 'auto_match', from: { kind: 'bankLine', id: line.id }, pays: { kind: doc.kind, id: doc.id }, switchedOnBy: on.byUid },
    () => runRegisteredCommand(syntheticReq(on.byUid, onceFor(line.id), input), { definition: definition as never, workspaceId, input }, { getDb: () => db }));
  if (!outcome.ok) return { refused: outcome.message };
  if (outcome.replayed) return { refused: 'It was recorded before' };
  const { transactionId } = outcome.data as { transactionId: string };
  return { recorded: { lineId: line.id, documentId: doc.id, documentKind: doc.kind, amountCents: line.amountCents, transactionId } };
}

/** One line an approved rule covers, recorded once under the same key as a payment would be, so never both. */
export async function recordByRuleAlone(db: Firestore, workspaceId: string, on: Required<RecordMatchesSwitch>, found: RuledBankLine, worldScope?: string): Promise<{ transactionId: string } | { refused: string }> {
  const { line, rule, suggestion } = found;
  const cents = Math.abs(line.amountCents);
  const definition: typeof bankLineSplitCommand = {
    ...bankLineSplitCommand,
    roles: OWNERS,
    async handler(ctx, tx) {
      const lineRef = await stillTheSame(ctx, tx, on, line, cents);
      // a rule changed, paused, deleted or no longer approved since this line was looked at stops it
      const { ruled } = await findBankLineMatches(ctx.db, workspaceId, ctx.workspace, { saving: { tx, amountCents: line.amountCents }, ...(worldScope ? { worldScope } : {}) });
      const now = ruled.find(each => each.line.id === line.id);
      if (now?.rule.id !== rule.id || now.suggestion.accountId !== suggestion.accountId) throw stop('The rule was changed');
      if (!mayRecordByRule(now, on, ctx.workspace)) throw stop(UNSURE);
      const { contactId, contactKind, tags, dimensions, ruleIds, accountId } = now.suggestion;
      const contact = contactId ? (await tx.get(ctx.db.collection(contactKind === 'customer' ? 'customers' : 'vendors').doc(contactId))).data() : undefined;
      const spread = {
        workspaceId, uid: ctx.actor, bankLineId: line.id, bankAccountId: line.accountId, splits: [{ accountId, amountCents: cents, dimensions }],
        entry: { tags, ...(contact?.workspaceId === workspaceId && contact.name ? { payee: String(contact.name) } : {}),
          metadata: { suggestedByRules: ruleIds, suggestedAccountId: accountId, ...(contactId ? { contactId, contactKind } : {}) } },
      };
      const result = await splitBankLineInTransaction(ctx.db, tx, spread, ctx.prepared as never);
      const recordedAlone: BankStatementLine['recordedAlone'] = { at: new Date().toISOString(), ruleId: rule.id, transactionId: result.transactionId, switchedOnBy: on.byUid };
      tx.update(lineRef, { recordedAlone });
      return result;
    },
    async prepare(ctx) {
      return prepareSplitBankLineBudget(ctx.db, { workspaceId, uid: ctx.actor, bankLineId: line.id, bankAccountId: line.accountId, splits: [{ accountId: suggestion.accountId, amountCents: cents }] });
    },
    audit(input, result) {
      const said = bankLineSplitCommand.audit(input, result);
      const row = Array.isArray(said) ? said[0] : said;
      return { ...row, details: { ...row.details, entryDate: line.date, ruleId: rule.id }, description: `Recorded without asking: bank line ${line.id} to ${suggestion.accountName || suggestion.accountId}, by the approved rule "${rule.name}"` };
    },
  };
  const input = { id: line.id, bankAccountId: line.accountId, splits: [{ accountId: suggestion.accountId, amountCents: cents }] };
  const outcome = await withEntryOrigin({ via: 'auto_rule', from: { kind: 'bankLine', id: line.id }, rule, switchedOnBy: on.byUid },
    () => runRegisteredCommand(syntheticReq(on.byUid, onceFor(line.id), input), { definition: definition as never, workspaceId, input }, { getDb: () => db }));
  if (!outcome.ok) return { refused: outcome.message };
  if (outcome.replayed) return { refused: 'It was recorded before' };
  return { transactionId: (outcome.data as { transactionId: string }).transactionId };
}

export interface MatchRecordingRun { workspaces: number; recorded: number; asked: number; refused: number; errors: number }

/** One set of books, inside the owner's limits. The daily round calls this without its own notices. */
export async function recordClearMatchesForWorkspace(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  options: { notify?: boolean; worldScope?: string } = {},
): Promise<MatchRecordingRun> {
  const run: MatchRecordingRun = { workspaces: 0, recorded: 0, asked: 0, refused: 0, errors: 0 };
  const home = bookCurrencyFrom(data as never) ?? '';
  const on = recordMatchesOn(data as never, home);
  // the person who said yes must still be an owner of these books
  if (booksAtRest(data) || automationStopped(data) || !on || workspaceRole(data as never, on.byUid) !== 'owner') return run;
  run.workspaces = 1;
  try {
    const rates: ReadRates = new Map();
    const { matches, ruled, unmatched } = await findBankLineMatches(db, workspaceId, data, { rates, ...(options.worldScope ? { worldScope: options.worldScope } : {}) });
    const certain = matches.filter((match): match is Certain => mayRecordAlone(match, on));
    const byRule = ruled.filter(found => mayRecordByRule(found, on, data));
    run.asked += matches.length - certain.length + ruled.length - byRule.length + unmatched.length;
    const done: Array<{ match: Certain; recorded: RecordedMatch }> = [];
    for (const match of certain.slice(0, A_DAY)) {
      const answer = await recordMatchAlone(db, workspaceId, on, match, rates, options.worldScope);
      if ('recorded' in answer) done.push({ match, recorded: answer.recorded });
      else run.refused++;
    }
    const doneByRule: RuledBankLine[] = [];
    for (const found of byRule.slice(0, A_DAY - done.length)) {
      const answer = await recordByRuleAlone(db, workspaceId, on, found, options.worldScope);
      if ('transactionId' in answer) doneByRule.push(found);
      else run.refused++;
    }
    run.recorded += done.length + doneByRule.length;
    if (options.notify !== false) {
      if (done.length) await tell(db, workspaceId, done.map(({ match }) => match));
      if (doneByRule.length) await tellByRule(db, workspaceId, home, doneByRule);
    }
  } catch (error) {
    run.errors++;
    console.error(`[matchRecording] failed for workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return run;
}

export async function recordClearMatches(db: Firestore): Promise<MatchRecordingRun> {
  const run: MatchRecordingRun = { workspaces: 0, recorded: 0, asked: 0, refused: 0, errors: 0 };
  const rows = await db.readRows<{ id: string; data: Record<string, unknown> }>(
    `select id, data from ${db.tableSource('workspaces')} where data->'scheduledWorkflows'->$1->>'enabled' = 'true' order by id`, [RECORD_MATCHES]);
  for (const { id: workspaceId, data } of rows) {
    const one = await recordClearMatchesForWorkspace(db, workspaceId, data);
    run.workspaces += one.workspaces;
    run.recorded += one.recorded;
    run.asked += one.asked;
    run.refused += one.refused;
    run.errors += one.errors;
  }
  return run;
}

async function tellByRule(db: Firestore, workspaceId: string, home: string, done: RuledBankLine[]) {
  const named = done.slice(0, 5).map(({ line, suggestion }) => `${line.description || line.date}, ${suggestion.accountName || suggestion.accountId}, ${formatCurrency(line.amountCents, home)}`).join('; ');
  await notify(db, {
    workspaceId, kind: 'workflow.ready', linkTab: 'transactions',
    title: done.length === 1 ? '1 bank line was recorded by a rule you approved' : `${done.length} bank lines were recorded by rules you approved`,
    message: `${named}${done.length > 5 ? '; …' : ''}. Under Entries, "How it was entered" finds them.`,
    eventKey: `recordByRule:${crypto.createHash('sha256').update(done.map(({ line }) => line.id).sort(byCodeUnit).join('\n')).digest('hex').slice(0, 24)}`,
  });
}

async function tell(db: Firestore, workspaceId: string, done: Certain[]) {
  const named = done.slice(0, 5).map(({ line, documents: [doc] }) => `${doc.number || doc.id}, ${doc.partyName || doc.kind}, ${formatCurrency(line.amountCents, line.currency)}`).join('; ');
  await notify(db, {
    workspaceId, kind: 'workflow.ready', linkTab: 'transactions',
    title: done.length === 1 ? '1 bank payment was recorded for you' : `${done.length} bank payments were recorded for you`,
    message: `${named}${done.length > 5 ? '; …' : ''}. Each bank line fitted exactly one open invoice or bill. Under Entries, "How it was entered" finds them.`,
    eventKey: `recordMatches:${crypto.createHash('sha256').update(done.map(match => match.line.id).sort(byCodeUnit).join('\n')).digest('hex').slice(0, 24)}`,
  });
}

export async function runDailyMatchRecording(): Promise<MatchRecordingRun> { return recordClearMatches(getDb()); }
