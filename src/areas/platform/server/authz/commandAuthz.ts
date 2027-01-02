import type { Firestore, Transaction } from '../../../../server/db/firestore';
import type { AuthzRequest, Decision, Principal, Role } from '../../domain/authz/types';
import { isApiKeyIdentity } from '../platformAdminDirectory';
import { decide } from './decide';
import { getDeclaredAction } from './declarations';
import { authzMode } from './modes';

/** Structural view of the authenticated command caller; avoids a cycle with server commands. */
export interface CommandAuthzUser {
  uid: string;
  aal?: string;
  auth_time?: number;
  developerWorkspaceId?: string;
  usedApiKeyId?: string;
  platformAdminOverrideChecked?: boolean;
  adminStepUpAt?: number;
  [key: string]: unknown;
}

export interface CommandAuthzOptions {
  db: Firestore;
  tx?: Transaction;
  workspaceId: string | null;
  role: Role;
  input?: unknown;
  now: number;
  /** Test seam: replace decide() to prove shadow catches an unexpected throw. */
  decideFn?: typeof decide;
  /** The old guard answer when it refused before the new decision ran. */
  oldRefusal?: { allowed: false; code: string };
}

export interface CommandShadowDisagreement {
  command: string;
  action: string;
  code: string;
  at: number;
}

/** One shadow row, staged inside the command transaction when the command commits. */
export interface ShadowDecisionRow {
  action: string;
  principalKind: string;
  principalId: string;
  workspaceId: string | null;
  allowed: boolean;
  code?: string;
  door: string;
  at: number;
  expiresAt: number;
  shadow: true;
  oldAnswer: 'allow' | 'refuse';
  oldCode?: string;
  newAnswer: 'allow' | 'refuse';
}

/** Process-local list of shadow disagreements; phase 1 never lets shadow refuse a command. */
export const authzCommandShadowDisagreements: CommandShadowDisagreement[] = [];

/**
 * Stage shadow rows in the command's existing transaction. A refused call never reaches this path,
 * and a rolled-back command drops these rows with its other writes. No extra transaction or direct
 * write is opened here.
 */
export function stageShadowDecisionRows(tx: Transaction, db: Firestore, rows: readonly ShadowDecisionRow[]): void {
  if (rows.length === 0) return;
  const seen = new Set<string>();
  try {
    for (const row of rows) {
      const key = [row.action, row.oldAnswer, row.oldCode ?? '', row.newAnswer, row.code ?? ''].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      const ref = db.collection('authzDecisions').doc();
      if (typeof (ref as { path?: unknown }).path !== 'string') continue;
      tx.set(ref, { ...row });
    }
  } catch (error) {
    // Intentional best-effort shadow logging: ignore a write failure so it never changes the command outcome.
    console.error('[CommandAuthz] Shadow decision write failed:', error instanceof Error ? error.message : String(error));
  }
}

const SHADOW_DECISION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** Build one shadow disagreement row with both the old guard answer and the new decision answer. */
function shadowDecisionRow(row: {
  action: string; command: string; principalKind: string; principalId: string; workspaceId: string | null;
  newAllowed: boolean; newCode?: string; oldAllowed: boolean; oldCode?: string; at: number;
}): ShadowDecisionRow {
  return {
    action: row.action,
    principalKind: row.principalKind,
    principalId: row.principalId,
    workspaceId: row.workspaceId,
    allowed: row.newAllowed,
    ...(row.newCode ? { code: row.newCode } : {}),
    door: `command:${row.command}`,
    at: row.at,
    expiresAt: row.at + SHADOW_DECISION_RETENTION_MS,
    shadow: true,
    oldAnswer: row.oldAllowed ? 'allow' : 'refuse',
    ...(row.oldCode ? { oldCode: row.oldCode } : {}),
    newAnswer: row.newAllowed ? 'allow' : 'refuse',
  };
}

const ALL_REGISTRY_PATHS = [
  'vendors.bankDetails.accountNumber', 'employees.bankAccount', 'employees.bankRouting', 'employees.bankAccountType',
  'employees.salaryCents', 'employees.hourlyRateCents', 'employees.timeRates.*',
  'workspaces.branding.howToPay', 'workspaces.brandingProfiles.howToPay',
  'workspaces.branding.paymentQr', 'workspaces.brandingProfiles.paymentQr',
  'workspaces.stripeConnectAccountId', 'workspaces.payoutAccount',
  'webhookSubscriptions.url', 'webhookSubscriptions.secret',
  'workspaces.roles.member', 'workspaces.members', 'workspaces.admins',
  'apiKeys.scopes', 'agentGrants.operations',
];

