/**
 * Shared mock API state machine for FLO-15 non-posting sandbox review tests
 * (`src/tests/sandbox-review-flo15.test.tsx` and `e2e/sandbox-review-flo15.spec.ts`).
 *
 * Models real server inverse behavior (`safeSandboxInverse`):
 *  - `stages.move` has `inverse: null` (`SNAPSHOT_UNDO_DENIED` strips stage inverses, so Undo is never shown).
 *  - `workspace.settings` retains its validated money-display inverse (`safeSandboxInverse('workspace.settings') === true`),
 *    so Undo is shown and transitions that step to `undone`.
 */

export const FLO15_STAGE_STEP_ID = '66666666-6666-4666-8666-666666666666';
export const FLO15_SETTINGS_STEP_ID = '77777777-7777-4777-8777-777777777777';

export type Flo15StepState = 'needs-recheck' | 'accepted' | 'undone';

export interface Flo15RecheckApiReply {
  status: number;
  body: unknown;
}

export function createFlo15RecheckHarness(sandboxId: string, initialViewer = false) {
  let viewer = initialViewer;
  let stageState: Flo15StepState = 'needs-recheck';
  let settingsState: Flo15StepState = 'needs-recheck';
  let undoCalls = 0;
  const acceptPayloads: unknown[] = [];

  const currentRevision = () => {
    if (settingsState === 'undone') return 'rev-flo15-3';
    if (stageState === 'accepted' || settingsState === 'accepted') return 'rev-flo15-2';
    return 'rev-flo15-1';
  };

  const snapshot = () => {
    const accepted = [
      ...(stageState === 'accepted' ? [FLO15_STAGE_STEP_ID] : []),
      ...(settingsState === 'accepted' ? [FLO15_SETTINGS_STEP_ID] : []),
    ];
    const pendingCount = (stageState === 'needs-recheck' ? 1 : 0) + (settingsState === 'needs-recheck' ? 1 : 0);
    return {
      id: sandboxId,
      revision: currentRevision(),
      outcome: pendingCount === 0 && accepted.length > 0 ? 'accepted' : 'review',
      accepted,
      skipped: [],
      steps: [
        {
          id: FLO15_STAGE_STEP_ID,
          position: 1,
          command: 'stages.move',
          input: { kind: 'invoice', recordId: 'inv-42', stageId: 'approved' },
          state: stageState,
          failureReason: null,
          inverse: null,
          preview: {
            title: 'Move invoice INV-0042 to Approved stage',
            lines: ['Workflow stage: Review -> Approved'],
            effects: [],
            allocatedIds: {},
          },
        },
        {
          id: FLO15_SETTINGS_STEP_ID,
          position: 2,
          command: 'workspace.settings',
          input: { moneyDisplay: { showZeroCents: false } },
          state: settingsState,
          failureReason: null,
          inverse: { command: 'workspace.settings', input: { moneyDisplay: { showZeroCents: true } } },
          preview: {
            title: 'Hide trailing .00 cents in money display',
            lines: ['Money display: .00 shown -> hidden'],
            effects: [],
            allocatedIds: {},
          },
        },
      ],
    };
  };

  const handleRequest = (url: string, method: string, body?: unknown): Flo15RecheckApiReply | null => {
    if (url.endsWith('/sandboxes') && method === 'GET') {
      const pendingSteps = (stageState === 'needs-recheck' ? 1 : 0) + (settingsState === 'needs-recheck' ? 1 : 0);
      return {
        status: 200,
        body: {
          sandboxes: [
            { id: sandboxId, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps },
          ],
        },
      };
    }
    if (url.endsWith(`/sandboxes/${sandboxId}`) && method === 'GET') {
      return { status: 200, body: snapshot() };
    }
    if (url.endsWith('/tools/run_report')) {
      return { status: 200, body: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
    }
    if (url.endsWith(`/sandboxes/${sandboxId}/accept`) && method === 'POST') {
      acceptPayloads.push(body);
      if (viewer) {
        return {
          status: 403,
          body: { status: 'error', code: 'FORBIDDEN_ROLE', message: 'Viewers cannot accept assistant drafts into the books.' },
        };
      }
      const stepIds = Array.isArray((body as { stepIds?: unknown[] } | undefined)?.stepIds)
        ? ((body as { stepIds: string[] }).stepIds)
        : [FLO15_STAGE_STEP_ID, FLO15_SETTINGS_STEP_ID];
      if (stepIds.includes(FLO15_STAGE_STEP_ID)) stageState = 'accepted';
      if (stepIds.includes(FLO15_SETTINGS_STEP_ID)) settingsState = 'accepted';
      return { status: 200, body: snapshot() };
    }
    if (url.endsWith(`/sandboxes/${sandboxId}/steps/${FLO15_SETTINGS_STEP_ID}/undo`) && method === 'POST') {
      undoCalls += 1;
      settingsState = 'undone';
      return { status: 200, body: { status: 'ok' } };
    }
    return null;
  };

  return {
    setViewer(next: boolean) {
      viewer = next;
    },
    get undoCalls() {
      return undoCalls;
    },
    acceptPayloads,
    handleRequest,
  };
}
