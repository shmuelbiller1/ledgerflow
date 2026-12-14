// Session observers outlive the data listeners cleared when the sample company closes.
// Keys contain no user information and change for every new in-memory sample session.
const listeners = new Set<() => void>();
let generation = 0;
let active = false;
let ready = false;
export const guestSessionKey = () => active ? generation : 0;
export const guestSessionReady = () => active && ready;
export function subscribeGuestSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Called only by the local guest database when its session starts or ends. */
export function notifyGuestSession(started: boolean): void {
  if (started) generation++;
  active = started;
  ready = false;
  publish();
}

/** Only after the sample tables have been restored or seeded may views read them. */
export function notifyGuestReady(): void {
  if (!active || ready) return;
  ready = true;
  publish();
}

function publish(): void {
  for (const listener of listeners) {
    // A broken view must not interrupt guest teardown or keep sample data in storage.
    try { listener(); } catch { /* The next render can recover; the session transition must finish. */ }
  }
}
