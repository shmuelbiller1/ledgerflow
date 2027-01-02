import type { Response } from 'express';
import { ZodError } from 'zod';
import { errorMessage } from '../../../server/auth/requestUser';
import type { CommandExecutionOutcome, CommandPreviewOutcome } from '../../../server/commands/types';
import { responseRequestId } from '../../../server/http/serverKit';
import { QuotaPolicyUnavailable } from '../../../server/quotaMeter';

/** The response's request id on a JSON body that does not carry one yet (K3: one reader, serverKit's). */
export function withResponseRequestId<T>(res: Response, body: T): T {
  if (!isRecord(body) || typeof body.requestId === 'string') return body;
  const requestId = responseRequestId(res);
  return requestId ? ({ ...body, requestId } as T) : body;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function defaultResponse(outcome: CommandExecutionOutcome): { status: number; body: unknown } {
  if (outcome.ok) {
    return { status: outcome.status, body: { status: 'success', command: outcome.command, data: outcome.data, replayed: outcome.replayed } };
  }
  return {
    status: outcome.status,
    body: {
      status: 'error',
      command: outcome.command,
      message: outcome.message,
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.details !== undefined ? { details: outcome.details } : {}),
    },
  };
}

export function errorOutcome(error: unknown, command: string): CommandExecutionOutcome {
  // D5BW1: a metered save refused because its workspace policy could not be read keeps its own answer (503,
  // QUOTA_POLICY_UNAVAILABLE) instead of being reported as an unexplained internal failure.
  if (error instanceof QuotaPolicyUnavailable) {
    return { ok: false, status: error.status, command, message: error.message, code: error.code, error };
  }
  if (error instanceof ZodError) {
    return { ok: false, status: 400, command, message: 'Invalid command input', code: 'INVALID_INPUT', details: error.issues, error };
  }
  // AUP-25: a closed period reaches the runner as a plain "Period Locked" error (assertPostingOpen, the
  // transaction validator) from many services; it is a refusal the person can act on, never a 500
  const periodLocked = (error as { reason?: unknown } | null)?.reason === 'PERIOD_LOCKED' || /^Period Locked\b/i.test(errorMessage(error));
  const status = Number((error as { status?: unknown } | null)?.status) || (periodLocked ? 409 : 500);
  const body = (error as { body?: unknown } | null)?.body;
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? String((error as { code: string }).code)
    : periodLocked ? 'PERIOD_LOCKED' : status === 409 ? 'CONFLICT' : status === 403 ? 'FORBIDDEN' : (error as { reason?: unknown } | null)?.reason === 'INVALID_INPUT' ? 'INVALID_INPUT' : undefined;
  const message = status >= 500 ? 'An internal server error occurred.' : errorMessage(error);
  return {
    ok: false,
    status,
    command,
    message,
    ...(code ? { code } : {}),
    ...((error as { details?: unknown } | null)?.details !== undefined ? { details: (error as { details?: unknown }).details } : {}),
    ...(body !== undefined ? { details: body } : {}),
    error,
  };
}

export function previewErrorOutcome(error: unknown, command: string): Exclude<CommandPreviewOutcome, { ok: true }> {
  const outcome = errorOutcome(error, command);
  return outcome.ok
    ? { ok: false, status: 500, command, message: 'Command preview failed', code: 'PREVIEW_FAILED' }
    : outcome;
}