function commandActions(command: { name: string; actions?: string[] }): string[] {
  return command.actions && command.actions.length > 0 ? command.actions : [command.name];
}

/** Sensitive field paths present in a command's input, expressed in registry terms. */
export function commandSensitiveFields(commandName: string, input: unknown): string[] {
  if (/^(workspace\.restorebackup|workspace\.importrecords|account\.importarchive|workspace\.undoimport)$/.test(commandName)) {
    return ALL_REGISTRY_PATHS;
  }
  const found = new Set<string>();
  const walk = (value: unknown, keys: string[]): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, keys);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const path = [...keys, key];
      if (key === 'bankDetails' || path.includes('bankDetails')) {
        found.add('vendors.bankDetails.accountNumber');
        found.add('vendors.bankDetails.routingNumber');
      }
      if (/^(bankRouting|bankAccount|bankAccountType)$/.test(key)) {
        found.add(`employees.${key}`);
      }
      if (key === 'salaryCents') found.add('employees.salaryCents');
      if (/^(hourlyRateCents|hourlyRate)$/.test(key)) found.add('employees.hourlyRateCents');
      if (key === 'timeRates') found.add('employees.timeRates.*');
      if (/^(howToPay|paymentQr)$/.test(key)) {
        found.add(`workspaces.branding.${key}`);
        found.add(`workspaces.brandingProfiles.${key}`);
      }
      if (/^(stripeConnectAccountId|payoutAccount)$/.test(key)) found.add(`workspaces.${key}`);
      if (/^(url|secret)$/.test(key) && commandName.startsWith('webhook.')) found.add(`webhookSubscriptions.${key}`);
      if (key === 'scopes') found.add('apiKeys.scopes');
      if (/^(role|roles|memberUid|members|admins|uid)$/.test(key) && commandName.startsWith('workspace.')) {
        found.add('workspaces.members');
        found.add('workspaces.roles.member');
      }
      walk(entry, path);
    }
  };
  walk(input, []);
  return [...found];
}

async function keyScopes(db: Firestore, keyId: string, tx?: Transaction): Promise<string[]> {
  try {
    const ref = db.collection('apiKeys').doc(keyId);
    const snap = tx ? await tx.get(ref) : await ref.get();
    const data = snap.exists ? (snap.data() as Record<string, unknown> | undefined) : undefined;
    return Array.isArray(data?.scopes) ? data.scopes.filter((scope): scope is string => typeof scope === 'string') : [];
  } catch {
    return [];
  }
}

async function principalFor(
  user: CommandAuthzUser,
  opts: CommandAuthzOptions,
  allowPlatformAdmin: boolean,
): Promise<Principal> {
  const assurance = {
    aal: user.aal === 'aal2' ? 'aal2' as const : user.aal === 'aal1' ? 'aal1' as const : 'none' as const,
    ...(typeof user.auth_time === 'number' && user.auth_time > 0 ? { authTime: user.auth_time * 1000 } : {}),
    ...(typeof user.adminStepUpAt === 'number' ? { stepUpAt: user.adminStepUpAt } : {}),
  };
  if (isApiKeyIdentity(user as never)) {
    const keyId = typeof user.usedApiKeyId === 'string' && user.usedApiKeyId ? user.usedApiKeyId : user.uid;
    return {
      kind: 'api_key', id: keyId, actingFor: user.uid,
      ...(user.developerWorkspaceId || opts.workspaceId ? { boundWorkspaceId: user.developerWorkspaceId || opts.workspaceId || undefined } : {}),
      credentialId: keyId, credentialIssuedAt: 0,
      ceiling: { role: opts.role, scopes: await keyScopes(opts.db, keyId, opts.tx) },
      assurance: { aal: 'none' },
    };
  }
  if (allowPlatformAdmin && user.platformAdminOverrideChecked === true && !user.developerWorkspaceId) {
    return {
      kind: 'platform_admin', id: user.uid, credentialId: `admin:${user.uid}`, credentialIssuedAt: 0, assurance,
    };
  }
  return {
    kind: 'person', id: user.uid, credentialId: `session:${user.uid}`, credentialIssuedAt: 0, assurance,
  };
}

