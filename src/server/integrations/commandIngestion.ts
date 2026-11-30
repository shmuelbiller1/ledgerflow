import crypto from 'node:crypto';
import type { Request } from 'express';
import type { RequestUser } from '../auth/requestUser';
import type { CommandRegistry } from '../commands/registry';
import type { Firestore } from '../db/firestore';
import {
  runRegisteredCommand,
  type CommandRunnerDependencies,
} from '../utils/commandExecutor';

type CommandExecutionOutcome = Awaited<ReturnType<typeof runRegisteredCommand>>;
import type { IntegrationProvider } from './connectionVault';
import {
  claimExternalEntityLinkInTx,
  resolveInternalIdForExternalEntity,
  type ExternalEntityLinkRecord,
  type ExternalLinkEntityType,
} from './externalLinks';
import {
  listSyncExceptions,
  quarantineSyncException,
  resolveSyncException,
  type SyncExceptionReasonCode,
  type SyncExceptionRecord,
} from './syncQuarantine';

export interface IngestExternalRecordInput {
  db: Firestore;
  workspaceId: string;
  actorUser: RequestUser;
  connectionId: string;
  provider: IntegrationProvider;
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
  /** Registered LedgerFlow command name (e.g. `'customer.create'`, `'invoice.create'`, `'payment.receive'`). */
  commandName: string;
  /** Validated command input payload; if the external entity was previously linked, `resolveUpdateInput` can target the existing internalId. */
  input: Record<string, unknown>;
  /** Optional update command override when `externalEntityLinks` already maps this `externalId` to a canonical `internalId`. */
  onExistingLink?: (existingLink: ExternalEntityLinkRecord) => {
    commandName: string;
    input: Record<string, unknown>;
  };
  /** Raw diagnostic fields (automatically scrubbed before quarantine storage if validation refuses). */
  diagnosticPayload?: Record<string, unknown>;
  registry?: Pick<CommandRegistry, 'get'>;
  runnerDependencies?: Omit<CommandRunnerDependencies, 'getDb'>;
  now?: () => Date;
}

