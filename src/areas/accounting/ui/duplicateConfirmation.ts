/**
 * The screen side of the duplicate guard: when the server refuses a repeated bill or journal entry because it
 * matches an existing record, the person is asked once in plain words. Saying yes sends the same request with
 * `confirmDuplicate: true`, and the server records that confirmation in the audit trail.
 * A repeated invoice number never asks, because the server does not allow an override for it.
 */
export interface DuplicateConfirmation {
  message: string;
  duplicateKind?: string;
  duplicateOf?: string;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function duplicateDetails(error: unknown): Record<string, unknown> | undefined {
  const body = record((error as { body?: unknown } | null | undefined)?.body);
  if (!body) return undefined;
  const details = record(body.details);
  const nested = record(details?.details);
  return nested ?? details ?? body;
}

export function duplicateConfirmationFromError(error: unknown): DuplicateConfirmation | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const failure = current as { status?: unknown; message?: unknown; body?: unknown; cause?: unknown };
    if (Number(failure.status) === 409) {
      const details = duplicateDetails(current);
      if (details?.confirmDuplicate !== true) return null;
      const message = typeof failure.message === 'string' ? failure.message : '';
      return {
        message,
        ...(typeof details.duplicateKind === 'string' ? { duplicateKind: details.duplicateKind } : {}),
        ...(typeof details.duplicateOf === 'string' ? { duplicateOf: details.duplicateOf } : {}),
      };
    }
    current = failure.cause;
  }
  return null;
}

/** Ask the person once. True means send the same request again with `confirmDuplicate: true`. */
export function confirmDuplicateOverride(error: unknown): boolean {
  const duplicate = duplicateConfirmationFromError(error);
  if (!duplicate) return false;
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return false;
  return window.confirm(duplicate.message);
}
