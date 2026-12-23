/**
 * Recording clear bank matches alone (docs/PLAN.md §20). Once a day, and only for books where an owner turned it on.
 *
 * What is certain is decided by `matchBankLines`; this file only adds the owner's amount and does it. Each payment goes
 * through the same command a person's press does, in the owner's name, so the closed month, the approval limit, the plan
 * and the history all count. Inside the save, the switch, the line and the invoice or bill are read once more: turning
 * the switch off, a line the bank changed or a payment made meanwhile stops it. It never pays anyone, sends anything or
 * deletes anything.
 */
import crypto from 'node:crypto';
import { getDb, type Firestore } from '../db/firestore';
import type { BankLineMatch } from '../../lib/bankLineMatches';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { calculateAmountDue } from '../../lib/documentMath';
import { formatCurrency } from '../../lib/moneyFormat';
import { workspaceRole } from '../../lib/periodLock';
import { RECORD_MATCHES, recordMatchesOn, type RecordMatchesSwitch } from '../../lib/scheduledWork';
import type { BankStatementLine } from '../../types';
import { bankLinePayCommand } from '../commands/reconciliations';
import { OWNERS } from '../commands/types';
import { CommandRefusal, runRegisteredCommand } from '../utils/commandExecutor';
import { withEntryOrigin } from '../utils/entryOriginContext';
import { syntheticReq } from './agentRunWorkerSupport';
import { findBankLineMatches } from './bankLineMatchService';
import { notify } from './notificationService';
import { byCodeUnit } from '../../lib/codeUnitOrder';

/** At most this many for one set of books a day; the rest wait for the next day. */
const A_DAY = 100;
const stop = (why: string) => new CommandRefusal(why, 409, 'NOT_CERTAIN_ANY_MORE');

type Certain = BankLineMatch & { verdict: 'clear' };
export interface RecordedMatch { lineId: string; documentId: string; documentKind: 'invoice' | 'bill'; amountCents: number; transactionId: string }

/** Certain, on a known bank account, and not above the owner's amount. */
export const mayRecordAlone = (match: BankLineMatch, on: RecordMatchesSwitch): match is Certain =>
  match.verdict === 'clear' && match.documents.length === 1 && !!match.line.accountId && Math.abs(match.line.amountCents) <= (on.askAboveCents ?? 0);

/** One match, recorded once: the bank line's id is the key, so a second worker or a second day changes nothing. */
export async function recordMatchAlone(db: Firestore, workspaceId: string, on: Required<RecordMatchesSwitch>, match: Certain): Promise<{ recorded: RecordedMatch } | { refused: string }> {
  const { line, documents: [doc] } = match;
  const definition: typeof bankLinePayCommand = {
    ...bankLinePayCommand,
    roles: OWNERS,
    async handler(ctx, tx, input) {
      const now = recordMatchesOn(ctx.workspace, bookCurrencyFrom(ctx.workspace as never) ?? '');
      if (!now || now.byUid !== on.byUid || Math.abs(line.amountCents) > now.askAboveCents) throw stop('The switch was changed');
      const lineRef = ctx.db.collection('bankLines').doc(line.id);
      const stored = (await tx.get(lineRef)).data() as BankStatementLine | undefined;
      if (stored?.workspaceId !== workspaceId || stored.status !== 'pending' || stored.bankChange || stored.recordedAlone
        || stored.amountCents !== line.amountCents || String(stored.date).slice(0, 10) !== line.date || stored.accountId !== line.accountId || String(stored.description || '') !== line.description) throw stop('The bank line changed');
      const open = (await tx.get(ctx.db.collection(doc.kind === 'invoice' ? 'invoices' : 'bills').doc(doc.id))).data();
      if (open?.workspaceId !== workspaceId || calculateAmountDue(open) !== Math.abs(line.amountCents)) throw stop(`The ${doc.kind} changed`);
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
  const once = `match:${crypto.createHash('sha256').update(line.id).digest('hex').slice(0, 40)}`;
  const outcome = await withEntryOrigin({ via: 'auto_match', from: { kind: 'bankLine', id: line.id }, pays: { kind: doc.kind, id: doc.id }, switchedOnBy: on.byUid },
    () => runRegisteredCommand(syntheticReq(on.byUid, once, input), { definition: definition as never, workspaceId, input }, { getDb: () => db }));
  if (!outcome.ok) return { refused: outcome.message };
  if (outcome.replayed) return { refused: 'It was recorded before' };
  const { transactionId } = outcome.data as { transactionId: string };
  return { recorded: { lineId: line.id, documentId: doc.id, documentKind: doc.kind, amountCents: line.amountCents, transactionId } };
}

export interface MatchRecordingRun { workspaces: number; recorded: number; asked: number; refused: number; errors: number }

export async function recordClearMatches(db: Firestore): Promise<MatchRecordingRun> {
  const run: MatchRecordingRun = { workspaces: 0, recorded: 0, asked: 0, refused: 0, errors: 0 };
  const rows = await db.readRows<{ id: string; data: Record<string, unknown> }>(
    `select id, data from ${db.tableSource('workspaces')} where data->'scheduledWorkflows'->$1->>'enabled' = 'true' order by id`, [RECORD_MATCHES]);
  for (const { id: workspaceId, data } of rows) {
    const home = bookCurrencyFrom(data as never) ?? '';
    const on = recordMatchesOn(data, home);
    // the person who said yes must still be an owner of these books
    if (data.deletedAt || !on || workspaceRole(data as never, on.byUid) !== 'owner') continue;
    run.workspaces++;
    try {
      const { matches } = await findBankLineMatches(db, workspaceId, data);
      const certain = matches.filter((match): match is Certain => mayRecordAlone(match, on));
      run.asked += matches.length - certain.length;
      const done: Array<{ match: Certain; recorded: RecordedMatch }> = [];
      for (const match of certain.slice(0, A_DAY)) {
        const answer = await recordMatchAlone(db, workspaceId, on, match);
        if ('recorded' in answer) done.push({ match, recorded: answer.recorded });
        else run.refused++;
      }
      run.recorded += done.length;
      if (done.length) await tell(db, workspaceId, home, done.map(({ match }) => match));
    } catch (error) {
      // one set of books must not stop the others
      run.errors++;
      console.error(`[matchRecording] failed for workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return run;
}

async function tell(db: Firestore, workspaceId: string, home: string, done: Certain[]) {
  const named = done.slice(0, 5).map(({ line, documents: [doc] }) => `${doc.number || doc.id}, ${doc.partyName || doc.kind}, ${formatCurrency(line.amountCents, home)}`).join('; ');
  await notify(db, {
    workspaceId, kind: 'workflow.ready', linkTab: 'transactions',
    title: done.length === 1 ? '1 bank payment was recorded for you' : `${done.length} bank payments were recorded for you`,
    message: `${named}${done.length > 5 ? '; …' : ''}. Each bank line fitted exactly one open invoice or bill. Under Entries, "How it was entered" finds them.`,
    eventKey: `recordMatches:${crypto.createHash('sha256').update(done.map(match => match.line.id).sort(byCodeUnit).join('\n')).digest('hex').slice(0, 24)}`,
  });
}

export async function runDailyMatchRecording(): Promise<MatchRecordingRun> { return recordClearMatches(getDb()); }
