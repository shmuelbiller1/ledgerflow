/**
 * Shared mock API state machine for FLO-15 non-posting sandbox review tests
 * (`src/tests/sandbox-review-flo15.test.tsx` and `e2e/sandbox-review-flo15.spec.ts`).
 */

export const FLO15_STAGE_STEP_ID = '66666666-6666-4666-8666-666666666666';

export type Flo15StepState = 'needs-recheck' | 'accepted' | 'undone';

export interface Flo15RecheckApiReply {
  status: number;
  body: unknown;
}

export function createFlo15RecheckHarness(sandboxId: string, initialViewer = false) {
  let viewer = initialViewer;
  let state: Flo15StepState = 'needs-recheck';
  let undoCalls = 0;
  const acceptPayloads: unknown[] = [];

  const snapshot = () => ({
    id: sandboxId,
    revision: state === 'needs-recheck' ? 'rev-stage-1' : state === 'accepted' ? 'rev-stage-2' : 'rev-stage-3',
    outcome: state === 'accepted' ? 'accepted' : 'review',
    accepted: state === 'accepted' ? [FLO15_STAGE_STEP_ID] : [],
    skipped: [],
    steps: [
      {
        id: FLO15_STAGE_STEP_ID,
        position: 1,
        command: 'stages.move',
        input: { kind: 'invoice', recordId: 'inv-42', stageId: 'approved' },
        state,
        failureReason: null,
        inverse: { command: 'stages.move', input: { kind: 'invoice', recordId: 'inv-42', stageId: 'review' } },
        preview: {
          title: 'Move invoice INV-0042 to Approved stage',
          lines: ['Workflow stage: Review -> Approved'],
          effects: [],
          allocatedIds: {},
        },
      },
    ],
  });

  const handleRequest = (url: string, method: string, body?: unknown): Flo15RecheckApiReply | null => {
    if (url.endsWith('/sandboxes') && method === 'GET') {
      return {
        status: 200,
        body: {
          sandboxes: [
            {
              id: sandboxId,
              createdAt: '2026-12-07T10:00:00Z',
              expiresAt: '2026-12-14T10:00:00Z',
              pendingSteps: state === 'needs-recheck' ? 1 : 0,
            },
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
      state = 'accepted';
      return { status: 200, body: snapshot() };
    }
    if (url.endsWith(`/sandboxes/${sandboxId}/steps/${FLO15_STAGE_STEP_ID}/undo`) && method === 'POST') {
      undoCalls += 1;
      state = 'undone';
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
