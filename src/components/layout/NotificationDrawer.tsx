import { runCommand } from '../../lib/runCommand';
import { useDialog } from '../../hooks/useDialog';
import React, { useEffect, useLayoutEffect, useRef, useState, useId } from 'react';
import { toast } from 'sonner';
import { Bell, CheckCheck, X, FileText, CreditCard, Landmark, Users, MailWarning, Settings2, ArrowRight, MessageCircleQuestion } from 'lucide-react';
import { fullMoment, howLongAgo } from '../../lib/monthTitle';
import { unreadCount, useNotificationStore } from '../../stores/useNotificationStore';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { loadNotificationPrefs, markNotificationsRead, saveNotificationPrefs } from '../../hooks/useNotificationFeed';
import { NOTIFICATION_TYPES, typesForRole, wantsNotification } from '../../lib/notifications';
import { EMAIL_MODE_LABEL, EMAIL_MODES, type NotificationEmailMode } from '../../lib/notificationEmail';
import type { NotificationPrefs } from '../../lib/notifications';
import { requestDraft } from '../../lib/draftToReview';
import { recordFromNotice } from '../../lib/watches';
import { groupNotificationsByType } from '../../lib/feedbackTriage';
import type { AppNotification } from '../../types';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

/**
 * The bell's panel: the signed-in person's notifications (live, from the server), mark read,
 * and "Choose notifications" to turn types off (S-19).
 */

function KindIcon({ kind }: { kind: string }) {
  const props = { size: 16, 'aria-hidden': true as const };
  if (kind.startsWith('payment')) return <CreditCard {...props} className="text-[var(--pos)]" />;
  if (kind.startsWith('bank')) return <Landmark {...props} className="text-[var(--neg)]" />;
  if (kind.startsWith('member')) return <Users {...props} className="text-[var(--brass-text)]" />;
  if (kind.startsWith('email')) return <MailWarning {...props} className="text-[var(--neg)]" />;
  if (kind.startsWith('query')) return <MessageCircleQuestion {...props} className="text-[var(--brass-text)]" />;
  return <FileText {...props} className="text-[var(--brass-text)]" />;
}

function Preferences({ onDone }: { onDone: () => void }) {
  const uid = useAuthStore(s => s.user?.uid) || '';
  const isGuest = useAuthStore(s => s.isGuest);
  return <PreferencesForUser key={JSON.stringify([uid, isGuest])} uid={uid} isGuest={isGuest} onDone={onDone} />;
}

