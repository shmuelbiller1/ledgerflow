import { useSyncExternalStore } from 'react';
import { guestSessionKey, subscribeGuestSession } from '../lib/guestSessionLifecycle';

/** React-visible identity, separate from sample data changes and never shared with server auth. */
export function useGuestSessionKey() {
  return useSyncExternalStore(subscribeGuestSession, guestSessionKey, () => 0);
}
