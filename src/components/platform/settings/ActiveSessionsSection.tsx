import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Laptop, LogOut, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { screenLocale } from '../../../lib/monthTitle';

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
  if (!ua || !ua.trim()) return settingsAccessWords.t('activeSessionsSection.signedBrowserDevice');
  const trimmed = ua.trim();
  const browser =
    /Edg\//i.test(trimmed) ? 'Edge'
    : /Firefox\//i.test(trimmed) ? 'Firefox'
    : /Chrome\//i.test(trimmed) && !/Chromium/i.test(trimmed) ? 'Chrome'
    : /Safari\//i.test(trimmed) && !/Chrome\//i.test(trimmed) ? 'Safari'
    : null;
  const os =
    /iPhone|iPad|iPod|iOS/i.test(trimmed) ? 'iOS'
    : /Mac OS X|Macintosh/i.test(trimmed) ? 'macOS'
    : /Windows NT/i.test(trimmed) ? 'Windows'
    : /Android/i.test(trimmed) ? 'Android'
    : /Linux/i.test(trimmed) ? 'Linux'
    : null;
  if (browser && os) return settingsAccessWords.t('activeSessionsSection.on', { browser, os });
  if (browser) return browser;
  if (os) return os;
  return trimmed.slice(0, 80);
}

/**
 * Settings → Security → Active Sessions (`#945` / `S-28` / `S-47`).
 *
 * Keyed by `[uid, currentWorkspaceId, available]` so switching accounts or signing out
 * immediately unmounts prior session state and prevents stale responses from leaking across users.
 */
export default function ActiveSessionsSection() {
  const uid = useAuthStore(s => s.user?.uid ?? null);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId ?? null);
  const available = useAuthStore(s => Boolean(s.user && !s.user.isAnonymous && !s.isGuest));
  return <ActiveSessionsPanel key={JSON.stringify([uid, workspaceId, available])} uid={uid} available={available} />;
}

