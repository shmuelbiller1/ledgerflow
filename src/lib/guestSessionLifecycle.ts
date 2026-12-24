import { startupWords } from '../locales/areas/startup';
// Session observers outlive the data listeners cleared when the sample company closes.
// Keys contain no user information and change for every new in-memory sample session.
const listeners = new Set<() => void>();
let generation = 0;
let active = false;
let ready = false;
let setupError: string | null = null;
export const guestSessionKey = () => active ? generation : 0;
export const guestSessionReady = () => active && ready;
export const guestSetupError = () => active ? setupError : null;
export function subscribeGuestSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Called only by the local guest database when its session starts or ends. */
export function notifyGuestSession(started: boolean): void {
  if (started) generation++;
  active = started;
  ready = false;
  setupError = null;
  publish();
}

/** Only after the sample tables have been restored or seeded may views read them. */
export function notifyGuestReady(): void {
  if (!active || ready) return;
  ready = true;
  setupError = null;
  publish();
}


/** A failed sample restore is visible to views instead of leaving them in a permanent loading state. */
export function notifyGuestSetupError(error: unknown): void {
  if (!active) return;
  setupError = error instanceof Error ? error.message : String(error || startupWords.t('guestSessionLifecycle.couldNotLoadSampleCompany'));
  publish();
}

export function clearGuestSetupError(): void {
  if (!active || setupError === null) return;
  setupError = null;
  publish();
}

function publish(): void {
  for (const listener of listeners) {
    // A broken view must not interrupt guest teardown or keep sample data in storage.
    try { listener(); } catch { /* The next render can recover; the session transition must finish. */ }
  }
}
