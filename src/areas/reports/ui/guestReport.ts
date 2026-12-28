/**
 * Personal pages in guest mode: the sample books live only in this browser, so the same registered report code is
 * run locally over the guest tables. No request leaves the browser.
 */
import { useAuthStore } from '../../../stores/useAuthStore';
import { runCommand } from '../../../lib/runCommand';
import { guestRows, guestSession, SAMPLE_UID, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import { executeRegisteredReport } from '../../../lib/everydayReports';
import type { RequestUser } from '../../../server/auth/requestUser';
import type { Firestore } from '../../../server/db/firestore';
import type { ReportReadScope } from '../../../server/reports/readScope';
import type { ReportOutput } from '../../../server/reports/registry';

type GuestData = Record<string, unknown>;
type GuestSnapshot = { id: string; data: () => GuestData; exists: boolean };

function fieldOf(data: GuestData, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as GuestData)[key] : undefined), data);
}

function matches(data: GuestData, filters: ReadonlyArray<[string, string, unknown]>): boolean {
  return filters.every(([field, op, wanted]) => {
    const actual = fieldOf(data, field);
    if (op === '==') return actual === wanted;
    if (op === '!=') return actual !== wanted;
    const a = typeof actual === 'string' ? actual : String(actual ?? '');
    const b = typeof wanted === 'string' ? wanted : String(wanted ?? '');
    if (op === '>=') return a >= b;
    if (op === '<=') return a <= b;
    if (op === '>') return a > b;
    if (op === '<') return a < b;
    if (op === 'in') return Array.isArray(wanted) ? wanted.includes(actual) : false;
    return false;
  });
}

function snapshotOf(id: string, data: GuestData | undefined): GuestSnapshot {
  return { id, exists: data !== undefined, data: () => data ?? {} };
}

/** A read-only Firestore view over the guest sample tables, just enough for the registered report definitions. */
export function guestFirestore(): Firestore {
  const collection = (name: string) => {
    const rows = () => guestRows(name).map(row => ({ id: row.id, data: row.data as GuestData }));
    const makeQuery = (filters: Array<[string, string, unknown]>) => {
      const query = {
        where: (field: string, op: string, value: unknown) => makeQuery([...filters, [field, op, value]]),
        orderBy: () => query,
        limit: () => query,
        get: async () => {
          const docs = rows().filter(row => matches(row.data, filters)).map(row => snapshotOf(row.id, row.data));
          return { docs, empty: docs.length === 0, size: docs.length };
        },
        doc: (id: string) => ({
          id,
          get: async () => snapshotOf(id, rows().find(row => row.id === id)?.data),
          collection: (sub: string) => collection(sub),
        }),
      };
      return query;
    };
    const query = makeQuery([]);
    return Object.assign(query, {
      doc: (id: string) => ({
        id,
        get: async () => snapshotOf(id, rows().find(row => row.id === id)?.data),
        collection: (sub: string) => collection(sub),
      }),
    });
  };
  return {
    collection,
    getAll: async (...refs: Array<{ get: () => Promise<GuestSnapshot> }>) => Promise.all(refs.map(ref => ref.get())),
  } as unknown as Firestore;
}

/** The registered report for one request path, computed from the guest sample tables on this device. */
export async function runGuestReport(path: string): Promise<ReportOutput> {
  if (!guestSession()) throw new Error('The sample books are not open.');
  const url = new URL(path, 'https://guest.local');
  const reportId = url.pathname.split('/').filter(Boolean).pop() || '';
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => { if (key !== 'workspaceId' && !key.startsWith('_')) params[key] = value; });
  const workspaceId = url.searchParams.get('workspaceId') || SAMPLE_WORKSPACE_ID;
  const workspace = guestRows('workspaces').find(row => row.id === SAMPLE_WORKSPACE_ID)?.data as GuestData | undefined;
  if (!workspace) throw new Error('The sample workspace is not open.');
  const db = guestFirestore();
  const scope = {
    db,
    authorize: async () => ({ data: workspace, wsDoc: snapshotOf(SAMPLE_WORKSPACE_ID, workspace) }),
  } as unknown as ReportReadScope;
  const user = { uid: SAMPLE_UID } as unknown as RequestUser;
  return executeRegisteredReport(scope, user, workspaceId, reportId, params);
}

/** Run a report from My pages: locally in guest mode, through the normal server command in a signed-in books workspace. */
export async function runOwnPageReport(path: string): Promise<ReportOutput> {
  const auth = useAuthStore.getState();
  if (auth.isGuest && !auth.user) return runGuestReport(path);
  return runCommand<ReportOutput>({ path });
}
