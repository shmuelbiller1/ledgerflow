/**
 * UI-3 (Issue #1073 §6): Unified `CommandTransport` seam (Server vs Guest/Sample).
 *
 * `ServerCommandTransport` delegates HTTP execution to `runCommand` (`src/lib/runCommand.ts`)
 * with stable idempotency keys, bounded 429/network retries, and stale-workspace protection,
 * while `GuestCommandTransport` isolates IndexedDB sample-company handlers.
 */
import { getIdToken } from '../firebase';
import { runCommand, ServerCommandError, writeWasAccepted } from './runCommand';
import { shellWords } from '../locales/areas/shell-words';
import { serverAnswer } from '../locales/serverAnswer';

export class StaleDocumentCommandContextError extends Error {
  constructor(options?: ErrorOptions) {
    super(shellWords.t('commandTransport.signedUserWorkspaceChangedBefore'), options);
    this.name = 'StaleDocumentCommandContextError';
  }
}

export function isStaleDocumentCommandContext(error: unknown): boolean {
  return error instanceof StaleDocumentCommandContextError;
}

/** A structured 4xx refusal cannot have committed; 408 is excluded because its outcome is uncertain. */
export function isDefinitiveCommandRefusal(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    if (current instanceof ServerCommandError) return current.status >= 400 && current.status < 500 && current.status !== 408;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export interface CommandTransportContext {
  workspaceId: string;
  actorUid: string;
  homeCurrency?: string;
  sampleSession?: object | null;
  patternCount?: number;
  localRecord?: Record<string, unknown>;
  /**
   * F-8: the idempotency key of this request. When the caller owns it (a save that failed on the
   * way out and offers Retry), the retry reuses the same key so the server deduplicates it against
   * the original attempt instead of treating the retry as a new request.
   */
  operationId?: string;
}

export interface CommandTransport {
  readonly kind: 'server' | 'guest';
  execute(
    name: string,
    input: Record<string, unknown>,
    ctx: CommandTransportContext,
  ): Promise<Record<string, unknown>>;
}

export interface ServerCommandTransportHooks {
  isActiveContext?(actorUid: string, workspaceId: string): boolean;
  getToken?(): Promise<string | null>;
  sleep?(ms: number): Promise<void>;
  onCreditLimitRefusal?(info: { docId: string; message: string; canOverride: boolean }): void;
  onAcceptedResult?(
    actorUid: string,
    workspaceId: string,
    result: Record<string, unknown>,
  ): void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Executes registered commands over `POST /api/v1/commands/:name` with stable idempotency keys,
 * bounded 429/network retries, and stale-workspace protection.
 */
export class ServerCommandTransport implements CommandTransport {
  readonly kind = 'server' as const;

  constructor(private readonly hooks: ServerCommandTransportHooks = {}) {}

  private isContextCurrent(actorUid: string, workspaceId: string): boolean {
    return this.hooks.isActiveContext ? this.hooks.isActiveContext(actorUid, workspaceId) : true;
  }

  async execute(
    name: string,
    input: Record<string, unknown>,
    ctx: CommandTransportContext,
  ): Promise<Record<string, unknown>> {
    const { workspaceId, actorUid } = ctx;
    if (!this.isContextCurrent(actorUid, workspaceId)) {
      throw new StaleDocumentCommandContextError();
    }
    const operationId = ctx.operationId ?? crypto.randomUUID().replaceAll('-', '');
    let payload: unknown;
    for (let attempt = 0; ; attempt++) {
      if (!this.isContextCurrent(actorUid, workspaceId)) {
        throw new StaleDocumentCommandContextError();
      }
      const token = await (this.hooks.getToken ? this.hooks.getToken() : getIdToken()).catch(() => null);
      if (!this.isContextCurrent(actorUid, workspaceId)) {
        throw new StaleDocumentCommandContextError();
      }
      try {
        payload = await runCommand({
          path: `/api/v1/commands/${encodeURIComponent(name)}`,
          method: 'POST',
          token,
          headers: { 'Idempotency-Key': operationId },
          body: { workspaceId, input },
        });
        break;
      } catch (error) {
        if (!this.isContextCurrent(actorUid, workspaceId)) {
          throw new StaleDocumentCommandContextError({ cause: error });
        }
        if (error instanceof ServerCommandError) {
          const pause = (ms: number) => (this.hooks.sleep
            ? this.hooks.sleep(ms)
            : new Promise<void>(resolve => setTimeout(resolve, ms)));
          if (writeWasAccepted(error)) {
            if (attempt < 1) {
              await pause(250);
              continue;
            }
            payload = {};
            break;
          }
          if (error.status === 429 && attempt < 2) {
            const retryAfter = Number(error.retryAfter || 1);
            const delayMs = Math.min(5, Math.max(1, Number.isFinite(retryAfter) ? retryAfter : 1)) * 1000;
            await pause(delayMs);
            continue;
          }
          const answer = isPlainRecord(error.body) ? error.body : {};
          const details = isPlainRecord(answer.details) ? answer.details : {};
          if (
            details.code === 'CREDIT_LIMIT'
            && this.isContextCurrent(actorUid, workspaceId)
            && (name === 'invoice.create' || name === 'invoice.update')
          ) {
            this.hooks.onCreditLimitRefusal?.({
              docId: String(input.id || (isPlainRecord(input.invoice) ? input.invoice.id : '')),
              message: String(serverAnswer(details.error) || serverAnswer(answer.message) || error.message || shellWords.t('commandTransport.customerCreditLimitWasExceeded')),
              canOverride: details.canOverride === true,
            });
          }
          throw new Error(
            String(serverAnswer(answer.message) || serverAnswer(answer.error) || error.message || shellWords.t('commandTransport.serverRejectedDocumentCommand')),
            { cause: error },
          );
        }
        if (attempt >= 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }

    const answer = isPlainRecord(payload) ? payload : {};
    const result = isPlainRecord(answer.data) ? answer.data : {};
    if (this.isContextCurrent(actorUid, workspaceId)) {
      this.hooks.onAcceptedResult?.(actorUid, workspaceId, result);
    }
    return result;
  }
}

export type GuestCommandHandler = (
  input: Record<string, unknown>,
  ctx: CommandTransportContext,
) => Promise<Record<string, unknown>>;

/**
 * Isolated browser-local command transport for the guest/sample company (`SAMPLE_WORKSPACE_ID`).
 * Commands without an explicit guest handler refuse cleanly rather than hitting live server APIs.
 */
export class GuestCommandTransport implements CommandTransport {
  readonly kind = 'guest' as const;

  constructor(private readonly handlers: Readonly<Record<string, GuestCommandHandler>>) {}

  async execute(
    name: string,
    input: Record<string, unknown>,
    ctx: CommandTransportContext,
  ): Promise<Record<string, unknown>> {
    const handler = this.handlers[name];
    if (!handler) {
      throw new Error(shellWords.t('commandTransport.commandAvailableOnlyLiveWorkspace'));
    }
    return handler(input, ctx);
  }
}

export function resolveCommandTransport(
  isGuestOrSample: boolean,
  serverTransport: CommandTransport,
  guestTransport: CommandTransport,
): CommandTransport {
  return isGuestOrSample ? guestTransport : serverTransport;
}