export type IngestExternalRecordOutcome =
  | {
      status: 'imported' | 'updated';
      internalId: string;
      link: ExternalEntityLinkRecord;
      data: unknown;
    }
  | {
      status: 'skipped_unchanged';
      internalId: string;
      link: ExternalEntityLinkRecord;
    }
  | {
      status: 'quarantined';
      exception: SyncExceptionRecord;
      refusal: Extract<CommandExecutionOutcome, { ok: false }>;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deterministicIngestionOperationId(input: {
  workspaceId: string;
  connectionId: string;
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
}): string {
  const tuple = [
    input.workspaceId.trim(),
    input.connectionId.trim(),
    input.entityType,
    input.externalId.trim(),
    input.externalVersion ?? '',
    input.contentHash ?? '',
  ].join('\u001f');
  const digest = crypto.createHash('sha256').update(tuple, 'utf8').digest('hex').slice(0, 40);
  return `intop_${digest}`;
}

export function classifyRefusalReasonCode(
  code: string | undefined,
  message: string,
): SyncExceptionReasonCode {
  const upperCode = (code ?? '').toUpperCase();
  const hay = `${upperCode} ${message}`;
  if (upperCode === 'PERIOD_LOCKED' || /closed period|period.*locked|closed month/i.test(hay)) {
    return 'PERIOD_LOCKED';
  }
  if (/unmapped.*account|account.*not found|unknown account|chartAccount/i.test(hay)) {
    return 'UNMAPPED_ACCOUNT';
  }
  if (/tax.*rate|tax.*code|unmapped.*tax/i.test(hay)) {
    return 'UNMAPPED_TAX_RATE';
  }
  if (/customer.*not found|vendor.*not found|counterparty|missing.*customer|missing.*vendor/i.test(hay)) {
    return 'MISSING_COUNTERPARTY';
  }
  if (/currency.*mismatch|different currency|home currency/i.test(hay)) {
    return 'CURRENCY_MISMATCH';
  }
  if (/unbalanced|out of balance|debits.*credits|double-entry/i.test(hay)) {
    return 'UNBALANCED_DOCUMENT';
  }
  return 'VALIDATION_REFUSED';
}

function extractCommittedInternalId(
  entityType: ExternalLinkEntityType,
  data: unknown,
  fallbackId?: string,
): string | null {
  if (!isPlainRecord(data)) return fallbackId ?? null;
  const directCandidates = [
    data.id,
    data.documentId,
    data.paymentId,
    data.transactionId,
    data.customerId,
    data.vendorId,
    data.invoiceId,
    data.billId,
    data.creditNoteId,
    data.vendorCreditId,
    data.accountId,
    data.itemId,
  ];
  for (const candidate of directCandidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  const nestedKeys = [entityType, 'customer', 'vendor', 'invoice', 'bill', 'payment', 'account', 'item', 'record', 'body'];
  for (const key of nestedKeys) {
    const nested = data[key];
    if (isPlainRecord(nested) && typeof nested.id === 'string' && nested.id.trim()) {
      return nested.id.trim();
    }
  }
  return fallbackId ?? null;
}

function buildSyntheticCommandRequest(actorUser: RequestUser, operationId: string, body: Record<string, unknown>): Request {
  const headers: Record<string, string> = {
    'idempotency-key': operationId,
    'x-operation-id': operationId,
  };
  return {
    method: 'POST',
    path: '/api/v1/commands/integration',
    headers,
    header(name: string) {
      return headers[name.toLowerCase()];
    },
    get(name: string) {
      return headers[name.toLowerCase()];
    },
    params: {},
    query: {},
    body,
    user: actorUser,
  } as unknown as Request;
}

/**
 * Single command-driven write boundary for external connector/webhook ingestion (#1073 §3 INT-1).
 *
 * External integrations NEVER write directly to `transactions`, `invoices`, `bills`, `payments`,
 * `customers`, or `vendors`. Instead every external record:
 *   1. Resolves its canonical 1-to-1 link in `externalEntityLinks` (skipping unchanged replays),
 *   2. Executes a registered LedgerFlow `CommandDefinition` through `runRegisteredCommand` so
 *      period locks, double-entry balance checks, audit hash chains, and `outboxEvents` all apply,
 *   3. Atomically records/updates `externalEntityLinks` on commit — or quarantines the scrubbed
 *      refusal in `syncExceptions` without failing sibling records in the sync batch.
 */
export async function ingestExternalRecordViaCommand(
  params: IngestExternalRecordInput,
): Promise<IngestExternalRecordOutcome> {
  if (params.db.sandboxId) {
    throw new Error('ingestExternalRecordViaCommand requires the live database');
  }
  const registry = params.registry ?? (await import('../commands/defaultRegistry')).commandRegistry;
  const nowFn = params.now ?? (() => new Date());

  const existingLink = await resolveInternalIdForExternalEntity(params.db, {
    workspaceId: params.workspaceId,
    provider: params.provider,
    connectionId: params.connectionId,
    entityType: params.entityType,
    externalId: params.externalId,
  });

  if (existingLink) {
    const sameVersion = params.externalVersion !== undefined
      && params.externalVersion !== null
      && existingLink.externalVersion === params.externalVersion;
    const sameHash = params.contentHash !== undefined
      && params.contentHash !== null
      && existingLink.contentHash === params.contentHash;
    if (sameVersion || sameHash || (!params.onExistingLink && params.externalVersion === existingLink.externalVersion)) {
      return {
        status: 'skipped_unchanged',
        internalId: existingLink.internalId,
        link: existingLink,
      };
    }
  }

  const target = existingLink && params.onExistingLink
    ? params.onExistingLink(existingLink)
    : { commandName: params.commandName, input: params.input };

  const command = registry.get(target.commandName);
  if (!command) {
    const refusal: Extract<CommandExecutionOutcome, { ok: false }> = {
      ok: false,
      status: 400,
      command: target.commandName,
      code: 'UNKNOWN_COMMAND',
      message: `Unknown target command: ${target.commandName}`,
    };
    const exception = await quarantineSyncException(params.db, {
      workspaceId: params.workspaceId,
      connectionId: params.connectionId,
      provider: params.provider,
      entityType: params.entityType,
      externalId: params.externalId,
      reasonCode: 'VALIDATION_REFUSED',
      message: refusal.message,
      payload: params.diagnosticPayload ?? { command: target.commandName, externalId: params.externalId },
      now: nowFn,
    });
    return { status: 'quarantined', exception, refusal };
  }

  const operationId = deterministicIngestionOperationId({
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    entityType: params.entityType,
    externalId: params.externalId,
    externalVersion: params.externalVersion,
    contentHash: params.contentHash,
  });

  const req = buildSyntheticCommandRequest(params.actorUser, operationId, target.input);
  const outcome = await runRegisteredCommand(
    req,
    { definition: command, workspaceId: params.workspaceId, input: target.input },
    { getDb: () => params.db, ...params.runnerDependencies },
  );

  if (!outcome.ok) {
    const reasonCode = classifyRefusalReasonCode(outcome.code, outcome.message);
    const exception = await quarantineSyncException(params.db, {
      workspaceId: params.workspaceId,
      connectionId: params.connectionId,
      provider: params.provider,
      entityType: params.entityType,
      externalId: params.externalId,
      reasonCode,
      message: outcome.message,
      payload: params.diagnosticPayload ?? {
        externalId: params.externalId,
        entityType: params.entityType,
        errorCode: outcome.code,
      },
      now: nowFn,
    });
    return { status: 'quarantined', exception, refusal: outcome };
  }

  const committedInternalId = extractCommittedInternalId(
    params.entityType,
    outcome.data,
    existingLink?.internalId,
  );
  if (!committedInternalId) {
    throw new Error(`Command ${target.commandName} committed without returning an identifiable record ID`);
  }

  const claimed = await params.db.runTransaction(async tx =>
    claimExternalEntityLinkInTx(params.db, tx, {
      workspaceId: params.workspaceId,
      provider: params.provider,
      connectionId: params.connectionId,
      entityType: params.entityType,
      externalId: params.externalId,
      proposedInternalId: committedInternalId,
      externalVersion: params.externalVersion ?? null,
      contentHash: params.contentHash ?? null,
      now: nowFn(),
    }),
  );

  // Auto-resolve any open quarantine rows for this exact external entity now that ingestion succeeded:
  const openForEntity = await listSyncExceptions(params.db, params.workspaceId, {
    status: 'open',
    connectionId: params.connectionId,
    limit: 50,
  });
  for (const exc of openForEntity) {
    if (exc.entityType === params.entityType && exc.externalId === params.externalId) {
      await resolveSyncException(params.db, {
        workspaceId: params.workspaceId,
        exceptionId: exc.id,
        actorUid: params.actorUser.uid,
        status: 'resolved',
        resolutionNote: `Ingested via ${target.commandName} (${claimed.link.internalId})`,
        now: nowFn,
      });
    }
  }

  return {
    status: claimed.status === 'claimed_new' ? 'imported' : 'updated',
    internalId: claimed.link.internalId,
    link: claimed.link,
    data: outcome.data,
  };
}
