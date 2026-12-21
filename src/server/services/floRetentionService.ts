/**
 * FLO-Q (#1456): the retention sweep for Flo quality records — D1 and D3, on a schedule.
 *
 * It lives beside `floQualityService` rather than inside it because it is a *job*, not a route or a turn
 * write: `jobs/jobRegistry.ts` runs it daily, next to the other maintenance passes. It only reads and
 * writes the quality collections; the ledger, the accounting audit and the security audit are untouched.
 */
import { FieldValue, getDb, type Firestore } from '../db/firestore';
import { retentionExpired, supportContentExpiresAt } from '../../lib/floQuality/retention';
import { FLO_COLLECTIONS, recordProposalOutcome, type FloExecutionRecord } from './floQualityService';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A row can disappear between the query and the write (the metadata phase deletes what the diagnostics
 * phase is looking at). That is not a failure: the row it aimed at is already gone.
 */
const skipMissing = (error: unknown): void => {
  const code = (error as { code?: unknown })?.code;
  if (code === 5 || code === 404) return;
  if (error instanceof Error && /No document to update/.test(error.message)) return;
  throw error;
};

export interface RetentionSweepResult {
  diagnosticsCleared: number;
  executionsDeleted: number;
  feedbackRedacted: number;
  ticketsRedacted: number;
  proposalsExpired: number;
  /** Shared content whose case was still open, so its window was pushed to 30 days after the close. */
  contentExtended: number;
  /** A ticket whose messages could not be redacted in this pass; its row keeps its due date for the next one. */
  failures: number;
}

/** One page of work per query; a row that has been dealt with leaves the query, so the next page is new. */
const SWEEP_PAGE = 200;
/** A bound on each phase, so one very large backfill cannot run past the maintenance window. */
const SWEEP_MAX_PAGES = 50;

/**
 * Apply D1/D3. Never touches the ledger, the accounting audit or the security audit.
 *
 * Every phase is driven by its own **due date**, one page at a time, and each row it handles stops being
 * due: diagnostics are cleared and their due marker is removed, expired metadata is deleted, redacted
 * content loses its `contentExpiresAt` and an extended case gets a later one. So the sweep cannot spend
 * every run on the same unexpired rows, it reaches rows beyond the first page once that page is dealt
 * with, and running it twice changes nothing the first run left alone.
 *
 * Shared content always has a finite life: 30 days from the moment it was shared, and if the case is
 * still open when that comes due, the window is pushed to 30 days after the case closes. A ticket's
 * messages are redacted in pages, so a case with more than one page is still cleaned completely.
 */
