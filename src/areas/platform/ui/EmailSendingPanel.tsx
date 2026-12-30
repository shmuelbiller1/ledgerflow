import React, { useEffect, useRef, useState } from 'react';
import { RowTable } from '../../../components/ui/RowTable';
import { fetchWithAuth } from '../../../components/platform/SystemCommandCenterShared';
import { adminWords } from '../../../locales/areas/admin';
import { useArea } from '../../../locales/useArea';
import { screenLocale } from '../../../lib/monthTitle';

interface DnsRow {
  passes: boolean;
  detail: string;
  record?: string;
}

interface FailureRow {
  at: string;
  event: string;
  kind: string;
  recipient: string;
  subject: string;
  plain: string;
}

interface SendingView {
  sendingOn: boolean;
  provider: 'resend' | 'postmark' | 'sendgrid' | 'smtp' | 'test' | null;
  from: string;
  domain: string;
  problem: string;
  dns: { domain: string; spf: DnsRow; dkim: DnsRow; dmarc: DnsRow };
  lastFailures: FailureRow[];
}

const FAILURE_KEYS: Record<string, string> = {
  bounced: 'emailSendingPanel.failure.bounced',
  complaint: 'emailSendingPanel.failure.complaint',
  ambiguous: 'emailSendingPanel.failure.ambiguous',
  off: 'emailSendingPanel.failure.off',
  signIn: 'emailSendingPanel.failure.signIn',
  certificate: 'emailSendingPanel.failure.certificate',
  unreachable: 'emailSendingPanel.failure.unreachable',
  address: 'emailSendingPanel.failure.address',
  refused: 'emailSendingPanel.failure.refused',
};

const PROVIDER_KEYS: Record<string, string> = {
  resend: 'emailSendingPanel.providerResend',
  postmark: 'emailSendingPanel.providerPostmark',
  sendgrid: 'emailSendingPanel.providerSendgrid',
  smtp: 'emailSendingPanel.providerSmtp',
};

