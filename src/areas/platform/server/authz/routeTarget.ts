/**
 * Route target loaders (phase 2): a route never passes a raw id string as its target. The loader
 * reads the stored record, proves it belongs to the decided workspace, and returns a RecordId tied
 * to that workspace and table. A missing record and another workspace's record refuse alike with
 * TARGET_NOT_FOUND (404).
 */
import type express from 'express';
import type { Firestore } from '../../../../server/db/firestore';
import { parseIdIn, workspaceIdOf, type RecordId } from '../../../../kernel/brands';
import { refusal, type ActionId, type TargetRef } from '../../domain/authz/types';
import { AuthzRefusal } from './errors';

export interface RouteTargetSpec {
  table: string;
  id: (req: express.Request) => string | undefined | null;
}

/** A route that acts on several records of one table, such as every bill in a payout run. */
export interface RouteTargetsSpec {
  table: string;
  ids: (req: express.Request) => Array<string | undefined | null>;
}

export interface LoadedRouteTarget extends TargetRef {
  id: RecordId<string>;
}

/** Load one record and return its typed id only when the stored row is in the allowed workspace. */
export async function loadRouteTarget(
  db: Firestore,
  workspaceId: string | null,
  table: string,
  rawId: string | undefined | null,
  action: ActionId,
): Promise<LoadedRouteTarget> {
  if (!workspaceId || typeof rawId !== 'string' || !rawId) {
    throw new AuthzRefusal(refusal(action, 'TARGET_NOT_FOUND', 'Target record not found'));
  }
  const snap = await db.collection(table).doc(rawId).get();
  const data = snap.exists ? snap.data() : undefined;
  const storedWorkspace = typeof data?.workspaceId === 'string' ? data.workspaceId : null;
  if (!data || storedWorkspace !== workspaceId) {
    throw new AuthzRefusal(refusal(action, 'TARGET_NOT_FOUND', 'Target record not found'));
  }
  const id = parseIdIn(workspaceIdOf(workspaceId), table, rawId, storedWorkspace);
  return { table, id, workspaceId: storedWorkspace };
}

/** Load every record a request names; one foreign, missing or empty target refuses the whole request. */
export async function loadRouteTargets(
  db: Firestore,
  workspaceId: string | null,
  table: string,
  rawIds: Array<string | undefined | null>,
  action: ActionId,
): Promise<LoadedRouteTarget[]> {
  const uniqueIds = [...new Set(rawIds)];
  if (uniqueIds.length === 0) {
    throw new AuthzRefusal(refusal(action, 'TARGET_NOT_FOUND', 'Target record not found'));
  }
  const targets: LoadedRouteTarget[] = [];
  for (const rawId of uniqueIds) {
    targets.push(await loadRouteTarget(db, workspaceId, table, rawId, action));
  }
  return targets;
}