export async function sweepFloRetention(db: Firestore, now: Date = new Date()): Promise<RetentionSweepResult> {
  const result: RetentionSweepResult = {
    diagnosticsCleared: 0, executionsDeleted: 0, feedbackRedacted: 0, ticketsRedacted: 0, proposalsExpired: 0, contentExtended: 0, failures: 0,
  };
  const nowIso = now.toISOString();
  const executions = () => db.collection(FLO_COLLECTIONS.executions);
  const feedback = () => db.collection(FLO_COLLECTIONS.feedback);

  // 1. Metadata past 90 days: deleted. A deleted row leaves the query, so the page after it is new.
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const due = await executions().where('retention.metadataExpiresAt', '<=', nowIso)
      .orderBy('retention.metadataExpiresAt', 'asc').limit(SWEEP_PAGE).get();
    if (!due.docs.length) break;
    for (const doc of due.docs) {
      await doc.ref.delete();
      result.executionsDeleted += 1;
    }
    if (due.docs.length < SWEEP_PAGE) break;
  }

  // 2. Diagnostics past 30 days: cleared, and the due marker removed with them (so this row is not due
  //    again). Clearing makes the row stop matching, which is what advances the query.
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const due = await executions().where('retention.diagnosticsExpiresAt', '<=', nowIso)
      .orderBy('retention.diagnosticsExpiresAt', 'asc').limit(SWEEP_PAGE).get();
    if (!due.docs.length) break;
    for (const doc of due.docs) {
      const record = doc.data() as unknown as FloExecutionRecord;
      const cleared = Boolean(record.diagnostics);
      // `update()`, not `set(..., { merge: true })`: the stored layer merges objects deeply, so an omitted
      // key in `retention` would be kept rather than removed and the row would stay due forever. A delete
      // sentinel on the dotted path removes the marker itself.
      await doc.ref.update({
        diagnostics: null,
        'retention.diagnosticsExpiresAt': FieldValue.delete(),
        'retention.diagnosticsClass': FieldValue.delete(),
        diagnosticsClearedAt: nowIso, updatedAt: nowIso,
      }).catch(skipMissing);
      if (cleared) result.diagnosticsCleared += 1;
    }
    if (due.docs.length < SWEEP_PAGE) break;
  }

  // 3. Shared support content past its window: redacted (and its ticket's messages), or extended when the
  //    case is still open. Both outcomes move the row out of this query.
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const due = await feedback().where('contentExpiresAt', '<=', nowIso)
      .orderBy('contentExpiresAt', 'asc').limit(SWEEP_PAGE).get();
    if (!due.docs.length) break;
    for (const doc of due.docs) {
      const row = doc.data() as Record<string, unknown>;
      const ticketId = typeof row.ticketId === 'string' ? row.ticketId : undefined;
      let closedAt = typeof row.closedAt === 'string' ? row.closedAt : null;
      if (ticketId && !closedAt) {
        const ticket = await db.collection('supportTickets').doc(ticketId).get();
        const status = ticket.data()?.status;
        if (status === 'closed' || status === 'resolved') closedAt = String(ticket.data()?.updatedAt ?? nowIso);
      }
      const afterClose = closedAt ? supportContentExpiresAt(closedAt) : null;
      if (afterClose && !retentionExpired(afterClose, now)) {
        // The case closed recently: the 30 days are counted from the close, not from the day it was shared.
        await doc.ref.set({ closedAt, contentExpiresAt: afterClose, updatedAt: nowIso }, { merge: true });
        result.contentExtended += 1;
        continue;
      }
      if (ticketId && !closedAt) {
        // Still open: the content stays with its case (D3), and this row is looked at again in 30 days.
        // So even a case nobody ever closes has a date on its content, never an open-ended one.
        await doc.ref.set({ contentExpiresAt: supportContentExpiresAt(nowIso), updatedAt: nowIso }, { merge: true });
        result.contentExtended += 1;
        continue;
      }
      // The ticket's messages go first: the expiry marker is what makes this row due again, so clearing it
      // before the messages are emptied would leave the conversation in place and never retry it. If the
      // message read or write fails, the marker stays and the next sweep tries again.
      if (ticketId) {
        try {
          if (await redactTicketMessages(db, ticketId)) result.ticketsRedacted += 1;
        } catch {
          result.failures += 1;
          continue;
        }
      }
      // `shared: {}` replaces the branch in an `update()` (a deep merge would keep every key inside it, so
      // the customer's words would survive the very write that claims to remove them).
      await doc.ref.update({
        shared: {}, note: null, credentialsRemoved: 0, redactedAt: nowIso,
        contentExpiresAt: FieldValue.delete(), updatedAt: nowIso,
        ...(closedAt ? { closedAt } : {}),
      }).catch(skipMissing);
      result.feedbackRedacted += 1;
    }
    if (due.docs.length < SWEEP_PAGE) break;
  }

  // 4. Drafts nobody decided within a day: expired once. `recordProposalOutcome` writes the state and
  //    the parent counter in one transaction, and an expired row leaves the `state == pending` query.
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const pending = await db.collection(FLO_COLLECTIONS.proposalOutcomes)
      .where('state', '==', 'pending').where('createdAt', '<=', dayAgo)
      .limit(SWEEP_PAGE).get();
    if (!pending.docs.length) break;
    for (const doc of pending.docs) {
      const row = doc.data() as Record<string, unknown>;
      const executionId = String(row.executionId ?? '');
      const stepId = String(row.stepId ?? '');
      const recorded = executionId && stepId
        ? await recordProposalOutcome(db, { workspaceId: String(row.workspaceId ?? ''), executionId, stepId, outcome: 'expired' })
        : 'missing';
      if (recorded !== 'counted' && recorded !== 'repeat') {
        // The parent row is gone (or the link is incomplete): expire the link itself so the sweep advances.
        await doc.ref.set({ state: 'expired', decidedAt: nowIso, updatedAt: nowIso }, { merge: true });
      }
      if (recorded === 'counted') result.proposalsExpired += 1;
    }
    if (pending.docs.length < SWEEP_PAGE) break;
  }
  return result;
}

/** Replace every message body of a closed case, in pages: a long conversation is still all redacted. */
async function redactTicketMessages(db: Firestore, ticketId: string): Promise<boolean> {
  const placeholder = '[removed after the 30-day support retention]';
  let redacted = false;
  for (let skip = 0; skip < 10_000; skip += SWEEP_PAGE) {
    // Order by the document key, not by a `data.id` field: a support message written by the support
    // command does not carry one, and a field that is absent sorts as null, so paging on it can skip
    // rows and leave a message body in place after the retention deadline.
    const page = await db.collection('supportMessages').where('ticketId', '==', ticketId)
      .orderBy('__name__', 'asc').offset(skip).limit(SWEEP_PAGE).get();
    if (!page.docs.length) break;
    for (const message of page.docs) {
      if (message.data()?.body === placeholder) continue;
      await message.ref.set({ body: placeholder }, { merge: true });
      redacted = true;
    }
    if (page.docs.length < SWEEP_PAGE) break;
  }
  return redacted;
}

/** The scheduled entry point (jobs/jobRegistry.ts): the same sweep, on the application handle, daily. */
export async function runDailyFloRetention(db: Firestore = getDb()): Promise<RetentionSweepResult> {
  return sweepFloRetention(db);
}

