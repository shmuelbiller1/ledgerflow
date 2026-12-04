import { isStaleDocumentCommandContext } from './commandTransport';
import { ServerCommandError } from './runCommand';

export type SaveOperation = 'create' | 'update' | 'delete' | 'command';

/** One failed save, as the form needs to see it (F-8). */
export interface SaveFailure {
  operation: SaveOperation;
  path?: string;
  id?: string;
  message: string;
  /**
   * True when sending the same save again is safe and useful: the write never reached the
   * server (a stalled connection, a 5xx, a cut answer). False when the server refused the
   * content (4xx), already took the write (a cut-off answer), or the context went stale —
   * retrying those would repeat a refusal or duplicate a record.
   */
  retryable: boolean;
  at: string;
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The server's command error, even when the transport wrapped it in a plain Error (it stores the
 * ServerCommandError as the wrapper's `cause`). Unwraps one level of wrapping, which is what
 * ServerCommandTransport.execute produces at the document-save boundary.
 */
function unwrapServerCommandError(error: unknown): ServerCommandError | null {
  if (error instanceof ServerCommandError) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof ServerCommandError ? cause : null;
}

/**
 * F-8: classify a failed save. Returns the failure to show (with its retryability) or null
 * when the failure must not be retried and needs no retry affordance.
 */
export function classifySaveFailure(
  error: unknown,
  operation: SaveOperation,
  path?: string,
  id?: string,
): SaveFailure | null {
  const message = failureMessage(error);

  // A stale command context: the books changed under this form. Retrying would post onto
  // someone else's state; the form must refresh instead.
  if (isStaleDocumentCommandContext(error)) return null;

  const commandError = unwrapServerCommandError(error);
  if (commandError) {
    // The server took the write but the answer was cut off: retrying would record it twice.
    if (commandError.accepted) return null;
    // 4xx: the server refused this exact content; the same input will be refused again.
    if (commandError.status >= 400 && commandError.status < 500) return null;
    return { operation, path, id, message, retryable: true, at: new Date().toISOString() };
  }

  // Transport-level failures (a stalled or dropped connection, offline, a timed-out fetch)
  // never reached the server: the same save can be sent again.
  if (error instanceof TypeError || /network|offline|failed to fetch|timed? ?out/i.test(message)) {
    return { operation, path, id, message, retryable: true, at: new Date().toISOString() };
  }

  return null;
}