function ActiveSessionsPanel({ uid, available }: { uid: string | null; available: boolean }) {
  const t = useArea(settingsAccessWords);
  const titleId = useId();
  const [sessions, setSessions] = useState<ActiveAuthSessionItem[] | null>(null);
  const [loading, setLoading] = useState(() => Boolean(uid && available));
  const [error, setError] = useState('');
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const generationRef = useRef(0);

  const isCurrentAccount = useCallback(
    (gen: number) =>
      generationRef.current === gen &&
      (useAuthStore.getState().user?.uid ?? null) === uid &&
      Boolean(useAuthStore.getState().user && !useAuthStore.getState().user?.isAnonymous && !useAuthStore.getState().isGuest) === available,
    [uid, available],
  );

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
    const gen = ++generationRef.current;
    if (!uid || !available) {
      setSessions(null);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const list = await fetchSessionList();
      if (isCurrentAccount(gen)) {
        setSessions(list);
        setError('');
      }
    } catch (err) {
      if (isCurrentAccount(gen)) {
        setError(err instanceof Error ? err.message : settingsAccessWords.t('activeSessionsSection.activeSessionsCouldNotBe'));
      }
    } finally {
      if (isCurrentAccount(gen)) {
        setLoading(false);
      }
    }
  }, [uid, available, fetchSessionList, isCurrentAccount]);

  useEffect(() => {
    const gen = ++generationRef.current;
    if (!uid || !available) {
      return () => {
        generationRef.current = gen + 1;
      };
    }
    void fetchSessionList()
      .then(list => {
        if (isCurrentAccount(gen)) {
          setSessions(list);
          setError('');
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (isCurrentAccount(gen)) {
          setError(err instanceof Error ? err.message : settingsAccessWords.t('activeSessionsSection.activeSessionsCouldNotBe'));
          setLoading(false);
        }
      });
    return () => {
      generationRef.current = gen + 1;
    };
  }, [uid, available, fetchSessionList, isCurrentAccount]);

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
      generationRef.current += 1;
      setSessions(prev => (prev ? prev.filter(item => item.id !== session.id) : prev));
      toast.success(session.current ? t('activeSessionsSection.signedOutDevice') : t('activeSessionsSection.signedOutDeviceSession'));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('activeSessionsSection.couldNotSignOutDevice');
      setError(msg);
      toast.error(t('activeSessionsSection.failedSignOutDevice', { msg }));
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
      generationRef.current += 1;
      setSessions([]);
      toast.success(t('activeSessionsSection.sessionsRevokedYouWillBe'));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('activeSessionsSection.failedRevokeSessions');
      setError(msg);
      toast.error(t('activeSessionsSection.failedRevokeSessions2', { msg }));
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
            {t('activeSessionsSection.activeSessions')}
          </h3>
          <p className="text-xs font-medium text-[var(--muted)] leading-relaxed max-w-xl">
            {t('activeSessionsSection.reviewDevicesCurrentlySignedYour')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {available && (
            <button
              type="button"
              disabled={loading || revokingAll}
              onClick={() => void loadSessions()}
              className="min-h-11 px-4 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-[var(--ink)] transition-all flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw aria-hidden="true" size={14} className={loading ? 'animate-spin' : ''} />
              {t('activeSessionsSection.refreshDevices')}
            </button>
          )}
          <button
            type="button"
            disabled={!available || revokingAll || Boolean(revokingId)}
            onClick={() => void handleRevokeAll()}
            className="min-h-11 px-5 py-3 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-[var(--ink)] transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <AlertCircle aria-hidden="true" size={14} />
            {t('activeSessionsSection.revokeAllSessions')}
          </button>
        </div>
      </div>

      {!available ? (
        <p className="text-xs text-[var(--muted)]">{t('activeSessionsSection.signInspectManageActiveDevices')}</p>
      ) : error ? (
        <p role="alert" className="text-xs text-[var(--neg)]">
          {error}
        </p>
      ) : loading && sessions === null ? (
        <p role="status" className="text-xs text-[var(--muted)]">
          {t('activeSessionsSection.loadingActiveSessions')}
        </p>
      ) : sessions && sessions.length > 0 ? (
        <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)]" aria-label={t('activeSessionsSection.signedDevices')}>
          {sessions.map(session => {
            const label = summarizeUserAgent(session.userAgent);
            const isBusy = revokingId === session.id;
            return (
              <li key={session.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-3 min-w-0">
                  <Laptop aria-hidden="true" size={16} className="text-[var(--brass-text)] mt-0.5 shrink-0" />
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[var(--text)] break-words">{label}</span>
                      {session.current && (
                        <span className="px-2 py-0.5 rounded-md text-xs font-bold uppercase tracking-wider bg-[var(--pos)]/15 text-[var(--pos)] border border-[var(--pos)]/30/30">
                          {t('activeSessionsSection.device')}
                        </span>
                      )}
                      {session.aal === 'aal2' && (
                        <span className="px-2 py-0.5 rounded-md text-xs font-bold uppercase tracking-wider bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)]">
                          {t('activeSessionsSection.2faVerified')}
                        </span>
                      )}
                    </div>
                    <div className="text-[var(--muted)] tabular-nums break-words">
                      {session.ip ? t('activeSessionsSection.ip', { ip: session.ip }) : t('activeSessionsSection.ipUnavailable')}{session.lastActiveAt ? ` ${t('activeSessionsSection.lastActive', { value: new Date(session.lastActiveAt).toLocaleString(screenLocale()) })}` : ''}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isBusy || revokingAll}
                  aria-label={session.current ? t('activeSessionsSection.signOutDevice', { label }) : t('activeSessionsSection.signOut', { label })}
                  onClick={() => void handleRevokeOne(session)}
                  className="min-h-11 px-3.5 bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] rounded-xl text-xs font-bold uppercase tracking-wider hover:border-[var(--neg)]/30/40 hover:text-[var(--neg)] transition-all flex items-center gap-1.5 disabled:opacity-50"
                >
                  <LogOut aria-hidden="true" size={13} />
                  {isBusy ? t('activeSessionsSection.signingOut') : t('activeSessionsSection.signOut2')}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('activeSessionsSection.noActiveServerSessionsListed')}</p>
      )}
    </section>
  );
}
