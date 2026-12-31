/**
 * Personal pages in guest mode: the sample books live only in this browser, so the same registered report code is
 * run locally over the guest tables. No request leaves the browser.
 */
import { useAuthStore } from '../../../stores/useAuthStore';
import { runCommand } from '../../../lib/runCommand';
import { executeGuestRegisteredReport } from '../../../lib/everydayReports';
import { guestRows, guestSession, queryGuestRows, SAMPLE_UID, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import type { RequestUser } from '../../../server/auth/requestUser';
import type { Firestore } from '../../../server/db/firestore';
import type { ReportReadScope } from '../../../server/reports/readScope';
import type { ReportOutput } from '../../../server/reports/registry';

type GuestData = Record<string, unknown>;
type GuestSnapshot = { id: string; data: () => GuestData; exists: boolean };

function snapshotOf(id: string, data: GuestData | undefined): GuestSnapshot {
  return { id, exists: data !== undefined, data: () => data ?? {} };
}

/** A read-only Firestore view over the guest sample tables, just enough for the registered report definitions. */
export function guestFirestore(): Firestore {
  const collection = (name: string) => {
    const makeQuery = (
      filters: Array<{ field: string; op: string; value: unknown }>,
      orders: Array<{ field: string; direction: string }>,
      cap?: number,
    ) => {
      const query = {
        where: (field: string, op: string, value: unknown) => makeQuery([...filters, { field, op, value }], orders, cap),
        orderBy: (field: string, direction = 'asc') => makeQuery(filters, [...orders, { field, direction }], cap),
        limit: (count: number) => makeQuery(filters, orders, count),
        get: async () => {
          const session = guestSession();
          if (!session) throw new Error('The sample books are not open.');
          const rows = queryGuestRows(name, session, filters, orders, cap);
          const docs = rows.map(row => snapshotOf(row.id, row.data as GuestData));
          return { docs, empty: docs.length === 0, size: docs.length };
        },
        doc: (id: string) => ({
          id,
          get: async () => snapshotOf(id, guestRows(name).find(row => row.id === id)?.data as GuestData | undefined),
          collection: (sub: string) => collection(sub),
        }),
      };
      return query;
    };
    const root = makeQuery([], []);
    return Object.assign(root, {
      doc: (id: string) => ({
        id,
        get: async () => snapshotOf(id, guestRows(name).find(row => row.id === id)?.data as GuestData | undefined),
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
  return executeGuestRegisteredReport(scope, user, workspaceId, reportId, params);
}

/** Run a report from My pages: locally in guest mode, through the normal server command in a signed-in books workspace. */
export async function runOwnPageReport(path: string): Promise<ReportOutput> {
  const auth = useAuthStore.getState();
  if (auth.isGuest && !auth.user) return runGuestReport(path);
  return runCommand<ReportOutput>({ path });
}
