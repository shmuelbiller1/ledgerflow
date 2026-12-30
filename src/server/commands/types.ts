import type { RequestUser } from '../auth/requestUser';
import type { Transaction } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import type { MeteredResource } from '../middleware/planCapacity';
import type { z } from 'zod';

export const COMMAND_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;
// Frozen role sets prevent one definition from mutating another's shared authorization policy.
export const WRITERS = Object.freeze(['owner', 'accountant', 'bookkeeper'] as const);
export const ACCOUNTANTS = Object.freeze(['owner', 'accountant'] as const);
export const OWNERS = Object.freeze(['owner'] as const);
export type CommandRole = typeof COMMAND_ROLES[number];
export type CommandRisk = 'normal' | 'high';
export type ApiKeyCommandScope =
  | 'write:transactions'
  | 'write:ledger'
  | 'write:customers'
  | 'write:vendors'
  | 'write:rules'
  | 'write:projects'
  | 'write:workspaces'
  | 'read:transactions'
  | 'brain:analyze';

export interface CommandPreview {
  title: string;
  lines: string[];
  /** Populated for commands that affect the ledger; amounts are whole cents. */
  accounts?: Array<{ accountId: string; accountName?: string; accountCode?: string; amountCents: number; debitCents?: number; creditCents?: number; currency?: string; date?: string; company?: string; labels?: Record<string, string>; party?: { id?: string; name?: string; type?: string }; description?: string }>;
  /** The numbers in `lines`, for a screen that says them in the person's own language. */
  counts?: Record<string, number>;
  /** F-15: the exact posting lines a save would make, built by the save path's own prepare step. */
  posting?: import('../../areas/accounting/domain/postingPreview').PreviewPosting;
  /** F-15: what else a save would change (held/draft state, approval, number, health warning). */
  outcomes?: import('../../areas/accounting/domain/postingPreview').PreviewOutcome[];
  /** F-15: drafts waiting for review stay waiting and never move a balance in this preview. */
  waiting?: { drafts: number };
}

export interface CommandAuditSummary {
  action: string;
  entityType: string;
  entityId: string;
  description: string;
  details?: Record<string, unknown>;
}

/** Optional explicit domain event emitted by a command into the transactional outbox (#1073 EVT-1). */
export interface CommandEmittedEvent {
  type: string;
  entityType: string;
  entityId: string;
  payload?: Record<string, unknown>;
}

export type CommandAuditResult = CommandAuditSummary | CommandAuditSummary[] | null;

export interface CommandDescription {
  /** One sentence: purpose, appropriate use, and a case where it should not be used. */
  sentence: string;
  example: unknown;
  refusals: Array<{ code: string; when: string; next: string }>;
  /**
   * What a person usually does next, named as commands rather than as buttons.
   *
   * This is the half of "one way to act" a refusal cannot carry: after an invoice is saved, the next
   * thing anyone does is send it or record a payment. The client looks each name up in this same
   * manifest, so an offered step is always a command that exists and that the person's role may run —
   * a screen cannot invent one, and a renamed command cannot leave a dead link behind.
   */
  next?: Array<{ command: string; label: string }>;
}

export interface CommandContext {
  actor: string;
  email?: string;
  workspaceId: string;
  role: CommandRole;
  operationId?: string;
  /** The effective civil date used by the runner for period-lock checks, including command defaults. */
  effectiveDate?: string;
  user: RequestUser;
  db: Firestore;
  workspace: Record<string, unknown>;
  /** Returned by the command's read-only prepare hook before the transaction opens. */
  prepared?: unknown;
  /** Schedule an external side effect after the transaction commits, never inside a retryable callback. Returned fields are added to this response only. */
  afterCommit(callback: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void): void;
}

