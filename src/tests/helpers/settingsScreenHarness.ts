/**
 * The shared harness of the Settings screens that keep a whole-set list on the workspace and save it
 * fresh-read through the server (Facts — C-56, Entity profiles — C-99): a component workspace signed
 * in, the fresh read of the workspace answered from `harness.latest` (so a test can make someone else
 * change it while the screen is open), and every request refused unless the test answers it.
 *
 * Call `settingsScreenHarness()` once at the top of a test file; it registers its own beforeEach and
 * afterEach. Assign `harness.latest` to change what the fresh read returns; `harness.keep(patch)`
 * stores a field on the workspace the screen sees and on the fresh read alike.
 */
import { afterEach, beforeEach, mock } from 'node:test';
import { cleanup } from '@testing-library/react';
import { auth, db } from '../../firebase';
import { getSupabase } from '../../lib/db/client';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './componentFixtures';
import type { Workspace } from '../../types';

/** A JSON answer from the API, as the server would send it. */
export function api(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export interface SettingsScreenHarness {
  /** The workspace the screen is shown with. */
  workspace: Workspace;
  /** What the screen's fresh read of the workspace returns. */
  latest: Workspace;
  /** Store `patch` on the shown workspace and on the fresh read, and publish it to the auth store. */
  keep(patch: Partial<Workspace>): void;
  /** Show the screen to a viewer of the workspace. */
  asViewer(): void;
}

export function settingsScreenHarness(): SettingsScreenHarness {
  const realFetch = globalThis.fetch;
  const harness: SettingsScreenHarness = {
    workspace: undefined as unknown as Workspace,
    latest: undefined as unknown as Workspace,
    keep(patch) {
      harness.workspace = { ...harness.workspace, ...patch };
      harness.latest = structuredClone(harness.workspace);
      useAuthStore.getState().setWorkspaces([harness.workspace]);
    },
    asViewer() {
      harness.workspace = setComponentWorkspace('viewer');
      harness.latest = structuredClone(harness.workspace);
    },
  };
  beforeEach(() => {
    harness.workspace = setComponentWorkspace();
    harness.latest = structuredClone(harness.workspace);
    auth.currentUser = useAuthStore.getState().user;
    useLedgerStore.setState({ dimensionNodes: [{ id: 'entity', dimensionId: 'world', description: 'Entity' }], truncatedCollections: {}, auditLogs: [] });
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { id: harness.workspace.id, data: harness.latest }, error: null }) };
    mock.method(db, 'client', () => ({ from: () => query }) as unknown as ReturnType<typeof db.client>);
    globalThis.fetch = async () => api({ message: 'Unexpected request' }, 500);
    markComponentCollectionsLoaded('auditLogs');
  });
  afterEach(async () => {
    cleanup(); mock.restoreAll(); globalThis.fetch = realFetch; auth.currentUser = null;
    useUIStore.setState({ language: 'en' });
    getSupabase().realtime.disconnect(); await getSupabase().auth.dispose();
  });
  return harness;
}
