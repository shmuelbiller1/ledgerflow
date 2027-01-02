/**
 * Phase 5 live-drift read-only job (system_job action platform.db_policy.compare).
 * Dumps pg_policies, table grants, RLS flags and SECURITY DEFINER function bodies, hashes each
 * section, compares with the snapshot the migrations produce in CI, records the check in the
 * report workspace audit trail and alerts that workspace's owners on a difference.
 *
 * The job never changes database policy. Its only writes are the audit row, in-app owner alerts
 * and email to those owners; every read and write is tethered to the workspace it reports to.
 */
import fs from 'node:fs';
import {
  buildDbPolicySnapshot, compareDbPolicySnapshots, isDbPolicySnapshot,
  type DbPolicyComparison, type DbPolicyDump, type DbPolicySnapshot,
} from '../../domain/admin/dbPolicySnapshot';
import type { Firestore } from '../../../../server/db/firestore';
import { decide } from '../authz/decide';
import { AuthzRefusal } from '../authz/errors';
import { writeServerAuditLog } from '../../../../server/services/auditLogService';
import { isMailConfigured, sendMail } from '../../../../server/services/mailer';
import { logger } from '../../../../server/utils/logger';
import { workspaceOwnerIds } from '../../domain/workspaceRoster';
import { createHash } from 'node:crypto';
import type { Principal } from '../../domain/authz/types';

export interface DbPolicyQueryable {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export const DB_POLICY_QUERIES = Object.freeze({
  policies: `select schemaname, tablename, policyname, permissive, roles::text[] as roles, cmd, qual, with_check
    from pg_policies
    where schemaname = 'public'
    order by tablename, policyname`,
  grants: `select table_schema, table_name, grantee, privilege_type, is_grantable
    from information_schema.table_privileges
    where table_schema = 'public'
      and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
    order by table_name, grantee, privilege_type`,
  rls: `select c.relname as table_name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
    order by c.relname`,
  securityDefiner: `select n.nspname as schema_name, p.proname as function_name,
      pg_get_function_identity_arguments(p.oid) as arguments,
      pg_get_functiondef(p.oid) as definition
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prosecdef and n.nspname in ('public', 'private')
    order by n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)`,
});

export async function dumpDbPolicy(queryable: DbPolicyQueryable): Promise<DbPolicyDump> {
  const [policies, grants, rls, securityDefiner] = await Promise.all([
    queryable.query(DB_POLICY_QUERIES.policies),
    queryable.query(DB_POLICY_QUERIES.grants),
    queryable.query(DB_POLICY_QUERIES.rls),
    queryable.query(DB_POLICY_QUERIES.securityDefiner),
  ]);
  return {
    policies: policies.rows,
    grants: grants.rows,
    rls: rls.rows,
    securityDefiner: securityDefiner.rows,
  };
}

export function readDbPolicySnapshot(file: string): DbPolicySnapshot | null {
  if (!fs.existsSync(file)) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!isDbPolicySnapshot(raw)) throw new Error(`Invalid database policy snapshot: ${file}`);
  return raw;
}

export interface DbPolicyReportInput {
  db: Firestore;
  queryable: DbPolicyQueryable;
  workspaceId: string;
  expected: DbPolicySnapshot | null;
  now: number;
  snapshotSource?: string;
}

export interface DbPolicyReportResult {
  equal: boolean;
  missingSnapshot: boolean;
  workspaceId: string;
  expectedHash: string | null;
  actualHash: string;
  differences: DbPolicyComparison['differences'];
  alertedOwners: string[];
}

function systemJobPrincipal(): Principal {
  return {
    kind: 'system_job',
    id: 'db-policy-compare',
    credentialId: 'system:db-policy-compare',
    credentialIssuedAt: 0,
    assurance: { aal: 'none' },
  };
}

function workspaceOwners(workspace: Record<string, unknown> | undefined): string[] {
  if (!workspace) return [];
  return workspaceOwnerIds(workspace as Parameters<typeof workspaceOwnerIds>[0]);
}

function alertId(workspaceId: string, eventKey: string, uid: string): string {
  return `n_${createHash('sha256').update(`${workspaceId}\u0000${eventKey}\u0000${uid}`).digest('hex').slice(0, 40)}`;
}

/**
 * Run the read-only policy comparison for one report workspace. A difference (or a missing
 * snapshot) opens an alert to the owners of that workspace only.
 */
export async function reportDbPolicyComparison(input: DbPolicyReportInput): Promise<DbPolicyReportResult> {
  const workspaceSnap = await input.db.collection('workspaces').doc(input.workspaceId).get();
  const workspace = workspaceSnap.exists ? workspaceSnap.data() : undefined;
  if (!workspace) {
    throw Object.assign(new Error('Workspace not found'), { status: 404, code: 'WORKSPACE_NOT_FOUND' });
  }

  const decision = await decide({
    action: 'platform.db_policy.compare',
    principal: systemJobPrincipal(),
    workspaceId: input.workspaceId,
  }, { db: input.db, now: input.now, record: false });
  if (!decision.allow) throw new AuthzRefusal(decision);

  const dump = await dumpDbPolicy(input.queryable);
  const actual = buildDbPolicySnapshot(dump, { generatedFrom: input.snapshotSource ?? 'live' });
  const comparison = compareDbPolicySnapshots(input.expected, actual);
  const equal = comparison.equal;
  const eventKey = `db-policy:${input.now}:${actual.hash}`;
  const title = equal
    ? 'Database policy check passed'
    : 'Database policy differs from the migration snapshot';
  const message = equal
    ? `The live database policy hash matches the migration snapshot (${actual.hash}).`
    : comparison.missingSnapshot
      ? 'No valid migration policy snapshot was available to compare with the live database.'
      : `The live database policy differs from the migration snapshot in: ${comparison.differences.map(diff => diff.section).join(', ')}.`;

  await writeServerAuditLog({
    workspaceId: input.workspaceId,
    uid: 'system',
    email: 'system@ledgerflow.invalid',
    action: 'DB_POLICY_COMPARED',
    entityType: 'dbPolicy',
    entityId: input.workspaceId,
    details: {
      description: message,
      equal,
      expectedHash: input.expected?.hash ?? null,
      actualHash: actual.hash,
      differences: comparison.differences,
    },
  }, { db: input.db });

  const alertedOwners: string[] = [];
  if (!equal) {
    for (const uid of workspaceOwners(workspace)) {
      await input.db.collection('notifications').doc(alertId(input.workspaceId, eventKey, uid)).set({
        workspaceId: input.workspaceId,
        uid,
        kind: 'security.db_policy_drift',
        title,
        message,
        tab: 'settings',
        linkTab: 'settings',
        eventKey,
        action: 'platform.db_policy.compare',
        read: false,
        createdAt: input.now,
      });
      alertedOwners.push(uid);
      const userSnap = await input.db.collection('users').doc(uid).get();
      const email = userSnap.exists && typeof userSnap.data()?.email === 'string' ? String(userSnap.data()?.email).trim() : '';
      if (email && isMailConfigured()) {
        try {
          await sendMail({
            to: email,
            subject: title,
            html: `<p>${message}</p>`,
            text: message,
            idempotencyKey: `db-policy-alert:${input.workspaceId}:${eventKey}:${uid}`,
          });
        } catch (error) {
          logger.warn('db policy alert email failed', {
            workspaceId: input.workspaceId, uid,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  return {
    equal,
    missingSnapshot: comparison.missingSnapshot,
    workspaceId: input.workspaceId,
    expectedHash: input.expected?.hash ?? null,
    actualHash: actual.hash,
    differences: comparison.differences,
    alertedOwners,
  };
}
