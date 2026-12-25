/**
 * Outside-assistant OAuth consent page (#1470, items E03/E09).
 * A signed-in workspace owner approves one public OAuth client after discovery and dynamic
 * registration. The app can only read data and make drafts; approval never accepts, posts or pays.
 *
 * The app's name is its own claim (registration is open), so the page says so and shows the site the
 * person is sent back to. What the app asked for beyond reading is marked, never ticked in advance.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { runCommand } from '../lib/runCommand';
import { useAuthStore } from '../stores/useAuthStore';
import { useArea } from '../locales/useArea';
import { connectAppWords } from '../locales/areas/connect-app';
import { bookCurrencyFrom } from '../lib/bookCurrency';
import { MoneyInput } from './ui/MoneyInput';
import WorkKindChoices from './platform/settings/WorkKindChoices';
import {
  PARTNER_ALWAYS_OPERATIONS, PARTNER_GRANT_DEFAULT_DAYS, PARTNER_OPERATION_NAMES, PARTNER_TICKED_OPERATIONS, PARTNER_WORK_KINDS, offeredOperations,
  type PartnerOAuthClientMetadata, type PartnerOperation, type PartnerWorkKind,
} from '../lib/agentPartnerContract';

interface ClientInfoResponse { status: 'success'; client: PartnerOAuthClientMetadata }
interface AuthorizeResponse { status: 'success'; redirectUrl: string; grantId: string; codeExpiresAt: string }

const DAY_CHOICES = [7, PARTNER_GRANT_DEFAULT_DAYS, 90] as const;

/** The site the person goes back to; null for an app on this computer. */
function siteOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' ? url.host : null;
  } catch { return address; }
}