export interface CommandDefinition<Schema extends z.ZodType = z.ZodType, Result = unknown, Prepared = unknown,
  Audit extends CommandAuditResult = CommandAuditSummary | null> {
  name: `${string}.${string}`;
  input: Schema;
  roles: readonly CommandRole[];
  /**
   * `person` commands act on the caller's own account (two-step recovery codes, notice emails,
   * groups of books): the runner asks only for a signed-in person, not for a workspace and one of
   * its roles, and none is granted one — `ctx.role` is 'owner' and `ctx.workspace` is empty. The
   * idempotency and audit scope becomes `person:<uid>`. A person command cannot declare `dated` or
   * `capacity` (both read workspace state), and its `roles` list is informational: every signed-in
   * person may run it on their own account. Defaults to `workspace`.
   */
  scope?: 'workspace' | 'person';
  /** Permit platform admins outside the workspace roles list; never grants this override to API keys. */
  allowPlatformAdmin?: boolean;
  /**
   * Refuse a request that arrived on an API key (`lf_...`), so only a signed-in person runs it. The
   * addresses these commands replaced were person-only (minting or revoking a key, saving an AI
   * provider key), and an API key that could mint keys would grant itself more than it was given.
   */
  peopleOnly?: boolean;
  /** #941: refuse unless the person signed in (not just refreshed a token) within this many seconds. */
  recentSignInSec?: number;
  /** Person-scoped workspace creation must not be performed (or replayed) by a workspace-scoped key. */
  denyWorkspaceApiKey?: boolean;
  /**
   * #821: a `person` command acts on the caller's whole account (two-step login, notice emails, groups of
   * books), so an API key — issued for one workspace's integration — may not run it unless the command says
   * it was built for keys (creating a workspace through the API).
   */
  apiKeyAllowed?: boolean;
  /**
   * Explicit API-key scope required to invoke or preview this command (#1073 §1C). Every registered command
   * declares its policy (`extensibility-guardrails.test.ts`); unknown commands fail closed to `'write:workspaces'`.
   */
  apiKeyScope?: ApiKeyCommandScope;
  /** Dot path into the validated input; the runner checks this date against the workspace period lock. */
  dated?: string;
  /**
   * The command's service checks the entry it makes against the closed months of single companies (`postingLock` with the
   * entry's own labels). The request itself need not say the company then: a payment cannot, the invoices it pays do.
   */
  checksOwnWorlds?: true;
  /** Resolve an effective date when the command's input omits one (for example, today's workspace-local date). */
  resolveDate?(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<Schema>): string | undefined;
  capacity?: MeteredResource;
  /** Tries after a clash with another write. Only for a command that rewrites whole tables and so clashes far more often. */
  maxAttempts?: number;
  /** Extra read-only input-dependent authorization, including before idempotent replay. Commit must recheck. */
  authorizeInput?(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<Schema>): Promise<void>;
  /** Read-only work needed to prepare the transaction (for example a ledger preview/build). */
  prepare?(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<Schema>): Promise<Prepared>;
  handler(ctx: CommandContext, tx: Transaction, input: z.output<Schema>): Promise<Result>;
  preview(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<Schema>): Promise<CommandPreview>;
  /** A batch can keep one audit entry per record. Return null for an idempotent no-op that made no change. */
  audit(input: z.output<Schema>, result: Result): Audit;
  /**
   * Optional explicit domain event(s) staged into `outboxEvents` in the same DB transaction (#1073 EVT-1).
   * When omitted, the command runner derives typed domain events deterministically from `name` + `audit()`.
   */
  emits?(input: z.output<Schema>, result: Result): CommandEmittedEvent | CommandEmittedEvent[] | null;
  inverse?(input: z.output<Schema>, result: Result): { command: string; input: unknown } | null;
  risk: CommandRisk;
  describe: CommandDescription;
  /** A temporary compatibility operation type used by an old route while its UI/API is switched over. */
  operationType?: string;
  /**
   * The idempotency id to use when the caller sends no `Idempotency-Key` (#824): a command whose input names
   * the thing it posts once (a contract and period, a lease) derives the same id the old route did, so a
   * repeated call replays instead of posting a second entry. Undefined: no key, as before.
   */
  defaultOperationId?(input: z.output<Schema>): string | undefined;
  /** The old idempotency record key, if this command adopts a pre-command operation. */
  legacyKey?(workspaceId: string, operationId: string): string;
  /** Preserve the old request fingerprint when a route is adopted; defaults to requestPayloadHash(req.body). */
  idempotencyHash?(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<Schema>, prepared: Prepared | undefined, req: import('express').Request): string | undefined;
  /** A stored success may replay only while its durable effect still exists (for example, a part invoice was not voided or deleted). */
  idempotencyReplay?(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, tx: Transaction, input: z.output<Schema>, result: Result): boolean | Promise<boolean>;
  /** A durable effect that has ended may be retried under a distinct operation key, leaving the old identity intact. */
  idempotencyReplacementKey?(scopedKey: string, input: z.output<Schema>, result: Result): string;
  /**
   * ID-01 (audit PR #1002): when the caller sends no `Idempotency-Key`, derive an implicit
   * content-scoped operation id from the request fingerprint, so a headerless retry of the same
   * content replays the stored result instead of posting the money a second time. Opt-in: only
   * money-creating commands (which post new ledger rows) opt in, because for update-style
   * commands an identical payload can be a fresh intention against changed state, and replaying
   * an old success would mask the guards that decide on the current state.
   */
  implicitIdempotency?: boolean;
  /** Decides `implicitIdempotency` per request instead (#1123: journal.bulk opts in only when it posts entries and changes no other record). */
  implicitIdempotencyFor?(input: z.output<Schema>): boolean;
}

export type AnyCommandDefinition = CommandDefinition<z.ZodType, unknown, unknown, CommandAuditResult>;

export interface CommandInvocation {
  definition: AnyCommandDefinition;
  workspaceId: string;
  input: unknown;
  /** Existing routes can preserve their established wire response while calling the same runner. */
  formatResponse?(outcome: CommandExecutionOutcome): { status: number; body: unknown };
  /**
   * The address had no two-step gate of its own before it called this command, so a command marked
   * high-risk for the command router keeps its established answer here. Only the legacy wrappers set
   * this, and only where the route's own role check was the whole gate (the security settings, the
   * account merge); the command router still requires a code-confirmed session.
   */
  legacyRoute?: boolean;
  /** Only for a legacy address that never read operation IDs and already deduplicates by its posting keys. */
  legacyOperationId?: 'ignore';
}

export type CommandExecutionOutcome =
  | { ok: true; status: 200; command: string; data: unknown; replayed: boolean }
  | { ok: false; status: number; command: string; message: string; code?: string; details?: unknown; error?: unknown };

export type CommandPreviewOutcome =
  | { ok: true; status: 200; command: string; preview: CommandPreview }
  | { ok: false; status: number; command: string; message: string; code?: string; details?: unknown; error?: unknown };
