/** SF-42: an active email claim waits this long before an owner may reconcile it, on the server and on the screen. */
export const EMAIL_RECONCILE_WAIT_MINUTES = 15;
export const EMAIL_RECONCILE_WAIT_MS = EMAIL_RECONCILE_WAIT_MINUTES * 60_000;

/** True when an email event timestamp is old enough to be treated as an interrupted delivery. */
export function emailReconcileWaited(timestamp: string | null | undefined, now = Date.now()): boolean {
  const at = Date.parse(String(timestamp || ''));
  return Number.isFinite(at) && now - at >= EMAIL_RECONCILE_WAIT_MS;
}
