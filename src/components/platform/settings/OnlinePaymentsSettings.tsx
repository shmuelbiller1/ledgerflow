import React, { useCallback, useEffect, useId, useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { CreditCard } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { guestSession } from '../../../lib/db/guestDatabase';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { runNamedCommand } from '../../../lib/commandByName';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { ONLINE_PAYMENT_COUNTRIES } from '../../../lib/onlinePaymentCountries';
import { commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { onlinePayments } from '../../../locales/areas/online-payments';
import { useArea } from '../../../locales/useArea';
import type { ChartAccount } from '../../../types';

interface StripeConnection { id: string; provider: string; status: string; externalAccountId: string | null; metadata?: Record<string, string | number | boolean | null> }
interface Status { connection: StripeConnection | null; paymentsReady: boolean; canBePaidOnline: boolean }
type Answer = { connections?: StripeConnection[]; paymentsReady?: boolean; canBePaidOnline?: boolean };
type AccountField = 'payoutBankAccountId' | 'feeAccountId' | 'revenueAccountId';

const open = (a: ChartAccount) => !a.isArchived && a.isActive !== false;
const CHOICES: Record<AccountField, (a: ChartAccount) => boolean> = {
  payoutBankAccountId: a => open(a) && a.type === 'asset' && resolveAccountRole(a) === 'cash' && a.subtype !== 'payment_clearing' && !/stripe/i.test(a.name),
  feeAccountId: a => open(a) && a.type === 'expense',
  revenueAccountId: a => open(a) && (a.type === 'income' || (a.type as string) === 'revenue'),
};

const connectionOf = (answer: Answer): StripeConnection | null => (answer.connections ?? []).find(c => c.provider === 'stripe' && c.status !== 'disconnected') ?? null;

/** Where Stripe sends the person back to: this page (useUIStore reads `stripe`). */
const comeBack = (how: 'return' | 'refresh') => `${window.location.origin}/?stripe=${how}#settings`;

/** Settings → Get paid online (LB-04): connect the business's own Stripe account and choose where its money is recorded. */
export default function OnlinePaymentsSettings() {
  // another company is another page: nothing of the last one, nor a late answer about it, is shown for this one
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <CompanyPayments key={workspaceId} workspaceId={workspaceId} />;
}

function CompanyPayments({ workspaceId }: { workspaceId: string | null }) {
  const t = useArea(onlinePayments);
  const id = useId();
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  // whoever connects Stripe decides where the money goes; an accountant chooses the accounts it is recorded in
  const canConnect = role === 'owner';
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('accounts');
  const sample = guestSession();
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [country, setCountry] = useState('US');
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Partial<Record<AccountField, string>>>({});

  const load = useCallback(async (live: () => boolean = () => true) => {
    if (!workspaceId) return;
    try {
      const read = () => runCommand<Answer>({ path: `/api/v1/integrations?workspaceId=${encodeURIComponent(workspaceId)}` });
      let answer = await read();
      const connection = connectionOf(answer);
      // just back from Stripe: ask it what is ready now, its own notice can take a moment. Once: the address is cleaned
      const cameBack = new URLSearchParams(window.location.search).has('stripe');
      if (cameBack) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
      if (cameBack && connection && connection.status !== 'connected') {
        try {
          await runNamedCommand('integration.stripeconnectrefresh', { connectionId: connection.id }, { workspaceId });
          answer = await read();
        } catch (err) {
          // what is saved is still shown, with "Check again" beside it
          if (live()) toast.error(commandErrorMessage(err, uiLanguageNow()) || onlinePayments.t('loadFailed'));
        }
      }
      if (live()) { setStatus({ connection: connectionOf(answer), paymentsReady: answer.paymentsReady === true, canBePaidOnline: answer.canBePaidOnline === true }); setFailed(false); }
    } catch (err) {
      console.warn('[OnlinePayments] status not loaded:', err);
      if (live()) setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (sample || !canChange) return;
    let live = true;
    void Promise.resolve().then(() => load(() => live));
    return () => { live = false; };
  }, [load, sample, canChange]);

  const connection = status?.connection ?? null;
  const fees = accounts.filter(CHOICES.feeAccountId);
  // what is chosen here, else what the connection has, else the account that is meant for it
  const suggested: Partial<Record<AccountField, string>> = {
    feeAccountId: fees.find(a => /bank fee|merchant|processing|card fee/i.test(a.name))?.id,
    revenueAccountId: accounts.find(CHOICES.revenueAccountId)?.id,
  };
  const valueOf = (name: AccountField) => chosen[name] ?? (typeof connection?.metadata?.[name] === 'string' ? String(connection.metadata[name]) : '') ?? '';
  const shown = (name: AccountField) => valueOf(name) || (connection ? '' : suggested[name] ?? '');
  const picked = () => Object.fromEntries((Object.keys(CHOICES) as AccountField[]).map(name => [name, shown(name)]).filter(([, value]) => value));

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await action(); } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow()) || t('loadFailed')); } finally { setBusy(false); }
  };
  const goToStripe = () => run(async () => {
    const answer = await runNamedCommand<{ onboardingUrl: string }>('integration.stripeconnectstart',
      { returnUrl: comeBack('return'), refreshUrl: comeBack('refresh'), ...(connection ? {} : { country }), ...picked() }, { workspaceId: workspaceId! });
    window.location.assign(answer.onboardingUrl);
  });
  const check = () => run(async () => {
    await runNamedCommand('integration.stripeconnectrefresh', { connectionId: connection!.id }, { workspaceId: workspaceId! });
    await load();
    toast.success(t('checked'));
  });
  const save = () => run(async () => {
    const answer = await runNamedCommand<{ connection: StripeConnection }>('integration.stripeaccounts', { connectionId: connection!.id, ...picked() }, { workspaceId: workspaceId! });
    setStatus(now => (now ? { ...now, connection: answer.connection } : now));
    setChosen({});
    toast.success(t('saved'));
  });

  const accountField = (name: AccountField, label: string, help?: string) => (
    <div>
      <label htmlFor={`${id}-${name}`} className="micro-label">{label}</label>
      <select id={`${id}-${name}`} value={shown(name)} disabled={busy} onChange={e => setChosen(all => ({ ...all, [name]: e.target.value }))}
        aria-describedby={help ? `${id}-${name}-help` : undefined} className="input-field w-full min-h-11 px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]">
        {/* an account that is saved can be changed, not taken away: the money has to be recorded somewhere */}
        {!valueOf(name) && <option value="">{t('choose')}</option>}
        {accounts.filter(CHOICES[name]).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      {help && <p id={`${id}-${name}-help`} className="mt-1 text-xs text-[var(--muted)]">{help}</p>}
    </div>
  );

  const body = () => {
    if (sample) return <p className="text-sm text-[var(--muted)]">{t('sample')}</p>;
    if (!canChange) return <p className="text-sm text-[var(--muted)]">{t('ownersOnly')}</p>;
    if (failed) return <p role="alert" className="text-sm text-[var(--text)]">{t('loadFailed')} <button type="button" className="btn-tonal" disabled={busy} aria-busy={busy} onClick={() => run(async () => { setFailed(false); await load(); })}>{busy ? t('loading') : t('tryAgain')}</button></p>;
    if (!status) return <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>;
    if (!connection && !status.paymentsReady) return <p role="status" className="text-sm text-[var(--text)]">{t('notOpen')}</p>;
    if (!connection && !canConnect) return <p role="status" className="text-sm text-[var(--text)]">{t('ownerConnects')}</p>;
    const ready = status.canBePaidOnline;
    // Stripe is done with this account, and customers still cannot pay: the platform's key is off, or a second account is in the way
    const stripeDone = connection?.status === 'connected' && connection.metadata?.chargesEnabled === true;
    const names = new Intl.DisplayNames([uiLanguageNow()], { type: 'region' });
    return (
      <div className="space-y-4">
        {connection && <div role="status" className="space-y-1 text-sm">
          <p className={`font-semibold ${ready ? 'text-[var(--pos)]' : 'text-[var(--warn)]'}`}>
            {t(ready ? 'statusReady' : connection.status === 'reauth_required' ? 'statusAttention' : !stripeDone ? 'statusPending' : status.paymentsReady ? 'statusBlocked' : 'statusClosed')}
          </p>
          {ready && connection.metadata?.payoutsEnabled !== true && <p className="text-[var(--warn)]">{t('payoutsOff')}</p>}
          <p className="text-[var(--muted)]">{t('account')}: <bdi className="font-mono">{connection.externalAccountId}</bdi></p>
        </div>}
        <div className="grid gap-4 sm:grid-cols-2">
          {!connection && <div>
            <label htmlFor={`${id}-country`} className="micro-label">{t('country')}</label>
            <select id={`${id}-country`} value={country} disabled={busy} onChange={e => setCountry(e.target.value)} className="input-field w-full min-h-11 px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]">
              {[...ONLINE_PAYMENT_COUNTRIES].map(code => ({ code, name: names.of(code) ?? code })).sort((a, b) => a.name.localeCompare(b.name))
                .map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
            </select>
          </div>}
          {accountField('payoutBankAccountId', t('bank'), t('bankHelp'))}
          {accountField('feeAccountId', t('fee'), t('feeNote'))}
          {accountField('revenueAccountId', t('sales'), t('salesHelp'))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" onClick={() => void (connection ? save() : goToStripe())}
            disabled={busy || (connection ? Object.keys(chosen).length === 0 : (Object.keys(CHOICES) as AccountField[]).some(name => !shown(name)))} aria-busy={busy}>
            {busy ? t('working') : t(connection ? 'save' : 'connect')}
          </button>
          {connection && canConnect && (!stripeDone || connection.metadata?.payoutsEnabled !== true) && <button type="button" className="btn-tonal" onClick={() => void goToStripe()} disabled={busy} aria-busy={busy}>{busy ? t('working') : t('continue')}</button>}
          {connection && <button type="button" className="btn-tonal" onClick={() => void check()} disabled={busy} aria-busy={busy}>{busy ? t('checking') : t('check')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>}
        </div>
        {!connection && <p className="text-xs text-[var(--muted)]">{t('connectHelp')}</p>}
      </div>
    );
  };

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4">
      <div>
        <h2 id={`${id}-title`} className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><CreditCard className="w-5 h-5" aria-hidden="true" /> {t('title')}</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">{t('intro')}</p>
      </div>
      {body()}
    </section>
  );
}