function PreferencesForUser({ uid, isGuest, onDone }: { uid: string; isGuest: boolean; onDone: () => void }) {
  const t = useArea(layoutWords);
  const preferencesId = useId();
  const role = useCurrentRole();
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [saving, setSaving] = useState(false);
  // S-18: whether notices also come by email (kept by the server)
  const [mail, setMail] = useState<NotificationEmailMode | null>(null);
  const [mailLoaded, setMailLoaded] = useState<NotificationEmailMode | null>(null);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(false);
  const pending = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    let cancelled = false;
    if (!uid) return;
    loadNotificationPrefs(uid)
      .then(p => { if (!cancelled) setPrefs(p); })
      .catch(() => { if (!cancelled) setError(layoutWords.t('notificationDrawer.appNotificationChoicesCouldNot')); });
    if (!isGuest) void runCommand<{ mode?: string }>({ path: '/api/v1/account/notification-email' })
      .then(data => {
        if (!EMAIL_MODES.includes(data?.mode as NotificationEmailMode)) throw new Error(layoutWords.t('notificationDrawer.invalidEmailChoice'));
        if (!cancelled) { setMail(data.mode as NotificationEmailMode); setMailLoaded(data.mode as NotificationEmailMode); }
      })
      .catch(() => { if (!cancelled) setError(layoutWords.t('notificationDrawer.emailNotificationChoicesCouldNot')); });
    return () => { cancelled = true; };
  }, [uid, isGuest, attempt]);

  const stillCurrent = () => alive.current && useAuthStore.getState().user?.uid === uid && useAuthStore.getState().isGuest === isGuest;
  const save = async () => {
    if (!uid || !prefs || (!isGuest && (!mail || !mailLoaded)) || error || pending.current) return;
    pending.current = true;
    setSaving(true);
    setSaveError('');
    let savedInApp = false;
    try {
      await saveNotificationPrefs(uid, prefs);
      savedInApp = true;
      if (!stillCurrent()) return;
      if (!isGuest && mail && mail !== mailLoaded) {
        await runCommand({ path: '/api/v1/account/notification-email', method: 'PUT', body: { mode: mail } });
        if (!stillCurrent()) return;
        setMailLoaded(mail);
      }
      toast.success(t('notificationDrawer.notificationChoicesSaved'));
      onDone();
    } catch {
      if (stillCurrent()) {
        setSaveError(savedInApp ? t('notificationDrawer.appChoicesWereSavedBut') : t('notificationDrawer.couldNotConfirmYourChoices'));
      }
    } finally {
      pending.current = false;
      if (stillCurrent()) setSaving(false);
    }
  };

  const types = typesForRole(role);
  return (
    <div className="p-5 space-y-3">
      <p className="text-xs text-[var(--muted)]">{t('notificationDrawer.chooseWhatYoureToldAbout')}</p>
      {error && <p role="alert" className="text-xs text-[var(--neg)]">{error} <button type="button" className="min-h-11 underline" onClick={() => { setError(''); setPrefs(null); setMail(null); setMailLoaded(null); setAttempt(a => a + 1); }}>{t('notificationDrawer.retryLoadingChoices')}</button></p>}
      {saveError && <p role="alert" className="text-xs text-[var(--neg)]">{saveError}</p>}
      {prefs === null ? <p className="text-xs text-[var(--muted)]">{error ? t('notificationDrawer.appChoicesUnavailable') : t('mainViewSwitcher.loading')}</p> : (
        <ul className="space-y-2">
          {types.map(type => (
            <li key={type}>
              <label htmlFor={`${preferencesId}-${type}`} className="flex items-center gap-2 text-sm text-[var(--text)]">
                <input id={`${preferencesId}-${type}`} type="checkbox" checked={wantsNotification(prefs, type)}
                  onChange={e => setPrefs({ ...prefs, [type]: e.target.checked })} />
                {NOTIFICATION_TYPES[type].label}
              </label>
            </li>
          ))}
          {types.length === 0 && <li className="text-xs text-[var(--muted)]">{t('notificationDrawer.yourRoleDoesntReceiveNotifications')}</li>}
        </ul>
      )}
      {isGuest && <p className="text-xs text-[var(--muted)]">{t('notificationDrawer.emailNotificationChoicesUnavailableGuest')}</p>}
      {mail !== null && (
        <label htmlFor={`${preferencesId}-mail`} className="block text-sm text-[var(--text)]">
          <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('notificationDrawer.emailToo')}</span>
          <select id={`${preferencesId}-mail`} value={mail} onChange={e => setMail(e.target.value as NotificationEmailMode)}
            className="input-field w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]">
            {EMAIL_MODES.map(m => <option key={m} value={m}>{EMAIL_MODE_LABEL[m]}</option>)}
          </select>
        </label>
      )}
      <div className="flex gap-2">
        <button type="button" disabled={saving || !!error || prefs === null || (!isGuest && (mail === null || mailLoaded === null))} onClick={save}
          className="btn-primary">{t('notificationDrawer.save')}</button>
        <button type="button" onClick={onDone} className="btn-quiet border border-[var(--line)] text-[var(--text)]">{t('notificationDrawer.back')}</button>
      </div>
    </div>
  );
}

