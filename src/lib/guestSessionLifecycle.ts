// Session observers outlive the data listeners cleared when the sample company closes.
// Keys contain no user information and change for every new in-memory sample session.
const listeners = new Set<() => void>();
let generation = 0;
let active = false;
export const guestSessionKey = () => active ? generation : 0;
export function subscribeGuestSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Called only by the local guest database when its session starts or ends. */
export function notifyGuestSession(started: boolean): void {
  if (started) generation++;
  active = started;
  listeners.forEach(listener => listener());
}
