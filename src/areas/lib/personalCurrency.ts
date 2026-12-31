/**
 * "My usual currency": one person's own default for new documents in one company. It is kept like the rest of
 * their personal setup (layoutPreferences.ts copies it to their profile, so it follows them to another device).
 */
import { useSyncExternalStore } from 'react';
import { workspaceActor } from './guestActor';
import { currencyCode } from './currencyDefaults';
import { PERSONAL_CURRENCY_PREFIX } from './layoutPreferences';
import { useAuthStore } from '../stores/useAuthStore';

const keyOf = (uid: string, workspaceId: string) => `${PERSONAL_CURRENCY_PREFIX}:${uid}:${workspaceId}`;

const listeners = new Set<() => void>();

function read(key: string): string {
  try { return currencyCode(localStorage.getItem(key)); } catch { return ''; /* storage blocked: no personal default */ }
}

/** Saves the person's own default for this company; '' clears it. False when this browser keeps no settings. */
export function savePersonalCurrency(uid: string, workspaceId: string, currency: string): boolean {
  const code = currencyCode(currency);
  try {
    if (code) localStorage.setItem(keyOf(uid, workspaceId), code);
    else localStorage.removeItem(keyOf(uid, workspaceId));
  } catch { return false; }
  listeners.forEach(listener => listener());
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage', listener); };
}

/** The signed-in person's default currency in the open company ('' when they set none), and how to change it. */
export function usePersonalCurrency(): { currency: string; save: (currency: string) => boolean } {
  const uid = useAuthStore(s => workspaceActor(s)?.uid) || '';
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const currency = useSyncExternalStore(subscribe, () => (uid && workspaceId ? read(keyOf(uid, workspaceId)) : ''), () => '');
  return { currency, save: next => Boolean(uid && workspaceId) && savePersonalCurrency(uid, workspaceId, next) };
}
