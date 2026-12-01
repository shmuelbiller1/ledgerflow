import React, { useCallback, useEffect, useId, useState } from 'react';
import { AlertCircle, Laptop, LogOut, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';

export interface ActiveAuthSessionItem {
  id: string;
  createdAt: string | null;
  lastActiveAt: string | null;
  ip: string | null;
  userAgent: string | null;
  aal: string | null;
  current: boolean;
}

function summarizeUserAgent(ua: string | null): string {
  if (!ua || !ua.trim()) return 'Signed-in browser or device';
  const trimmed = ua.trim();
  const browser =
    /Edg\//i.test(trimmed) ? 'Edge'
    : /Firefox\//i.test(trimmed) ? 'Firefox'
    : /Chrome\//i.test(trimmed) && !/Chromium/i.test(trimmed) ? 'Chrome'
    : /Safari\//i.test(trimmed) && !/Chrome\//i.test(trimmed) ? 'Safari'
    : null;
  const os =
    /Mac OS X|Macintosh/i.test(trimmed) ? 'macOS'
    : /Windows NT/i.test(trimmed) ? 'Windows'
    : /iPhone|iPad|iOS/i.test(trimmed) ? 'iOS'
    : /Android/i.test(trimmed) ? 'Android'
    : /Linux/i.test(trimmed) ? 'Linux'
    : null;
  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return os;
  return trimmed.slice(0, 80);
}

/**
 * Settings → Security → Active Sessions (`#945` / `S-28` / `S-47`).
 *
 * Lists every active device session from `GET /api/v1/auth/sessions`, highlights the
 * current browser (`This device`), allows revoking individual devices via
 * `POST /api/v1/auth/revoke-sessions` (`{ sessionId }`), and preserves global session revocation.
 */
export default function ActiveSessionsSection() {
  const titleId = useId();
  const uid = useAuthStore(s => s.user?.uid);
  const available = useAuthStore(s => Boolean(s.user && !s.user.isAnonymous && !s.isGuest));
  const [sessions, setSessions] = useState<ActiveAuthSessionItem[] | null>(null);
  const [loading, setLoading] = useState(() => Boolean(uid && available));
  const [error, setError] = useState('');
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  const fetchSessionList = useCallback(async (): Promise<ActiveAuthSessionItem[]> => {
    const res = await runCommand<{ sessions?: unknown }>({ path: '/api/v1/auth/sessions' });
    return Array.isArray(res?.sessions)
      ? res.sessions.filter(
          (item): item is ActiveAuthSessionItem =>
            Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'),
        )
      : [];
  }, []);

  const loadSessions = useCallback(async () => {
    if (!uid || !available) {
      setSessions(null);
      setError('');
      return;
    }
    setLoading(true);
    setError('');
    try {
      setSessions(await fetchSessionList());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Active sessions could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [uid, available, fetchSessionList]);

  useEffect(() => {
    if (!uid || !available) return;
    let cancelled = false;
    void fetchSessionList()
      .then(list => {
        if (!cancelled) {
          setSessions(list);
          setError('');
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Active sessions could not be loaded.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [uid, available, fetchSessionList]);

  const handleRevokeOne = async (session: ActiveAuthSessionItem): Promise<boolean> => {
    if (revokingId || revokingAll) return false;
    setRevokingId(session.id);
    setError('');
    try {
      await runCommand({
        path: '/api/v1/auth/revoke-sessions',
        method: 'POST',
        body: { sessionId: session.id },
      });
      setSessions(prev => (prev ? prev.filter(item => item.id !== session.id) : prev));
      toast.success(session.current ? 'Signed out this device.' : 'Signed out device session.');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not sign out that device.';
      setError(msg);
      toast.error(`Failed to sign out device: ${msg}`);
      return false;
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeAll = async (): Promise<boolean> => {
    if (revokingAll || revokingId) return false;
    setRevokingAll(true);
    setError('');
    try {
      await runCommand({ path: '/api/v1/auth/revoke-sessions', method: 'POST' });
      setSessions([]);
      toast.success('Sessions revoked. You will be signed out.');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to revoke sessions';
      setError(msg);
      toast.error('Failed to revoke sessions: ' + msg);
      return false;
    } finally {
      setRevokingAll(false);
    }
  };

  return (
    <section aria-labelledby={titleId} className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-xl space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 id={titleId} className="text-base font-black text-[var(--text)] uppercase tracking-tight">
            Active Sessions
          </h3>
          <p className="text-xs font-medium text-[var(--muted)] leading-relaxed max-w-xl">
            Review devices currently signed in to your account, sign out an unfamiliar device individually, or revoke all sessions globally.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {available && (
            <button
              type="button"
              disabled={loading || revokingAll}
              onClick={() => void loadSessions()}
              className="min-h-11 px-4 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-[10px] font-bold uppercase tracking-wider hover:bg-[var(--ink)] transition-all flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw aria-hidden="true" size={14} className={loading ? 'animate-spin' : ''} />
              Refresh devices
            </button>
          )}
          <button
            type="button"
            disabled={!available || revokingAll || Boolean(revokingId)}
            onClick={() => void handleRevokeAll()}
            className="min-h-11 px-5 py-3 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-[10px] font-bold uppercase tracking-wider hover:bg-[var(--ink)] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <AlertCircle aria-hidden="true" size={14} />
            REVOKE ALL SESSIONS
          </button>
        </div>
      </div>

      {!available ? (
        <p className="text-xs text-[var(--muted)]">Sign in to inspect and manage active devices.</p>
      ) : error ? (
        <p role="alert" className="text-xs text-rose-500">
          {error}
        </p>
      ) : loading && sessions === null ? (
        <p role="status" className="text-xs text-[var(--muted)]">
          Loading active sessions…
        </p>
      ) : sessions && sessions.length > 0 ? (
        <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)]" aria-label="Signed-in devices">
          {sessions.map(session => {
            const label = summarizeUserAgent(session.userAgent);
            const isBusy = revokingId === session.id;
            return (
              <li key={session.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-3 min-w-0">
                  <Laptop aria-hidden="true" size={16} className="text-[var(--brass)] mt-0.5 shrink-0" />
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[var(--text)] break-words">{label}</span>
                      {session.current && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">
                          This device
                        </span>
                      )}
                      {session.aal === 'aal2' && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)]">
                          2FA verified
                        </span>
                      )}
                    </div>
                    <div className="text-[var(--muted)] tabular-nums break-words">
                      {session.ip ? `IP ${session.ip}` : 'IP unavailable'}
                      {session.lastActiveAt ? ` · Last active ${new Date(session.lastActiveAt).toLocaleString()}` : ''}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isBusy || revokingAll}
                  aria-label={`Sign out ${label}${session.current ? ' (this device)' : ''}`}
                  onClick={() => void handleRevokeOne(session)}
                  className="min-h-11 px-3.5 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-[10px] font-bold uppercase tracking-wider hover:border-rose-500/40 hover:text-rose-500 transition-all flex items-center gap-1.5 disabled:opacity-50"
                >
                  <LogOut aria-hidden="true" size={13} />
                  {isBusy ? 'Signing out…' : 'Sign out'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-[var(--muted)]">No active server sessions listed for this account.</p>
      )}
    </section>
  );
}