/** Platform-admin only: email sending state, sender domain checks, a test button and last failures. */
export function EmailSendingPanel() {
  const t = useArea(adminWords);
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<SendingView | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const testRequest = useRef(0);

  const refresh = () => { setLoading(true); setError(''); setVersion(v => v + 1); };

  useEffect(() => {
    let live = true;
    void (async () => {
      const res = await fetchWithAuth('/api/v1/admin/email-sending');
      const body = await res.json().catch(() => ({})) as Partial<SendingView> & { message?: string; error?: string };
      if (!res.ok) throw new Error(body.message || body.error || adminWords.t('emailSendingPanel.loadFailed', { status: res.status }));
      if (!body.dns || typeof body.sendingOn !== 'boolean') throw new Error(adminWords.t('emailSendingPanel.invalidAnswer'));
      return body as SendingView;
    })()
      .then(next => { if (live) { setView(next); setLoading(false); } })
      .catch(err => {
        if (!live) return;
        setError(err instanceof Error ? err.message : adminWords.t('emailSendingPanel.loadFailed', { status: '?' }));
        setLoading(false);
      });
    return () => { live = false; };
  }, [version]);

  const sendTest = async () => {
    const requestId = ++testRequest.current;
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await fetchWithAuth('/api/v1/admin/email-sending/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await res.json().catch(() => ({})) as { to?: string; message?: string; error?: string };
      if (requestId !== testRequest.current) return;
      if (!res.ok) throw new Error(body.message || body.error || adminWords.t('emailSendingPanel.testFailed', { status: res.status }));
      setTestResult({ ok: true, text: adminWords.t('emailSendingPanel.testSent', { to: body.to || '' }) });
      setLoading(true); setError('');
      setVersion(v => v + 1);
    } catch (err) {
      if (requestId !== testRequest.current) return;
      setTestResult({ ok: false, text: err instanceof Error ? err.message : adminWords.t('emailSendingPanel.testFailed', { status: '?' }) });
    } finally {
      if (requestId === testRequest.current) setTestBusy(false);
    }
  };

  const when = (value: string) => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(screenLocale());
  };
  const statusWord = (passes: boolean) => passes ? t('emailSendingPanel.pass') : t('emailSendingPanel.fail');
  const dnsRows = view ? [
    { id: 'spf', name: t('emailSendingPanel.spf'), passes: view.dns.spf.passes, record: view.dns.spf.record },
    { id: 'dkim', name: t('emailSendingPanel.dkim'), passes: view.dns.dkim.passes, record: view.dns.dkim.record },
    { id: 'dmarc', name: t('emailSendingPanel.dmarc'), passes: view.dns.dmarc.passes, record: view.dns.dmarc.record },
  ] : [];

  return <section aria-labelledby="admin-email-sending-title" className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs p-4 md:p-6 space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="admin-email-sending-title" className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('emailSendingPanel.title')}</h2>
        <p className="text-xs text-[var(--muted)] mt-1 max-w-3xl">{t('emailSendingPanel.intro')}</p>
      </div>
      <button type="button" onClick={refresh} className="btn-tonal" disabled={loading}>{t('emailSendingPanel.refresh')}</button>
    </div>

    {loading && !view && <p role="status" className="text-sm text-[var(--muted)]">{t('emailSendingPanel.loading')}</p>}
    {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

    {view && <>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-lg border border-[var(--line)] bg-[var(--ink)] p-3">
          <p className="text-xs font-bold text-[var(--muted)]">{t('emailSendingPanel.sending')}</p>
          <p className={`mt-1 text-sm font-bold ${view.sendingOn ? 'text-[var(--pos)]' : 'text-[var(--warn)]'}`}>
            {view.sendingOn ? t('emailSendingPanel.sendingOn') : t('emailSendingPanel.sendingOff')}
          </p>
          {view.provider && <p className="mt-1 text-xs text-[var(--muted)]">{PROVIDER_KEYS[view.provider] ? t(PROVIDER_KEYS[view.provider] as 'emailSendingPanel.providerSmtp') : view.provider}</p>}
        </div>
        <div className="rounded-lg border border-[var(--line)] bg-[var(--ink)] p-3 md:col-span-2">
          <p className="text-xs font-bold text-[var(--muted)]">{t('emailSendingPanel.fromAddress')}</p>
          <p className="mt-1 text-sm font-bold text-[var(--text)] break-all" dir="ltr"><bdi>{view.from}</bdi></p>
          {view.problem && <p className="mt-1 text-xs text-[var(--warn)]">{t('emailSendingPanel.problemHint')}</p>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void sendTest()} disabled={testBusy || !view.sendingOn} aria-busy={testBusy} className="btn-primary">
          {testBusy ? t('emailSendingPanel.sendingTest') : t('emailSendingPanel.sendTest')}
        </button>
        {testResult && <p role={testResult.ok ? 'status' : 'alert'} className={`text-sm ${testResult.ok ? 'text-[var(--pos)]' : 'text-[var(--neg)]'}`}>{testResult.text}</p>}
        {!view.sendingOn && <p className="text-xs text-[var(--muted)]">{t('emailSendingPanel.testNeedsSending')}</p>}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('emailSendingPanel.domainChecks')}</h3>
        <p className="text-xs text-[var(--muted)]">{t('emailSendingPanel.domainChecksIntro', { domain: view.dns.domain })}</p>
        <div className="overflow-x-auto" role="region" aria-label={t('emailSendingPanel.domainChecks')}>
          <RowTable
            caption={t('emailSendingPanel.domainChecks')}
            rows={dnsRows}
            rowKey={row => row.id}
            tableClassName="min-w-full text-sm text-start"
            rowClassName="border-t border-[var(--line)]"
            columns={[
              { header: t('emailSendingPanel.check'), className: 'py-2 pe-3 font-semibold', cell: row => row.name },
              { header: t('emailSendingPanel.result'), className: 'py-2 pe-3', cell: row => <span className={row.passes ? 'text-[var(--pos)] font-bold' : 'text-[var(--neg)] font-bold'}>{statusWord(row.passes)}</span> },
              { header: t('emailSendingPanel.record'), className: 'py-2', cell: row => row.record ? <code className="text-xs break-all" dir="ltr">{row.record}</code> : <span className="text-[var(--muted)]">—</span> },
            ]}
          />
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('emailSendingPanel.lastFailures')}</h3>
        {view.lastFailures.length === 0
          ? <p className="text-sm text-[var(--muted)]">{t('emailSendingPanel.noFailures')}</p>
          : <>
            <ul className="md:hidden space-y-2">
              {view.lastFailures.map(row => (
                <li key={`${row.at}-${row.recipient}-${row.subject}-${row.kind}`} className="rounded-lg border border-[var(--line)] bg-[var(--ink)] p-3 space-y-1">
                  <p className={`text-sm font-semibold ${row.kind === 'bounced' || row.kind === 'complaint' ? 'text-[var(--neg)]' : 'text-[var(--text)]'}`}>{t(FAILURE_KEYS[row.kind] as 'emailSendingPanel.failure.refused')}</p>
                  <p className="text-xs text-[var(--muted)]"><bdi>{when(row.at)}</bdi></p>
                  {row.recipient && <p className="text-xs text-[var(--muted)] break-all" dir="ltr"><bdi>{row.recipient}</bdi></p>}
                </li>
              ))}
            </ul>
            <div className="hidden md:block overflow-x-auto" role="region" aria-label={t('emailSendingPanel.lastFailures')}>
              <RowTable
                caption={t('emailSendingPanel.lastFailures')}
                rows={view.lastFailures}
                rowKey={row => `${row.at}-${row.recipient}-${row.subject}-${row.kind}`}
                tableClassName="min-w-full text-sm text-start"
                rowClassName="border-t border-[var(--line)]"
                columns={[
                  { header: t('emailSendingPanel.when'), className: 'py-2 pe-3 whitespace-nowrap', cell: row => <bdi>{when(row.at)}</bdi> },
                  { header: t('emailSendingPanel.what'), className: 'py-2 pe-3', cell: row => <span className={row.kind === 'bounced' || row.kind === 'complaint' ? 'text-[var(--neg)]' : 'text-[var(--text)]'}>{t(FAILURE_KEYS[row.kind] as 'emailSendingPanel.failure.refused')}</span> },
                  { header: t('emailSendingPanel.recipient'), className: 'py-2', cell: row => <span dir="ltr"><bdi>{row.recipient || '—'}</bdi></span> },
                ]}
              />
            </div>
          </>}
        <p className="text-xs text-[var(--muted)]">{t('emailSendingPanel.keysHidden')}</p>
      </div>
    </>}
  </section>;
}
