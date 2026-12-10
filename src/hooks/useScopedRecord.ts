import { useEffect, useMemo, useState } from 'react';
import { db } from '../firebase';
import { doc, onSnapshot } from '../lib/db/firestore';
import { useGuestReady, useGuestSessionKey } from './useGuestSessionKey';
import { guestSessionKey } from '../lib/guestSessionLifecycle';
import { currentIdentity, useAuthStore } from '../stores/useAuthStore';

/**
 * Read one record omitted from a capped list. A workspace and session key is carried with every
 * result so an earlier subscription can never populate a later book or signed-in identity.
 * Database RLS remains authoritative; the workspace check also rejects records from another book
 * the same user may be a member of. A subscription keeps a separately loaded record current.
 */
export function useScopedRecord<T extends { id: string; workspaceId?: string }>(options: {
  enabled: boolean; collection: string; id: string; workspaceId: string | null; sessionKey: string;
}) {
  const { enabled, collection, id, workspaceId, sessionKey } = options;
  // Sample identities use the same workspace and actor across restarts. Include their
  // actual lifecycle, not a stringified object or a constant 'guest'.
  const guestKey = useGuestSessionKey();
  const guestReady = useGuestReady();
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const identity = useAuthStore(s => s.user ? currentIdentity() : null);
  // Between closing and reopening a sample database, never fall through to the live transport.
  const waitingForGuest = guest && (!guestKey || !guestReady);
  const key = enabled && workspaceId && !waitingForGuest ? JSON.stringify([collection, id, workspaceId, sessionKey, identity, guestKey]) : null;
  const [retry, setRetry] = useState(0);
  // A new token also distinguishes a disabled/re-enabled subscription with the same book and user.
  const token = useMemo(() => ({ key }), [key]);
  const [result, setResult] = useState<{ token: object; status: 'found' | 'missing' | 'error'; record?: T } | null>(null);

  useEffect(() => {
    if (!key || !workspaceId || (guest && guestSessionKey() !== guestKey)) return;
    let active = true;
    try {
      const unsubscribe = onSnapshot(doc(db, collection, id), snapshot => {
        if (!active) return;
        const data = snapshot.data();
        if (!data || data.workspaceId !== workspaceId) {
          setResult({ token, status: 'missing' });
        } else {
          setResult({ token, status: 'found', record: { ...data, id } as T });
        }
      }, () => { if (active) setResult(previous => ({ token, status: 'error', record: previous?.token === token ? previous.record : undefined })); });
      return () => { active = false; unsubscribe(); };
    } catch {
      // Invalid document paths are reported as read failures, not missing records.
      queueMicrotask(() => { if (active) setResult({ token, status: 'error' }); });
    }
    return () => { active = false; };
  }, [key, token, retry, collection, id, workspaceId, guest, guestKey]);

  const current = key && result?.token === token ? result : null;
  return { status: key ? current?.status ?? 'loading' : enabled && waitingForGuest ? 'loading' : 'idle', record: current?.record, retry: () => setRetry(n => n + 1) } as const;
}
