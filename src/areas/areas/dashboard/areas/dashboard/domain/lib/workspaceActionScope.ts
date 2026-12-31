import { currentIdentity, useAuthStore } from '../stores/useAuthStore';
import { guestSession } from './db/guestDatabase';

/** Bind an async draft action to this account, book and sample lifetime, including away-and-back switches. */
export function workspaceActionScope() {
  const initial = useAuthStore.getState();
  const identity = currentIdentity();
  const sample = guestSession();
  let active = true;
  const controller = new AbortController();
  const matches = () => {
    const state = useAuthStore.getState();
    return state.user === initial.user && currentIdentity() === identity &&
      state.currentWorkspaceId === initial.currentWorkspaceId && state.isGuest === initial.isGuest &&
      guestSession() === sample;
  };
  const cancel = () => { active = false; controller.abort(); };
  const unsubscribe = useAuthStore.subscribe(() => { if (!matches()) cancel(); });
  return {
    isCurrent: () => { if (!matches()) cancel(); return active; },
    signal: controller.signal,
    dispose: () => { cancel(); unsubscribe(); },
  };
}