/** Tells the app the person said no (RFC 6749 section 4.1.2.1). Only used once the server knows the address. */
function refusalAddress(redirectUri: string, state?: string): string {
  const url = new URL(redirectUri);
  url.searchParams.set('error', 'access_denied');
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

export default function OAuthAuthorizePage() {
  const t = useArea(connectAppWords);
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const isGuest = useAuthStore(s => s.isGuest);
  const uid = useAuthStore(s => s.user?.uid);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const owned = useMemo(() => workspaces.filter(w => Boolean(uid) && (w.uid === uid || w.roles?.[uid!] === 'owner')), [workspaces, uid]);
  const clientId = query.get('client_id') || '';
  const redirectUri = query.get('redirect_uri') || '';
  const state = query.get('state') || undefined;
  const codeChallenge = query.get('code_challenge') || '';
  const challengeMethod = query.get('code_challenge_method') || 'S256';
  const responseType = query.get('response_type') || 'code';
  const asked = useMemo(() => new Set((query.get('scope') || '').split(/\s+/)), [query]);
  const [client, setClient] = useState<PartnerOAuthClientMetadata | null>(null);
  // An app that registered for less is only offered that: the server refuses the rest.
  const offered = useMemo(() => {
    const registered = (client?.scope ?? '').split(/\s+/);
    return offeredOperations(PARTNER_OPERATION_NAMES.filter(name => registered.includes(name)));
  }, [client]);
  const [picked, setPicked] = useState('');
  const [operations, setOperations] = useState<PartnerOperation[]>([...PARTNER_TICKED_OPERATIONS]);
  const [work, setWork] = useState<PartnerWorkKind[]>([...PARTNER_WORK_KINDS]);
  const [days, setDays] = useState<number>(PARTNER_GRANT_DEFAULT_DAYS);
  const [addSafe, setAddSafe] = useState(true);
  const [purpose, setPurpose] = useState('');
  const [typedName, setTypedName] = useState<string | null>(null);
  const name = typedName ?? client?.client_name ?? '';
  const [error, setError] = useState('');
  const [unknownApp, setUnknownApp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [redirectUrl, setRedirectUrl] = useState('');
  /** up to this amount the app records without asking; 0 = it always asks */
  const [aloneUpTo, setAloneUpTo] = useState(0);

  // The list of books can arrive after this page: fall back to the open one, then to the first.
  const workspaceId = [picked, currentWorkspaceId, owned[0]?.id].find(id => id && owned.some(w => w.id === id)) || '';
  const missing = !clientId ? 'client_id' : !redirectUri ? 'redirect_uri' : !codeChallenge ? 'code_challenge'
    : challengeMethod !== 'S256' ? 'code_challenge_method=S256' : responseType !== 'code' ? 'response_type=code' : '';

  useEffect(() => {
    if (missing || isGuest) return;
    let active = true;
    void (async () => {
      try {
        const search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
        const body = await runCommand<ClientInfoResponse>({ path: `/api/v1/agent/v1/oauth/client?${search.toString()}` });
        if (active) setClient(body.client);
      } catch {
        if (active) setUnknownApp(true);
      }
    })();
    return () => { active = false; };
  }, [clientId, redirectUri, missing, isGuest]);

  const prepares = operations.includes('drafts.prepare') && offered.includes('drafts.prepare');
  const records = prepares && operations.includes('drafts.record') && offered.includes('drafts.record');
  const home = bookCurrencyFrom(owned.find(w => w.id === workspaceId)) ?? '';
  const toggle = (operation: PartnerOperation) => {
    setOperations(current => {
      if (current.includes(operation)) {
        const next = current.filter(item => item !== operation);
        return operation === 'evidence.submit' ? next.filter(item => item !== 'bills.propose') : next;
      }
      const next = [...current, operation];
      if (operation === 'bills.propose' && !next.includes('evidence.submit')) next.push('evidence.submit');
      return next.sort((a, b) => PARTNER_OPERATION_NAMES.indexOf(a) - PARTNER_OPERATION_NAMES.indexOf(b));
    });
  };

  const approve = async (event: React.FormEvent): Promise<{ ok: boolean }> => {
    event.preventDefault();
    if (busy || missing || !client || !workspaceId) return { ok: false };
    setBusy(true);
    setError('');
    try {
      const body = await runCommand<AuthorizeResponse>({
        path: '/api/v1/agent/v1/oauth/authorize',
        method: 'POST',
        body: {
          workspaceId, clientId, redirectUri, responseType: 'code', codeChallenge, codeChallengeMethod: 'S256', expiresInDays: days, addSafe,
          scope: operations.filter(operation => offered.includes(operation)).join(' '),
          ...(prepares && work.length < PARTNER_WORK_KINDS.length ? { work } : {}), ...(state ? { state } : {}), ...(name.trim() ? { name: name.trim() } : {}), ...(purpose.trim().length >= 3 ? { purpose: purpose.trim() } : {}),
        },
      });
      setRedirectUrl(body.redirectUrl);
      if (records && home && aloneUpTo > 0) {
        try {
          await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${body.grantId}/recording`, method: 'PATCH', body: { mode: 'record_alone', enabled: true, askAboveCents: aloneUpTo } });
        } catch (err) {
          // connected, and it will ask every time: say so before the person leaves this page
          setError(t('recordFailed', { why: err instanceof Error ? err.message : '' }));
          return { ok: true };
        }
      }
      window.location.assign(body.redirectUrl);
      return { ok: true };
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('failed'));
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  const notice = isGuest ? t('guest') : missing ? t('incomplete', { missing }) : unknownApp ? t('notRegistered') : error;
  const fieldLabel = 'block text-sm font-semibold text-[var(--text)] space-y-1';
  return (
    <main className="min-h-[100dvh] w-full bg-[var(--ink)] text-[var(--text)] flex items-center justify-center p-4">
      <section className="w-full max-w-xl bg-[var(--surface)] border border-[var(--line)] rounded-2xl p-6 space-y-5">
        <div className="space-y-2">
          <h1 className="text-xl font-bold tracking-tight">{t('title')}</h1>
          {client ? <p className="text-sm">{t('asks', { name: client.client_name })}</p> : !notice && <p className="text-sm text-[var(--muted)]">{t('checking')}</p>}
        </div>
        {notice && <p role="alert" className="text-sm text-[var(--neg)]">{notice}</p>}
        {isGuest && <button type="button" className="btn-tonal text-sm min-h-11 px-4" onClick={() => useAuthStore.getState().setIsGuest(false)}>{t('signIn')}</button>}
        {client && redirectUrl && (
          <p role="status" className="text-sm">{t('back')} <a className="underline" href={redirectUrl}>{t('continue')}</a></p>
        )}
        {client && !redirectUrl && (
          <form onSubmit={approve} className="space-y-5">
            <div className="rounded-lg border border-[var(--line)] p-3 space-y-2 text-sm">
              <p>{t('unverified')}</p>
              <p className="font-semibold break-words">{t('sendsTo', { site: siteOf(redirectUri) ?? t('thisComputer') })}</p>
              <p className="text-[var(--muted)]">{t('limits')}</p>
            </div>
            {owned.length ? (
              <label className={fieldLabel}><span>{t('books')}</span>
                <select className="input-field w-full text-sm" value={workspaceId} onChange={e => setPicked(e.target.value)} required>
                  {owned.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
                </select>
              </label>
            ) : <p role="alert" className="text-sm text-[var(--neg)]">{t('noBooks')}</p>}
            <fieldset className="space-y-1">
              <legend className="text-sm font-semibold">{t('may')}</legend>
              {offered.map(operation => {
                const locked = PARTNER_ALWAYS_OPERATIONS.includes(operation);
                const note = locked ? t('always') : asked.has(operation) && !PARTNER_TICKED_OPERATIONS.includes(operation) ? t('asked') : '';
                return (
                  <label key={operation} className="flex min-h-11 items-center gap-3 text-sm">
                    <input type="checkbox" checked={locked || operations.includes(operation)} disabled={locked || busy} onChange={() => toggle(operation)} className="h-5 w-5 shrink-0" />
                    <span>{t(`op.${operation}`)}{note && <span className="text-[var(--muted)]"> ({note})</span>}</span>
                  </label>
                );
              })}
              {records && home && (
                <div className="space-y-1 rounded-lg border border-[var(--line)] p-3">
                  <label htmlFor="connect-alone" className="block text-sm font-semibold">{t('recordUpTo', { home })}</label>
                  <MoneyInput id="connect-alone" value={aloneUpTo} currency={home} emptyWhenZero disabled={busy} onChange={setAloneUpTo} ariaDescribedBy="connect-alone-note" className="input-field w-40 text-sm" />
                  <p id="connect-alone-note" className="text-xs text-[var(--muted)]">{t('recordNote')}</p>
                </div>
              )}
              {prepares && <WorkKindChoices value={work} onChange={setWork} disabled={busy} />}
            </fieldset>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" checked={addSafe} disabled={busy} onChange={e => setAddSafe(e.target.checked)} className="h-5 w-5 shrink-0" />
              <span>{t('safe.label')} <span className="text-[var(--muted)]">{t('safe.note')}</span></span>
            </label>
            <label className={fieldLabel}><span>{t('until')}</span>
              <select className="input-field w-full text-sm" value={days} onChange={e => setDays(Number(e.target.value))}>
                {DAY_CHOICES.map(n => <option key={n} value={n}>{t('days', { n })}</option>)}
              </select>
              <span className="block text-xs font-normal text-[var(--muted)]">{t('endsNote')}</span>
            </label>
            <label className={fieldLabel}><span>{t('name')}</span>
              <input className="input-field w-full text-sm" value={name} onChange={e => setTypedName(e.target.value)} maxLength={80} />
              <span className="block text-xs font-normal text-[var(--muted)]">{t('nameNote')}</span>
            </label>
            <label className={fieldLabel}><span>{t('purpose')}</span>
              <input className="input-field w-full text-sm" value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={200} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy || !workspaceId} className="btn-primary text-sm min-h-11 px-4 disabled:opacity-50">
                {busy ? t('allowing') : t('allow')}
              </button>
              <button type="button" className="btn-tonal text-sm min-h-11 px-4" onClick={() => window.location.assign(refusalAddress(redirectUri, state))}>{t('cancel')}</button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
