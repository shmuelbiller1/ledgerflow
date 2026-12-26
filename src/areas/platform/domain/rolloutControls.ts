/**
 * H04 (#1470): independent workspace rollout controls. Each kind of work is off by default and
 * only an owner can turn it on. Existing review, read access and receipts stay available when a
 * control is off; always-ask work (paying, payroll, refunds, sending, filing, deleting, bank
 * details, access, closed months) is never controlled here.
 */
export const ROLLOUT_CONTROLS = ['review', 'ingestion', 'jobs', 'externalClient', 'bulkApproval'] as const;
export type RolloutControl = (typeof ROLLOUT_CONTROLS)[number];

export interface RolloutSwitch {
  enabled: boolean;
  byUid?: string;
  at?: string;
}

export type RolloutControls = Partial<Record<RolloutControl, RolloutSwitch>>;

/** Explicit on switches for tests and fixtures; new real workspaces start with an empty map. */
export const ROLLOUT_ALL_ON: RolloutControls = Object.fromEntries(
  ROLLOUT_CONTROLS.map(control => [control, { enabled: true }]),
) as RolloutControls;

export function isRolloutControl(value: unknown): value is RolloutControl {
  return typeof value === 'string' && (ROLLOUT_CONTROLS as readonly string[]).includes(value);
}

/** Off unless the switch is explicitly on for this workspace. */
export function rolloutOn(workspace: Record<string, unknown> | null | undefined, control: RolloutControl): boolean {
  const controls = workspace?.rolloutControls as RolloutControls | undefined;
  return controls?.[control]?.enabled === true;
}

export function rolloutOffCode(control: RolloutControl): string {
  switch (control) {
    case 'review': return 'REVIEW_OFF';
    case 'ingestion': return 'INGESTION_OFF';
    case 'jobs': return 'JOBS_OFF';
    case 'externalClient': return 'EXTERNAL_CLIENT_OFF';
    case 'bulkApproval': return 'BULK_APPROVAL_OFF';
  }
}

export function rolloutOffMessage(control: RolloutControl): string {
  switch (control) {
    case 'review':
      return 'Editable review is turned off for this workspace. Existing reviews, read access and receipts stay available. An owner can turn it on in Settings → Modules.';
    case 'ingestion':
      return 'Evidence and bank ingestion is turned off for this workspace. New provider imports wait until an owner turns it on in Settings → Modules.';
    case 'jobs':
      return 'Background preparation jobs are turned off for this workspace. New jobs wait until an owner turns it on in Settings → Modules.';
    case 'externalClient':
      return 'New outside client connections are turned off for this workspace. Existing connections and read access stay available. An owner can allow them in Settings → Modules.';
    case 'bulkApproval':
      return 'Large and bulk approvals are turned off for this workspace. Individual review and receipts stay available. An owner can turn them on in Settings → Modules.';
  }
}