export default function NotificationDrawer() {
  const t = useArea(layoutWords);
  const notifications = useNotificationStore(s => s.notifications);
  const isDrawerOpen = useNotificationStore(s => s.isDrawerOpen);
  const setDrawerOpen = useNotificationStore(s => s.setDrawerOpen);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [groupedView, setGroupedView] = useState(false);
  const [choosing, setChoosing] = useState(false);

  const { dialogProps, titleId } = useDialog(() => setDrawerOpen(false), isDrawerOpen);

  if (!isDrawerOpen) return null;

  const unread = unreadCount(notifications);
  const shown = notifications.filter(n => filter === 'all' || !n.read);
  const groups = groupNotificationsByType(shown);

  const markRead = (ids: string[]) => {
    markNotificationsRead(ids).catch(() => toast.error(t('notificationDrawer.couldNotMarkAsRead')));
  };

  const open = (n: AppNotification) => {
    if (!n.read) markRead([n.id]);
    // BG-04: a watched record's notice opens the record itself
    const record = recordFromNotice(n.kind, n.recordId);
    if (record) {
      useUIStore.getState().openRecord(record);
      setDrawerOpen(false);
    } else if (n.linkTab) {
      if (n.kind === 'draft.ready' && n.recordId) requestDraft(n.workspaceId, n.uid, n.recordId);
      // An app asked to look at a document it handed in: its request is listed with the app, not among the drafts
      if (n.kind === 'draft.ready' && n.linkTab === 'settings') useUIStore.getState().goToPage({ tab: 'settings', sub: 'developer' });
      else setActiveTab(n.linkTab);
      setDrawerOpen(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 overflow-hidden">
      <button type="button" aria-label={t('notificationDrawer.closeNotifications')} onClick={() => setDrawerOpen(false)} className="absolute inset-0 bg-[var(--contrast-bg)]/40 cursor-default" />
      <div className="fixed inset-y-0 end-0 max-w-full flex ps-10">
        <div
          className="w-screen max-w-md bg-[var(--surface)] border-s border-[var(--line)] shadow-2xl flex flex-col text-[var(--text)]">
          <div className="p-5 border-b border-[var(--line)] flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Bell size={18} className="text-[var(--brass-text)]" aria-hidden="true" />
              <div>
                <h2 id={titleId} className="text-base font-bold">{choosing ? t('notificationDrawer.chooseNotifications') : t('header.notifications')}</h2>
                {!choosing && <p className="text-xs text-[var(--muted)]">{t('notificationDrawer.unread', { unread })}</p>}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {!choosing && unread > 0 && (
                <button type="button" onClick={() => markRead(notifications.filter(n => !n.read).map(n => n.id))}
                  className="btn-quiet px-2 text-xs font-semibold">
                  <CheckCheck size={15} aria-hidden="true" /> {t('notificationDrawer.markAllRead')}
                </button>
              )}
              {!choosing && (
                <button type="button" onClick={() => setChoosing(true)} className="btn-quiet btn-icon" aria-label={t('notificationDrawer.chooseNotifications')}>
                  <Settings2 size={16} aria-hidden="true" />
                </button>
              )}
              <button type="button" onClick={() => setDrawerOpen(false)} className="btn-quiet btn-icon" aria-label={t('notificationDrawer.close')}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          {choosing ? <Preferences onDone={() => setChoosing(false)} /> : (
            <>
              <div className="px-5 py-2.5 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2" role="group" aria-label={t('notificationDrawer.show')}>
                <div className="flex items-center gap-2">
                  {(['all', 'unread'] as const).map(f => (
                    <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
                      className={`option-state px-3 py-1 min-h-11 text-xs font-medium rounded-lg border border-transparent ${filter === f ? '' : 'text-[var(--muted)]'}`}>
                      {f === 'all' ? t('notificationDrawer.all', { count: notifications.length }) : t('notificationDrawer.unread2', { unread })}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  aria-pressed={groupedView}
                  onClick={() => setGroupedView(prev => !prev)}
                                    className={`option-state px-3 py-1 min-h-11 text-xs font-medium rounded-lg border border-transparent ${groupedView ? '' : 'text-[var(--muted)]'}`}>
                  {t('notificationDrawer.groupType')}
                </button>
              </div>
              <ul className="flex-1 overflow-y-auto p-4 space-y-2.5">
                {shown.length === 0 ? (
                  <li className="p-12 text-center text-[var(--muted)]">
                    <Bell size={32} className="mx-auto mb-2" aria-hidden="true" />
                    <p className="text-xs font-semibold">{filter === 'unread' ? t('notificationDrawer.nothingUnread') : t('notificationDrawer.noNotificationsYetPaymentsOverdue')}</p>
                  </li>
                ) : groupedView ? groups.map(group => (
                  <li key={group.key} className="space-y-2">
                    <div className="flex items-center justify-between px-1 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
                      <span>{group.label}</span>
                      <span className="tabular-nums">{group.items.length}</span>
                    </div>
                    <div className="space-y-2">
                      {group.items.map(n => (
                        <button key={n.id} type="button" onClick={() => open(n)}
                          className={`w-full text-start p-4 rounded-xl border transition-colors ${n.read ? 'border-[var(--line)] opacity-80' : 'border-[var(--brass)] bg-[var(--brass-soft)]'}`}>
                          <div className="flex items-start gap-3">
                            <span className="p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] shrink-0"><KindIcon kind={n.kind} /></span>
                            <span className="flex-1 min-w-0">
                              <span className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold truncate">{serverAnswer(n.title)}</span>
                                {!n.read && <span className="w-2 h-2 rounded-full bg-[var(--brass)] shrink-0" aria-label={t('notificationDrawer.unread3')} />}
                              </span>
                              <span className="block text-xs text-[var(--muted)] mt-1 leading-relaxed">{serverAnswer(n.message)}</span>
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </li>
                )) : shown.map(n => (
                  <li key={n.id}>
                    <button type="button" onClick={() => open(n)}
                      className={`w-full text-start p-4 rounded-xl border transition-colors ${n.read ? 'border-[var(--line)] opacity-80' : 'border-[var(--brass)] bg-[var(--brass-soft)]'}`}>
                      <div className="flex items-start gap-3">
                        <span className="p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] shrink-0"><KindIcon kind={n.kind} /></span>
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold truncate">{serverAnswer(n.title)}</span>
                            {!n.read && <span className="w-2 h-2 rounded-full bg-[var(--brass)] shrink-0" aria-label={t('notificationDrawer.unread3')} />}
                          </span>
                          <span className="block text-xs text-[var(--muted)] mt-1 leading-relaxed">{serverAnswer(n.message)}</span>
                          <span className="mt-2 flex items-center justify-between text-xs text-[var(--muted)]">
                            <time dateTime={n.createdAt} title={fullMoment(new Date(n.createdAt))}>{howLongAgo(new Date(n.createdAt))}</time>
                            {n.linkTab && <span className="font-bold flex items-center gap-0.5">{t('notificationDrawer.view')} <ArrowRight size={10} aria-hidden="true" className="rtl:rotate-180" /></span>}
                          </span>
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
