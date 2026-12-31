import { requestUser } from '../auth/requestUser';
import { Request, Response, NextFunction } from 'express';
import { getDb, type Firestore } from '../db/firestore';
import { lockMessage, postingLock, WORLDS_UNKNOWN, worldValuesOfPayload } from '../../lib/periodLock';

function isValidDocId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('/') && !value.includes('\0');
}

const DOC_WRAPPERS = ['transaction', 'invoice', 'bill', 'payment', 'creditNote', 'vendorCredit'] as const;
const DATE_FIELDS = ['date', 'issueDate'] as const;

function extractValidDates(containers: readonly unknown[]): { dates: string[]; invalid: boolean } {
  const dates: string[] = [];
  for (const container of containers) {
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue;
    const rec = container as Record<string, unknown>;
    for (const field of DATE_FIELDS) {
      if (!Object.hasOwn(rec, field)) continue;
      const val = rec[field];
      if (val === undefined || val === null) continue;
      if (typeof val !== 'string') return { dates, invalid: true };
      const trimmed = val.trim();
      if (trimmed && !dates.includes(trimmed)) dates.push(trimmed);
    }
  }
  return { dates, invalid: false };
}

function collectWorlds(sources: readonly unknown[], wsData: Record<string, unknown> | undefined): string[] | typeof WORLDS_UNKNOWN {
  const concrete = new Set<string>();
  let sawWorldSource = false;
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const found = worldValuesOfPayload(source, wsData as never);
    if (found !== WORLDS_UNKNOWN) {
      sawWorldSource = true;
      for (const w of found) concrete.add(w);
    }
  }
  return sawWorldSource ? [...concrete] : WORLDS_UNKNOWN;
}

export function requireOpenPeriod(collectionOrDb?: unknown, dbOverride?: unknown) {
  const collectionName = typeof collectionOrDb === 'string' ? collectionOrDb : undefined;
  const explicitDb = (typeof collectionOrDb === 'object' && collectionOrDb !== null ? collectionOrDb : dbOverride) as Firestore | undefined;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : undefined;
      const bodyContainers = body ? [body, ...DOC_WRAPPERS.map(k => body[k])] : [];
      const workspaceCandidates: unknown[] = [
        req.params?.workspaceId,
        req.query?.workspaceId,
        ...(body ? [body.workspaceId, ...DOC_WRAPPERS.map(k => (body[k] as Record<string, unknown> | undefined)?.workspaceId)] : []),
      ];
      for (const candidate of workspaceCandidates) {
        if (candidate !== undefined && candidate !== null && candidate !== '' && !isValidDocId(candidate)) {
          return res.status(400).json({
            status: 'error',
            error: 'Invalid workspaceId.',
            message: 'Invalid workspaceId.',
          });
        }
      }

      let workspaceId: string | undefined =
        (workspaceCandidates.find(isValidDocId) as string | undefined) ||
        requestUser(req)?.developerWorkspaceId;

      const extracted = extractValidDates(bodyContainers);
      if (extracted.invalid) {
        return res.status(400).json({
          status: 'error',
          error: 'Invalid date.',
          message: 'Invalid date.',
        });
      }
      const proposedDates = extracted.dates;

      const db = explicitDb || getDb();
      const rawDocId = req.params?.id ?? req.params?.transactionId ?? req.params?.invoiceId ?? req.params?.billId;
      if (rawDocId !== undefined && rawDocId !== '' && !isValidDocId(rawDocId)) {
        return res.status(400).json({
          status: 'error',
          error: 'Invalid document identifier.',
          message: 'Invalid document identifier.',
        });
      }
      const docId = isValidDocId(rawDocId) ? rawDocId : undefined;
      const mutatingExisting = req.method === 'DELETE' || req.method === 'PUT' || req.method === 'PATCH';

      // For DELETE, PUT, PATCH, or requests missing date/workspaceId, look up existing document if collection is known
      let existingData: Record<string, unknown> | undefined;
      if (collectionName && docId && (!proposedDates.length || !workspaceId || mutatingExisting)) {
        const existingDoc = await db.collection(collectionName).doc(docId).get();
        if (existingDoc.exists) {
          const docData = existingDoc.data();
          if (docData && typeof docData === 'object') {
            existingData = docData;
            if (existingData.workspaceId !== undefined && existingData.workspaceId !== null && existingData.workspaceId !== '' && !isValidDocId(existingData.workspaceId)) {
              return res.status(400).json({
                status: 'error',
                error: 'Invalid workspaceId.',
                message: 'Invalid workspaceId.',
              });
            }
            workspaceId = workspaceId || (isValidDocId(existingData.workspaceId) ? existingData.workspaceId : undefined);

            // Hard-delete restriction (P1.2): Only draft documents can be hard-deleted
            if (req.method === 'DELETE' && docData.status && docData.status !== 'draft') {
              return res.status(403).json({
                status: 'error',
                error: `Forbidden: Only draft documents can be deleted. Current status: ${docData.status}. Posted documents must be voided, never deleted.`,
                message: `Forbidden: Only draft documents can be deleted. Current status: ${docData.status}. Posted documents must be voided, never deleted.`,
                code: 'CANNOT_DELETE_POSTED'
              });
            }
          }
        }
      }

      const existingDates = existingData ? extractValidDates([existingData]).dates : [];
      const existingWorkspaceId = isValidDocId(existingData?.workspaceId) ? existingData!.workspaceId : undefined;
      const proposedWorkspaceId = workspaceId;

      if (!proposedWorkspaceId && !existingWorkspaceId) {
        return next();
      }
      if (!proposedDates.length && !existingDates.length) {
        return next();
      }

      const uid = String((req as Request & { user?: { uid?: string } }).user?.uid || '');
      const proposeSources = bodyContainers.filter(Boolean);
      const existingSources = existingData ? [existingData] : [];

      // Build (workspaceId, date, sources) checks: both the proposed target and the existing record (for PUT/PATCH/DELETE moves out of a closed period).
      const checks: Array<{ wsId: string; date: string; sources: unknown[] }> = [];
      if (proposedWorkspaceId) {
        const dates = proposedDates.length ? proposedDates : existingDates;
        const sources = [...proposeSources, ...existingSources];
        for (const d of dates) checks.push({ wsId: proposedWorkspaceId, date: d, sources });
      }
      if (existingWorkspaceId) {
        const sources = [...existingSources, ...proposeSources];
        for (const d of existingDates) {
          if (!checks.some(c => c.wsId === existingWorkspaceId && c.date === d)) {
            checks.push({ wsId: existingWorkspaceId, date: d, sources });
          }
        }
      }

      const wsCache = new Map<string, Record<string, unknown> | undefined>();
      for (const check of checks) {
        let wsData = wsCache.get(check.wsId);
        if (!wsCache.has(check.wsId)) {
          const wsDoc = await db.collection('workspaces').doc(check.wsId).get();
          wsData = wsDoc.exists ? wsDoc.data() : undefined;
          wsCache.set(check.wsId, wsData);
        }
        if (!wsData) continue;
        const worlds = collectWorlds(check.sources, wsData);
        const lock = postingLock(check.date, wsData, uid, worlds);
        if (lock) {
          const message = lockMessage(check.date, lock);
          return res.status(400).json({
            status: 'error',
            error: message,
            message,
            code: 'PERIOD_LOCKED',
            lockDate: lock.through
          });
        }
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}
