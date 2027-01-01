import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Pause, Play, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { BRAND } from '../../config/brand';
import { copyText } from '../../lib/clipboard';
import { commandErrorMessage, runCommand } from '../../lib/runCommand';
import { workspaceScope } from '../../lib/serverAction';
import { cn } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import InlineEdit from '../ui/InlineEdit';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { stateWord } from '../../lib/stateWord';
import { workspaceRole } from '../../areas/platform/domain/workspaceMembership';

async function invokeWebhookCommand<T>(
  command: string,
  workspaceId: string,
  input: Record<string, unknown>,
): Promise<T> {
  const envelope = await runCommand<{ ok?: boolean; data?: T }>({
    path: `/api/v1/commands/${command}`,
    method: 'POST',
    body: {
      workspaceId,
      input,
    },
  });
  return (envelope?.data ?? envelope) as T;
}

export type WebhookEventChoice =
  | '*'
  | 'invoice.posted'
  | 'invoice.updated'
  | 'bill.posted'
  | 'payment.received'
  | 'payment.made'
  | 'payment.applied'
  | 'payment.voided'
  | 'payment.refunded'
  | 'payment.deposited'
  | 'journal.posted'
  | 'period.closed'
  | 'reconciliation.completed'
  | 'payroll.posted'
  | (string & {});

const SELECTABLE_WEBHOOK_EVENT_IDS = [
  'invoice.posted', 'invoice.updated', 'bill.posted',
  'payment.received', 'payment.made', 'payment.applied', 'payment.voided', 'payment.refunded', 'payment.deposited',
  'journal.posted', 'period.closed', 'reconciliation.completed', 'payroll.posted',
] as const;

const COMMON_WEBHOOK_EVENTS: ReadonlyArray<{ id: WebhookEventChoice; label: string }> = [
  { id: '*', get label() { return apiHubWords.t('apiHubWebhooks.allEvents'); } },
  ...SELECTABLE_WEBHOOK_EVENT_IDS.map(id => ({ id, label: id })),
];

export interface ClientWebhookSubscription {
  id: string;
  workspaceId: string;
  url: string;
  description: string;
  events: WebhookEventChoice[];
  enabled: boolean;
  secretLastFour: string;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
  lastDeliveredAt?: string | null;
  lastFailureReason?: string | null;
}

export interface ClientWebhookDelivery {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  url: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  httpStatus: number | null;
  durationMs: number | null;
  responseSnippet: string | null;
  lastError: string | null;
  createdAt: string;
}

interface OutboxCounts {
  pending: number;
  retry: number;
  deadLetter: number;
}