async function requestFor(
  command: { name: string; scope?: string; allowPlatformAdmin?: boolean; actions?: string[] },
  user: CommandAuthzUser,
  opts: CommandAuthzOptions,
  action: string,
): Promise<AuthzRequest> {
  const principal = await principalFor(user, opts, command.allowPlatformAdmin === true);
  const tenantWorkspace = command.scope === 'person' ? null : opts.workspaceId;
  const fields = commandSensitiveFields(command.name, opts.input);
  const declaration = getDeclaredAction(action);
  const inputRecord = opts.input && typeof opts.input === 'object' ? opts.input as Record<string, unknown> : undefined;
  const targetId = typeof inputRecord?.id === 'string' ? inputRecord.id : undefined;
  return {
    action,
    principal,
    workspaceId: tenantWorkspace,
    ...(declaration?.target && targetId && tenantWorkspace
      ? { target: { table: declaration.target.table, id: targetId, workspaceId: tenantWorkspace } }
      : {}),
    ...(fields.length > 0 ? { fields } : {}),
  };
}

/** Evaluate every declared action of a command. Shadow records disagreements; enforce throws refusal data. */
export async function checkCommandAuthz(
  command: { name: string; scope?: string; allowPlatformAdmin?: boolean; actions?: string[] },
  user: CommandAuthzUser,
  opts: CommandAuthzOptions,
): Promise<{ mode: 'shadow' | 'enforce'; decisions: Decision[]; shadowRows: ShadowDecisionRow[] }> {
  const mode: 'shadow' | 'enforce' = authzMode('commands') === 'enforce' ? 'enforce' : 'shadow';
  const decisions: Decision[] = [];
  const shadowRows: ShadowDecisionRow[] = [];
  const decideFn = opts.decideFn ?? decide;
  for (const action of commandActions(command)) {
    try {
      const request = await requestFor(command, user, opts, action);
      // Shadow mode reads outside the write transaction: a failed read must not abort Postgres.
      const decision = await decideFn(request, {
        db: opts.db,
        ...(mode === 'enforce' && opts.tx ? { tx: opts.tx } : {}),
        now: opts.now,
        door: `command:${command.name}`,
        record: false,
      });
      decisions.push(decision);
      if (opts.oldRefusal) {
        if (decision.allow && mode !== 'enforce') {
          // Old guard refused and the new decision allows: a real disagreement worth recording.
          shadowRows.push(shadowDecisionRow({
            action, command: command.name,
            principalKind: request.principal.kind, principalId: request.principal.id,
            workspaceId: request.workspaceId, newAllowed: true,
            oldAllowed: false, oldCode: opts.oldRefusal.code, at: opts.now,
          }));
        } else if (!decision.allow) {
          authzCommandShadowDisagreements.push({ command: command.name, action, code: decision.code, at: opts.now });
        }
      } else if (!decision.allow) {
        if (mode === 'enforce') {
          throw Object.assign(new Error(decision.reason), {
            status: decision.status,
            code: decision.code,
            details: { action: decision.action, refusal: decision.code },
          });
        }
        authzCommandShadowDisagreements.push({ command: command.name, action, code: decision.code, at: opts.now });
        shadowRows.push(shadowDecisionRow({
          action, command: command.name,
          principalKind: request.principal.kind, principalId: request.principal.id,
          workspaceId: request.workspaceId, newAllowed: false, newCode: decision.code,
          oldAllowed: true, at: opts.now,
        }));
      }
    } catch (error) {
      if (mode === 'enforce') throw error;
      // Shadow never changes an outcome: an unexpected throw from the decision is recorded only.
      const code = 'AUTHZ_UNAVAILABLE';
      authzCommandShadowDisagreements.push({ command: command.name, action, code, at: opts.now });
      shadowRows.push(shadowDecisionRow({
        action, command: command.name, principalKind: user.uid, principalId: user.uid,
        workspaceId: opts.workspaceId, newAllowed: false, newCode: code,
        oldAllowed: true, at: opts.now,
      }));
    }
  }
  return { mode, decisions, shadowRows };
}

