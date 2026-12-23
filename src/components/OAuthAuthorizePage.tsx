/**
 * Outside-assistant OAuth consent page (#1470, items E03/E09).
 * A signed-in workspace owner approves one public OAuth client after discovery and dynamic
 * registration. The app can only read data and make drafts; approval never accepts, posts or pays.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { runCommand } from '../lib/runCommand';
import { useAuthStore } from '../stores/useAuthStore';
import {
  PARTNER_DEFAULT_OPERATIONS, PARTNER_OPERATION_NAMES,
  type PartnerOAuthClientMetadata, type PartnerOperation,
} from '../lib/agentPartnerContract';

interface ClientInfoResponse { status: 'success'; client: PartnerOAuthClientMetadata }
interface AuthorizeResponse { status: 'success'; redirectUrl: string; grantId: string; codeExpiresAt: string }

export default function OAuthAuthorizePage() {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const clientId = query.get('client_id') || '';
  const redirectUri = query.get('redirect_uri') || '';
  const state = query.get('state') || undefined;
  const codeChallenge = query.get('code_challenge') || '';
  const responseType = query.get('response_type') || 'code';
  const requestedScope = query.get('scope') || '';
  const [workspaceId, setWorkspaceId] = useState(currentWorkspaceId || workspaces[0]?.id || '');
  const [client, setClient] = useState<PartnerOAuthClientMetadata | null>(null);
  const [operations, setOperations] = useState<PartnerOperation[]>(() => {
    const wanted = requestedScope.split(/\s+/).filter((value): value is PartnerOperation => (PARTNER_OPERATION_NAMES as readonly string[]).includes(value));
    return wanted.length ? wanted : [...PARTNER_DEFAULT_OPERATIONS];
  });
  const [purpose, setPurpose] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [redirectUrl, setRedirectUrl] = useState('');

  const missing = !clientId ? 'client_id' : !redirectUri ? 'redirect_uri' : !codeChallenge ? 'code_challenge' : responseType !== 'code' ? 'response_type=code' : '';

  useEffect(() => {
    if (missing) return;
    let active = true;
    void (async () => {
      try {
        const search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
        const body = await runCommand<ClientInfoResponse>({ path: `/api/v1/agent/v1/oauth/client?${search.toString()}` });
        if (active) setClient(body.client);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'This app is not registered');
      }
    })();
    return () => { active = false; };
  }, [clientId, redirectUri, missing]);

  const toggle = (operation: PartnerOperation) => {
    if (operation === 'capabilities.read' || operation === 'status.read') return;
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
    if (busy || missing || !client) return { ok: false };
    setBusy(true);
    setError('');
    try {
      const body = await runCommand<AuthorizeResponse>({
        path: '/api/v1/agent/v1/oauth/authorize',
        method: 'POST',
        body: {
          workspaceId, clientId, redirectUri, responseType: 'code', codeChallenge, codeChallengeMethod: 'S256',
          scope: operations.join(' '), ...(state ? { state } : {}), ...(purpose.trim().length >= 3 ? { purpose: purpose.trim() } : {}),
        },
      });
      setRedirectUrl(body.redirectUrl);
      window.location.assign(body.redirectUrl);
      return { ok: true };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Consent could not be saved');
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-[100dvh] w-full bg-[var(--ink)] text-[var(--text)] flex items-center justify-center p-4">
      <section className="w-full max-w-xl bg-[var(--surface)] border border-[var(--line)] rounded-2xl p-6 space-y-5">
        <div className="space-y-1">
          <h1 className="text-lg font-black uppercase tracking-tight">Connect an outside assistant</h1>
          <p className="text-xs text-[var(--muted)]">
            {client ? `${client.client_name} asks for limited access to one workspace.` : 'Checking the app registration…'}
          </p>
          <p className="text-xs text-[var(--muted)]">
            An outside assistant can only read reports and make drafts for your review. It can never accept, approve, post or pay anything.
          </p>
        </div>
        {missing && <p role="alert" className="text-xs text-[var(--neg)]">This authorization link is incomplete: {missing} is missing or unsupported.</p>}
        {error && <p role="alert" className="text-xs text-[var(--neg)]">{error}</p>}
        {client && (
          <form onSubmit={approve} className="space-y-4">
            <p className="text-xs text-[var(--muted)]">Redirect: <code className="font-mono break-all">{redirectUri}</code></p>
            <label className="block text-xs font-bold text-[var(--muted)] space-y-1">Workspace
              <select className="input-field w-full text-sm" value={workspaceId} onChange={e => setWorkspaceId(e.target.value)} required>
                {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
            </label>
            <label className="block text-xs font-bold text-[var(--muted)] space-y-1">Purpose (shown to reviewers)
              <input className="input-field w-full text-sm" value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={200} placeholder={`Connected app ${client.client_name}`} />
            </label>
            <fieldset className="space-y-2">
              <legend className="text-xs font-bold text-[var(--muted)]">Allowed operations</legend>
              {PARTNER_OPERATION_NAMES.map(operation => {
                const locked = operation === 'capabilities.read' || operation === 'status.read';
                return (
                  <label key={operation} className="flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={locked || operations.includes(operation)} disabled={locked || busy} onChange={() => toggle(operation)} className="mt-0.5" />
                    <span className="font-mono">{operation}</span>
                  </label>
                );
              })}
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy || !workspaceId} className="btn-primary text-sm min-h-10 px-4 disabled:opacity-50">
                {busy ? 'Connecting…' : 'Allow read and draft access'}
              </button>
              <button type="button" className="btn-tonal text-sm min-h-10 px-4" onClick={() => window.location.assign('/')}>Cancel</button>
            </div>
            {redirectUrl && <p className="text-xs text-[var(--muted)]">Continue to <a className="underline" href={redirectUrl}>the approved app</a> <code className="break-all">{redirectUrl}</code></p>}
          </form>
        )}
      </section>
    </main>
  );
}