export function ApiHubWebhooks({ workspaceId }: { workspaceId: string | null }) {
  const t = useArea(apiHubWords);
  const workspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    workspaceIdRef.current = workspaceId;
    return () => {
      workspaceIdRef.current = null;
    };
  }, [workspaceId]);

  const authUserUid = useAuthStore(s => s.user?.uid);
  const matchedWorkspace = useAuthStore(s => (workspaceId ? s.workspaces.find(w => w.id === workspaceId) : undefined));
  const canEditWebhook = Boolean(
    workspaceId && (
      !matchedWorkspace
      || (authUserUid && workspaceRole(matchedWorkspace, authUserUid) === 'owner')
    ),
  );

  const pendingKeysRef = useRef<Set<string>>(new Set());
  const [trackedWorkspaceId, setTrackedWorkspaceId] = useState(workspaceId);
  const [subscriptions, setSubscriptions] = useState<ClientWebhookSubscription[]>([]);
  const [deliveries, setDeliveries] = useState<ClientWebhookDelivery[]>([]);
  const [outboxCounts, setOutboxCounts] = useState<OutboxCounts>({ pending: 0, retry: 0, deadLetter: 0 });
  const [isLoading, setIsLoading] = useState(false);
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<WebhookEventChoice[]>(['invoice.posted', 'payment.received']);
  const [pendingActionIds, setPendingActionIds] = useState<string[]>([]);
  const [armedConfirmKey, setArmedConfirmKey] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Immediately wipe all workspace-scoped state (including any one-time signing secret banner)
  // on the exact render where `workspaceId` changes so secrets or endpoints never bleed across workspaces.
  if (trackedWorkspaceId !== workspaceId) {
    setTrackedWorkspaceId(workspaceId);
    setSubscriptions([]);
    setDeliveries([]);
    setOutboxCounts({ pending: 0, retry: 0, deadLetter: 0 });
    setIsLoading(false);
    setUrl('');
    setDescription('');
    setSelectedEvents(['invoice.posted', 'payment.received']);
    setPendingActionIds([]);
    setArmedConfirmKey(null);
    setRevealedSecret(null);
    setCopiedSecret(false);
  }

  const loadWebhooks = useCallback(async (): Promise<boolean> => {
    if (!workspaceId) return false;
    const scope = workspaceScope(() => workspaceIdRef.current);
    setIsLoading(true);
    try {
      const data = await runCommand<{
        subscriptions?: ClientWebhookSubscription[];
        deliveries?: ClientWebhookDelivery[];
        outboxCounts?: OutboxCounts;
      }>({
        path: `/api/v1/webhooks?workspaceId=${encodeURIComponent(workspaceId)}`,
      });
      if (!scope.isCurrent()) return false;
      setSubscriptions(Array.isArray(data?.subscriptions) ? data.subscriptions : []);
      setDeliveries(Array.isArray(data?.deliveries) ? data.deliveries : []);
      if (data?.outboxCounts) setOutboxCounts(data.outboxCounts);
      return true;
    } catch (err) {
      if (scope.isCurrent()) toast.error(commandErrorMessage(err));
      return false;
    } finally {
      if (scope.isCurrent()) setIsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    let cancelled = false;
    if (!workspaceId) return;
    void runCommand<{
      subscriptions?: ClientWebhookSubscription[];
      deliveries?: ClientWebhookDelivery[];
      outboxCounts?: OutboxCounts;
    }>({
      path: `/api/v1/webhooks?workspaceId=${encodeURIComponent(workspaceId)}`,
    })
      .then(data => {
        if (cancelled) return;
        setSubscriptions(Array.isArray(data?.subscriptions) ? data.subscriptions : []);
        setDeliveries(Array.isArray(data?.deliveries) ? data.deliveries : []);
        if (data?.outboxCounts) setOutboxCounts(data.outboxCounts);
      })
      .catch(err => {
        if (!cancelled) toast.error(commandErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const toggleEvent = (choice: WebhookEventChoice) => {
    setSelectedEvents(prev => {
      if (choice === '*') return prev.includes('*') ? ['invoice.posted'] : ['*'];
      const withoutStar = prev.filter(item => item !== '*');
      if (withoutStar.includes(choice)) {
        return withoutStar.length > 1 ? withoutStar.filter(item => item !== choice) : withoutStar;
      }
      return [...withoutStar, choice];
    });
  };

  const isActionPending = (actionKey: string): boolean => pendingActionIds.includes(actionKey);

  const runPendingAction = async (
    actionKey: string,
    task: (scope: ReturnType<typeof workspaceScope>, activeWorkspaceId: string) => Promise<boolean>,
  ): Promise<boolean> => {
    if (!workspaceId || !canEditWebhook) return false;
    const fullKey = `${workspaceId}:${actionKey}`;
    if (pendingKeysRef.current.has(fullKey)) return false;
    const activeWorkspaceId = workspaceId;
    const scope = workspaceScope(() => workspaceIdRef.current);
    pendingKeysRef.current.add(fullKey);
    setPendingActionIds(prev => (prev.includes(actionKey) ? prev : [...prev, actionKey]));
    try {
      return await task(scope, activeWorkspaceId);
    } catch (err) {
      if (scope.isCurrent()) toast.error(commandErrorMessage(err));
      return false;
    } finally {
      pendingKeysRef.current.delete(fullKey);
      if (scope.isCurrent()) {
        setPendingActionIds(prev => prev.filter(id => id !== actionKey));
      }
    }
  };

  const handleCreate = async (e: React.FormEvent): Promise<boolean> => {
    e.preventDefault();
    if (!url.trim() || selectedEvents.length === 0) return false;
    return runPendingAction('create', async (scope, activeWorkspaceId) => {
      const res = await invokeWebhookCommand<{ subscription: ClientWebhookSubscription; signingSecret?: string }>(
        'webhook.create',
        activeWorkspaceId,
        {
          url: url.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          events: selectedEvents,
        },
      );
      if (!scope.isCurrent()) return false;
      if (res.signingSecret) {
        setRevealedSecret(res.signingSecret);
        setCopiedSecret(false);
      }
      setUrl('');
      setDescription('');
      toast.success(t('apiHubWebhooks.webhookEndpointRegistered'));
      await loadWebhooks();
      return true;
    });
  };

  const handleUpdateMetadata = async (
    sub: ClientWebhookSubscription,
    patch: { url?: string; description?: string },
  ): Promise<ClientWebhookSubscription> => {
    if (!workspaceId || !canEditWebhook) {
      throw new Error(t('apiHubWebhooks.onlyWorkspaceOwnersCanUpdate'));
    }
    const fullKey = `${workspaceId}:${sub.id}`;
    if (pendingKeysRef.current.has(fullKey)) {
      throw new Error(t('apiHubWebhooks.waitCurrentEndpointActionFinish'));
    }
    const activeWorkspaceId = workspaceId;
    const scope = workspaceScope(() => workspaceIdRef.current);
    pendingKeysRef.current.add(fullKey);
    setPendingActionIds(prev => (prev.includes(sub.id) ? prev : [...prev, sub.id]));
    try {
      let res: { subscription: ClientWebhookSubscription };
      try {
        res = await invokeWebhookCommand<{ subscription: ClientWebhookSubscription }>(
          'webhook.update',
          activeWorkspaceId,
          { subscriptionId: sub.id, ...patch },
        );
      } catch (err) {
        throw new Error(commandErrorMessage(err), { cause: err });
      }
      if (scope.isCurrent()) {
        if (res?.subscription) {
          setSubscriptions(prev => prev.map(item => (item.id === sub.id ? res.subscription : item)));
        }
        toast.success(t('apiHubWebhooks.webhookEndpointUpdated'));
        await loadWebhooks();
      }
      return res.subscription;
    } finally {
      pendingKeysRef.current.delete(fullKey);
      if (scope.isCurrent()) {
        setPendingActionIds(prev => prev.filter(id => id !== sub.id));
      }
    }
  };

  const handleToggleEnabled = async (sub: ClientWebhookSubscription): Promise<boolean> =>
    runPendingAction(sub.id, async (scope, activeWorkspaceId) => {
      await invokeWebhookCommand('webhook.update', activeWorkspaceId, {
        subscriptionId: sub.id,
        enabled: !sub.enabled,
      });
      if (!scope.isCurrent()) return false;
      toast.success(sub.enabled ? t('apiHubWebhooks.webhookPaused') : t('apiHubWebhooks.webhookResumed'));
      await loadWebhooks();
      return true;
    });

  const handleTestPing = async (sub: ClientWebhookSubscription): Promise<boolean> =>
    runPendingAction(sub.id, async (scope, activeWorkspaceId) => {
      const res = await invokeWebhookCommand<{ ping?: { delivered: boolean; httpStatus: number | null; durationMs: number; error: string | null } }>(
        'webhook.test',
        activeWorkspaceId,
        { id: sub.id },
      );
      if (!scope.isCurrent()) return false;
      if (res.ping?.delivered) {
        toast.success(t('apiHubWebhooks.testPingDeliveredHttpMs', { httpStatus: res.ping.httpStatus ?? 200, durationMs: res.ping.durationMs }));
      } else {
        toast.error(t('apiHubWebhooks.testPingFailed', { error: res.ping?.error ?? t('apiHubWebhooks.no2xxResponse') }));
      }
      await loadWebhooks();
      return Boolean(res.ping?.delivered);
    });

  const handleRotateSecret = async (sub: ClientWebhookSubscription): Promise<boolean> => {
    if (!workspaceId || !canEditWebhook || pendingKeysRef.current.has(`${workspaceId}:${sub.id}`)) return false;
    const confirmKey = `rotate:${sub.id}`;
    if (armedConfirmKey !== confirmKey) {
      setArmedConfirmKey(confirmKey);
      toast.info(t('apiHubWebhooks.clickRotateSecretAgainConfirm'));
      return false;
    }
    setArmedConfirmKey(null);
    return runPendingAction(sub.id, async (scope, activeWorkspaceId) => {
      const res = await invokeWebhookCommand<{ signingSecret?: string }>(
        'webhook.rotatesecret',
        activeWorkspaceId,
        { id: sub.id },
      );
      if (!scope.isCurrent()) return false;
      if (res.signingSecret) {
        setRevealedSecret(res.signingSecret);
        setCopiedSecret(false);
      }
      toast.success(t('apiHubWebhooks.signingSecretRotated'));
      await loadWebhooks();
      return true;
    });
  };

  const handleDelete = async (sub: ClientWebhookSubscription): Promise<boolean> => {
    if (!workspaceId || !canEditWebhook || pendingKeysRef.current.has(`${workspaceId}:${sub.id}`)) return false;
    const confirmKey = `delete:${sub.id}`;
    if (armedConfirmKey !== confirmKey) {
      setArmedConfirmKey(confirmKey);
      toast.info(t('apiHubWebhooks.clickDeleteAgainPermanentlyRemove'));
      return false;
    }
    setArmedConfirmKey(null);
    return runPendingAction(sub.id, async (scope, activeWorkspaceId) => {
      await invokeWebhookCommand('webhook.delete', activeWorkspaceId, { id: sub.id });
      if (!scope.isCurrent()) return false;
      toast.success(t('apiHubWebhooks.webhookDeleted'));
      await loadWebhooks();
      return true;
    });
  };

  const handleReplay = async (eventId?: string): Promise<boolean> => {
    const actionKey = eventId ? `event:${eventId}` : 'sweep';
    return runPendingAction(actionKey, async (scope, activeWorkspaceId) => {
      await invokeWebhookCommand('webhook.replay', activeWorkspaceId, eventId ? { eventId } : {});
      if (!scope.isCurrent()) return false;
      toast.success(eventId ? t('apiHubWebhooks.requeuedEvent', { eventId }) : t('apiHubWebhooks.sweptPendingWebhookRetries'));
      await loadWebhooks();
      return true;
    });
  };

  const handleCopySecret = async (): Promise<boolean> => {
    if (!revealedSecret) return false;
    const scope = workspaceScope(() => workspaceIdRef.current);
    const ok = await copyText(revealedSecret);
    if (!scope.isCurrent()) return false;
    if (ok) {
      setCopiedSecret(true);
      toast.success(t('apiHubWebhooks.signingSecretCopied'));
    }
    return ok;
  };

  const urlSuggestions = Array.from(new Set(subscriptions.map(sub => sub.url).filter(Boolean)));
  const descriptionSuggestions = Array.from(new Set(subscriptions.map(sub => sub.description).filter(Boolean)));
  const isCreating = isActionPending('create');
  const isSweeping = isActionPending('sweep');

  return (
    <div className="space-y-6">
      {revealedSecret && (
        <div
          role="region"
          aria-label={t('apiHubWebhooks.newWebhookSigningSecret')}
          className="ledger-card p-5 border-[var(--warn-line)]/40 bg-[var(--warn)]/5 space-y-3"
        >
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-[var(--warn)]">
                {t('apiHubWebhooks.copySigningSecretNowShown')}
              </h3>
              <p className="text-xs text-[var(--muted)] mt-0.5">
                {fillNodes(t('apiHubWebhooks.verifyIncomingPayloadsHmacSha256'), { value: <code className="font-mono">{t('apiHubWebhooks.xSignature', { name: BRAND.name })}</code> })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRevealedSecret(null)}
              className="text-xs font-bold text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
            >
              {t('apiHubIntegrations.dismiss')}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 bg-[var(--ink)] border border-[var(--line)] px-3 py-2 rounded-lg text-xs font-mono select-all overflow-x-auto">
              {revealedSecret}
            </code>
            <button
              type="button"
              onClick={handleCopySecret}
              className="btn-tonal px-3 py-2 text-xs font-bold flex items-center gap-1.5 shrink-0"
            >
              {copiedSecret ? <Check size={14} /> : <Copy size={14} />}
              {copiedSecret ? t('apiHubKeys.copied') : t('apiHubWebhooks.copy')}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={handleCreate} className="ledger-card p-6 space-y-4 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[var(--text)] flex items-center gap-2">
              <Webhook size={16} />
              {t('apiHubWebhooks.registerOutboundWebhook')}
            </h2>
            <span className="text-xs font-black uppercase tracking-wider text-[var(--muted)]">
              {t('apiHubWebhooks.httpsSsrfGuarded')}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="webhook-target-url" className="block text-xs font-bold text-[var(--muted)] mb-1">
                {t('apiHubWebhooks.destinationUrlHttps')}
              </label>
              <input
                id="webhook-target-url"
                type="url"
                required
                disabled={!canEditWebhook}
                list={urlSuggestions.length ? 'webhook-url-suggestions' : undefined}
                placeholder="https://hooks.example.com/events"
                value={url}
                onChange={e => setUrl(e.target.value)}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text)]"
              />
              {urlSuggestions.length > 0 && (
                <datalist id="webhook-url-suggestions">
                  {urlSuggestions.map(candidate => (
                    <option key={candidate} value={candidate} />
                  ))}
                </datalist>
              )}
            </div>
            <div>
              <label htmlFor="webhook-description" className="block text-xs font-bold text-[var(--muted)] mb-1">
                {t('apiHubWebhooks.description')}
              </label>
              <input
                id="webhook-description"
                type="text"
                maxLength={240}
                disabled={!canEditWebhook}
                list={descriptionSuggestions.length ? 'webhook-description-suggestions' : undefined}
                placeholder={t('apiHubWebhooks.erpCrmSlackBridge')}
                value={description}
                onChange={e => setDescription(e.target.value)}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-lg px-3 py-2 text-xs text-[var(--text)]"
              />
              {descriptionSuggestions.length > 0 && (
                <datalist id="webhook-description-suggestions">
                  {descriptionSuggestions.map(candidate => (
                    <option key={candidate} value={candidate} />
                  ))}
                </datalist>
              )}
            </div>
          </div>

          <div>
            <span className="block text-xs font-bold text-[var(--muted)] mb-2">{t('apiHubWebhooks.subscribedDomainEvents')}</span>
            <div className="flex flex-wrap gap-1.5">
              {COMMON_WEBHOOK_EVENTS.map(ev => {
                const active = selectedEvents.includes(ev.id);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => toggleEvent(ev.id)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-mono border transition-all cursor-pointer',
                      active
                        ? 'bg-[var(--surface)] border-[var(--text)] text-[var(--text)] font-bold'
                        : 'bg-[var(--ink)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]',
                    )}
                  >
                    {ev.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={isCreating || !canEditWebhook || !url.trim()}
              className="btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              <Plus size={14} />
              {isCreating ? t('apiHubWebhooks.registering') : t('apiHubWebhooks.createEndpoint')}
            </button>
          </div>
        </form>

        <div className="ledger-card p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text)]">{t('apiHubWebhooks.outboxQueueHealth')}</h3>
              <button
                type="button"
                onClick={() => void loadWebhooks()}
                disabled={isLoading}
                aria-label={t('apiHubWebhooks.refreshWebhooks')}
                className="p-1.5 rounded-md border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                <RefreshCw size={13} className={cn(isLoading && 'animate-spin')} />
              </button>
            </div>
            <p className="text-xs text-[var(--muted)]">
              {t('apiHubWebhooks.eventsStageInsideSameDatabase')}
            </p>
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div className="bg-[var(--ink)] border border-[var(--line)] rounded-lg p-2.5 text-center">
                <div className="text-base font-black text-[var(--text)]">{outboxCounts.pending}</div>
                <div className="text-xs uppercase font-bold text-[var(--muted)]">{t('apiHubWebhooks.pending')}</div>
              </div>
              <div className="bg-[var(--ink)] border border-[var(--line)] rounded-lg p-2.5 text-center">
                <div className="text-base font-black text-[var(--warn)]">{outboxCounts.retry}</div>
                <div className="text-xs uppercase font-bold text-[var(--muted)]">{t('apiHubWebhooks.retrying')}</div>
              </div>
              <div className="bg-[var(--ink)] border border-[var(--line)] rounded-lg p-2.5 text-center">
                <div className="text-base font-black text-[var(--neg)]">{outboxCounts.deadLetter}</div>
                <div className="text-xs uppercase font-bold text-[var(--muted)]">Dead-Letter</div>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={isSweeping || !canEditWebhook}
            onClick={() => void handleReplay()}
            className="btn-tonal w-full py-2 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            <RotateCcw size={13} />
            {isSweeping ? t('apiHubWebhooks.sweeping') : t('apiHubWebhooks.sweepPendingRetries')}
          </button>
        </div>
      </div>

      <div className="ledger-card p-6 space-y-4">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('apiHubWebhooks.configuredEndpoints', { count: subscriptions.length })}</h3>
        {subscriptions.length === 0 ? (
          <p className="text-xs text-[var(--muted)] py-4">
            {t('apiHubWebhooks.noOutboundWebhookEndpointsRegistered')}
          </p>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {subscriptions.map(sub => {
              const busy = isActionPending(sub.id);
              return (
                <div key={sub.id} className="py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded text-xs font-black uppercase tracking-wider',
                          sub.enabled ? 'bg-[var(--pos)]/15 text-[var(--pos)]' : 'bg-[var(--muted)]/15 text-[var(--muted)]',
                        )}
                      >
                        {sub.enabled ? t('apiHubWebhooks.enabled') : t('apiHubWebhooks.paused')}
                      </span>
                      <InlineEdit
                        value={sub.url}
                        label={t('apiHubWebhooks.webhookUrl', { description: sub.description || sub.id })}
                        canEdit={canEditWebhook}
                        suggestions={urlSuggestions.filter(candidate => candidate !== sub.url)}
                        validate={next => {
                          const trimmed = String(next).trim();
                          if (!trimmed) return t('apiHubWebhooks.enterHttpsDestinationUrl');
                          try {
                            const parsed = new URL(trimmed);
                            return parsed.protocol === 'https:' ? null : t('apiHubWebhooks.webhookUrlMustStartHttps');
                          } catch {
                            return t('apiHubWebhooks.enterValidHttpsDestinationUrl');
                          }
                        }}
                        onSave={next => handleUpdateMetadata(sub, { url: String(next).trim() })}
                        display={<code className="text-xs font-mono font-bold text-[var(--text)] break-all">{sub.url}</code>}
                        inputClassName="font-mono text-xs"
                      />
                      <span className="text-xs font-mono text-[var(--muted)]">
                        {t('apiHubWebhooks.secret')}{sub.secretLastFour}
                      </span>
                    </div>
                    {(canEditWebhook || Boolean(sub.description)) && (
                      <div className="text-xs text-[var(--muted)]">
                        <InlineEdit
                          value={sub.description}
                          label={t('apiHubWebhooks.webhookDescription', { url: sub.url })}
                          placeholder={t('apiHubWebhooks.addDescription')}
                          canEdit={canEditWebhook}
                          suggestions={descriptionSuggestions.filter(candidate => candidate !== sub.description)}
                          validate={next => (String(next).trim().length > 240 ? t('apiHubWebhooks.descriptionMustBe240Characters') : null)}
                          onSave={next => handleUpdateMetadata(sub, { description: String(next).trim() })}
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {sub.events.map(ev => (
                        <span key={ev} className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--ink)] border border-[var(--line)] text-[var(--muted)]">
                          {ev}
                        </span>
                      ))}
                      {sub.consecutiveFailures > 0 && (
                        <span className="text-xs font-bold text-[var(--neg)] ml-1">
                          {sub.consecutiveFailures === 1 ? t('apiHubWebhooks.1ConsecutiveFailure') : t('apiHubWebhooks.consecutiveFailures', { consecutiveFailures: sub.consecutiveFailures })}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    <button
                      type="button"
                      disabled={busy || !canEditWebhook}
                      onClick={() => void handleTestPing(sub)}
                      className="btn-tonal px-2.5 py-1.5 text-xs font-bold flex items-center gap-1"
                    >
                      <Send size={12} />
                      {t('apiHubWebhooks.testPing')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canEditWebhook}
                      onClick={() => void handleToggleEnabled(sub)}
                      className="btn-tonal px-2.5 py-1.5 text-xs font-bold flex items-center gap-1"
                    >
                      {sub.enabled ? <Pause size={12} /> : <Play size={12} />}
                      {sub.enabled ? t('apiHubWebhooks.pause') : t('apiHubWebhooks.resume')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canEditWebhook}
                      onClick={() => void handleRotateSecret(sub)}
                      className="btn-tonal px-2.5 py-1.5 text-xs font-bold flex items-center gap-1"
                    >
                      <KeyRound size={12} />
                      {t('apiHubWebhooks.rotateSecret')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canEditWebhook}
                      onClick={() => void handleDelete(sub)}
                      aria-label={t('apiHubWebhooks.deleteWebhook', { url: sub.url })}
                      className="btn-tonal px-2.5 py-1.5 text-xs font-bold text-[var(--neg)] flex items-center gap-1"
                    >
                      <Trash2 size={12} />
                      {t('apiHubWebhooks.delete')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="ledger-card p-6 space-y-4">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('apiHubWebhooks.recentDeliveryAttempts', { count: deliveries.length })}</h3>
        {deliveries.length === 0 ? (
          <p className="text-xs text-[var(--muted)] py-3">
            {t('apiHubWebhooks.noWebhookDeliveriesRecordedYet')}
          </p>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {deliveries.map(d => (
              <div key={d.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded text-xs font-black uppercase',
                      d.status === 'succeeded'
                        ? 'bg-[var(--pos)]/15 text-[var(--pos)]'
                        : d.status === 'failed'
                          ? 'bg-[var(--neg)]/15 text-[var(--neg)]'
                          : 'bg-[var(--warn)]/15 text-[var(--warn)]',
                    )}
                  >
                    {stateWord(d.status)}
                  </span>
                  <span className="font-mono font-bold text-[var(--text)]">{d.eventType}</span>
                  <span className="font-mono text-[var(--muted)]">{d.httpStatus !== null ? t('apiHubWebhooks.http', { httpStatus: d.httpStatus }) : '—'}</span>
                  <span className="font-mono text-[var(--muted)]">{d.durationMs !== null ? t('apiHubWebhooks.ms', { durationMs: d.durationMs }) : '—'}</span>
                  <span className="text-[var(--muted)] max-w-xs truncate">
                    {d.lastError || d.responseSnippet || d.eventId}
                  </span>
                </div>
                <div className="shrink-0">
                  {d.status === 'failed' && !d.eventId.startsWith('evt_ping_') && (
                    <button
                      type="button"
                      disabled={isActionPending(`event:${d.eventId}`) || !canEditWebhook}
                      onClick={() => void handleReplay(d.eventId)}
                      className="btn-tonal px-2 py-1 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <RotateCcw size={11} />
                      {t('apiHubWebhooks.replay')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
