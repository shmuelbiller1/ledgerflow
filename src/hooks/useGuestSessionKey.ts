import { useSyncExternalStore } from 'react';
import { guestSessionKey, guestSessionReady, guestSetupError, subscribeGuestSession } from '../lib/guestSessionLifecycle';

/** React-visible identity, separate from sample data changes and never shared with server auth. */
export function useGuestSessionKey() {
  return useSyncExternalStore(subscribeGuestSession, guestSessionKey, () => 0);
}

/** A sample session may exist before its tables finish restoring. */
export function useGuestReady() {
  return useSyncExternalStore(subscribeGuestSession, guestSessionReady, () => false);
}

/** Setup failures are observable so demo screens can offer retry instead of spinning forever. */
export function useGuestSetupError() {
  return useSyncExternalStore(subscribeGuestSession, guestSetupError, () => null);
}
