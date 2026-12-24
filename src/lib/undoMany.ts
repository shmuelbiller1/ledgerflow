import type { WhoRow } from './whoDidWhat';
import { ServerCommandError } from './runCommand';

/** The longest wait the server's "too many at once" is followed; longer than this and the person is told instead. */
const LONGEST_WAIT_SECONDS = 60;
const pause = (seconds: number) => new Promise<void>(resolve => { setTimeout(resolve, seconds * 1000); });

/** `reason`: why it ended early, else why the first record that stayed was refused. */
export interface UndoResult { done: number; stayed: number; reason?: unknown; stoppedEarly: boolean }

/** One undo for each record: a payment for a bank line is told on two rows of the history and voided once. */
export function undoableOnce(rows: readonly WhoRow[]): WhoRow[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (!row.undo) return false;
    const { id, paymentId } = row.undo.input;
    const target = `${row.undo.command}:${String(paymentId ?? id)}`;
    return !seen.has(target) && Boolean(seen.add(target));
  });
}

/**
 * Undoes the rows one after another in the order given. With `keepGoing`, what is refused stays and the next one is tried
 * (records of one day do not belong to each other); without it, the first refusal ends it (a draft's records do). Losing the
 * connection always ends it, and so does no answer in time: that record may be undone already. When the server asks to slow down it waits and tries the same one again.
 */
export async function undoMany(rows: readonly WhoRow[], undo: (row: WhoRow) => Promise<unknown>, options: { keepGoing: boolean; onDone?: (count: number) => void; wait?: (seconds: number) => Promise<void> }): Promise<UndoResult> {
  let done = 0; let stayed = 0; let firstReason: unknown;
  const attempt = async (row: WhoRow): Promise<unknown> => {
    for (;;) {
      try { await undo(row); return undefined; } catch (err) {
        const seconds = err instanceof ServerCommandError && err.status === 429 ? Number(err.retryAfter) : Number.NaN;
        if (!(seconds > 0 && seconds <= LONGEST_WAIT_SECONDS)) return err ?? new Error('refused');
        await (options.wait ?? pause)(seconds);
      }
    }
  };
  for (const row of rows) {
    const reason = await attempt(row);
    if (reason === undefined) { done++; options.onDone?.(done + stayed); continue; }
    stayed++; firstReason ??= reason;
    const refused = reason instanceof ServerCommandError && reason.status >= 400 && reason.status < 500 && ![401, 408, 429].includes(reason.status);
    if (!options.keepGoing || !refused) return { done, stayed: rows.length - done, reason, stoppedEarly: true };
    options.onDone?.(done + stayed);
  }
  return { done, stayed, reason: firstReason, stoppedEarly: false };
}
