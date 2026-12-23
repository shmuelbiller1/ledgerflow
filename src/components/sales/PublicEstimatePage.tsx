import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useEffect, useState } from 'react';
import { formatCurrency, formatDate } from '../../lib/utils';
import { MAX_SIGNER_NAME, signatureProblem, type SignState } from '../../lib/estimateSignature';
import { RowTable } from '../ui/RowTable';
import { fillNodes } from '../../locales/fillNodes';
import { useArea } from '../../locales/useArea';
import { publicPagesWords } from '../../locales/areas/public-pages';

interface SignView {
  company: string; number: string; date: string; expiryDate: string; customerName: string; currency: string;
  /** `key`: the line's place on the estimate, given by the server */
  lines: Array<{ key: string; description: string; quantity: number; amountCents: number }>;
  taxCents: number; amountCents: number; notes: string; state: SignState; signedBy?: string; signedAt?: string;
}

/**
 * The customer's signing page for an estimate (Y-20), `/e/<token>`, no sign-in: the estimate as sent,
 * then their full name and "I accept"; once signed it says who signed and when. The server checks
 * everything again (src/server/services/estimateSignService.ts).
 */
export default function PublicEstimatePage() {
  const t = useArea(publicPagesWords);
  const token = window.location.pathname.split('/e/')[1]?.split('/')[0] || '';
  const [view, setView] = useState<SignView | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let live = true;
    // a customer opening this link is not signed in; `token: null` says so explicitly, so a
  // stale session on the same browser cannot fail the request before it is even sent
  runCommand<{ estimate?: SignView }>({ path: `/api/v1/invoices/public/estimate/${encodeURIComponent(token)}`, token: null })
      .then(body => body.estimate as SignView)
      .then(v => { if (live) setView(v); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [token]);

  const sign = async (e: React.FormEvent) => {
    e.preventDefault();
    const local = signatureProblem({ name, agree });
    if (local) { setProblem(local); return; }
    setBusy(true);
    setProblem('');
    try {
      const body = await runCommand<{ signedBy?: string; signedAt?: string }>({ path: `/api/v1/invoices/public/estimate/${encodeURIComponent(token)}/sign`, method: 'POST', token: null, body: { name: name.trim(), agree } });
      setView(v => v && { ...v, state: 'signed', signedBy: body.signedBy, signedAt: body.signedAt });
    } catch (err) {
      setProblem(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setBusy(false);
    }
  };

  if (error) return <main className="min-h-screen bg-[var(--surface)] p-6 text-[var(--text)]"><p role="alert" className="mx-auto max-w-xl">{error}</p></main>;
  if (!view) return <main className="min-h-screen bg-[var(--surface)] p-6 text-[var(--text)]"><p role="status" className="mx-auto max-w-xl">{t('publicEstimatePage.loading')}</p></main>;
  const money = (cents: number) => formatCurrency(cents, view.currency);
  return (
    <main className="min-h-screen bg-[var(--surface)] p-4 sm:p-8 text-[var(--text)]">
      <article aria-labelledby="estimate-title" className="mx-auto max-w-2xl rounded-2xl bg-[var(--panel)] p-6 shadow-sm space-y-4">
        <header>
          <p className="text-sm text-[var(--muted)]"><bdi>{view.company}</bdi></p>
          <h1 id="estimate-title" className="text-2xl font-bold">{t('publicEstimatePage.estimate', { number: view.number })}</h1>
          <p className="text-sm text-[var(--muted)]">{view.expiryDate ? fillNodes(t('publicEstimatePage.validUntil'), { customerName: <bdi>{view.customerName}</bdi>, date: formatDate(view.date), date2: formatDate(view.expiryDate) }) : fillNodes(t('publicEstimatePage.for'), { customerName: <bdi>{view.customerName}</bdi>, date: formatDate(view.date) })}</p>
        </header>
        <RowTable
          rowHeaderColumn={false}
          rowClassName="border-b border-[var(--line)]"
          caption={(<>{t('publicEstimatePage.estimatesLines')}</>)}
          rows={view.lines}
          rowKey={l => l.key}
          tableClassName="w-full text-sm"
          headRowClassName="border-b text-left text-xs text-[var(--muted)]"
          bodyClassName=""
          footer={(<>{view.taxCents > 0 && <tr><th scope="row" colSpan={2} className="py-1 text-right font-normal">{t('publicEstimatePage.tax')}</th><td className="py-1 text-right font-mono">{money(view.taxCents)}</td></tr>}
            <tr><th scope="row" colSpan={2} className="py-1 text-right">{t('freeInvoiceMaker.total')}</th><td className="py-1 text-right font-mono font-bold">{money(view.amountCents)}</td></tr></>)}
          columns={[
            { header: t('freeInvoiceMaker.description'), className: "py-1", headClassName: "py-1", cell: (l) => <bdi>{l.description}</bdi> },
            { header: t('freeInvoiceMaker.qty'), align: 'right', className: "py-1", headClassName: "py-1", cell: (l) => l.quantity },
            { header: t('freeInvoiceMaker.amount'), align: 'right', className: "py-1 font-mono", headClassName: "py-1", cell: (l) => money(l.amountCents) },
          ]}
        />
        {view.notes && <p className="whitespace-pre-line text-sm text-[var(--muted)]"><bdi>{view.notes}</bdi></p>}
        {view.state === 'signed' && <p role="status" className="rounded-lg bg-[var(--pos)]/10 p-3 text-[var(--pos)]">{fillNodes(
          view.signedBy
            ? t(view.signedAt ? 'publicEstimatePage.acceptedByOn' : 'publicEstimatePage.acceptedBy')
            : t(view.signedAt ? 'publicEstimatePage.acceptedOn' : 'publicEstimatePage.acceptedPlain'),
          { name: <bdi>{view.signedBy}</bdi>, date: view.signedAt ? formatDate(view.signedAt.slice(0, 10)) : '' },
        )}</p>}
        {view.state === 'expired' && <p role="alert" className="rounded-lg bg-[var(--warn-soft)] p-3 text-[var(--warn)]">{fillNodes(t('publicEstimatePage.estimateHasExpiredAskNew'), { company: <bdi>{view.company}</bdi> })}</p>}
        {view.state === 'closed' && <p role="alert" className="rounded-lg bg-[var(--surface)] p-3">{t('publicEstimatePage.estimateCanNoLongerBe')}</p>}
        {view.state === 'open' && (
          <form onSubmit={e => void sign(e)} className="space-y-3 border-t pt-4">
            <h2 className="font-semibold">{t('publicEstimatePage.acceptSign')}</h2>
            <label className="flex flex-col gap-1 text-sm">{t('publicEstimatePage.yourFullName')}
              <input value={name} maxLength={MAX_SIGNER_NAME} onChange={e => setName(e.target.value)} autoComplete="name" className="input-field rounded-lg border border-[var(--line)] px-3 py-2" />
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} className="mt-1" />
              <span>{fillNodes(t('publicEstimatePage.iAcceptEstimateFromTyping'), { amount: money(view.amountCents), company: <bdi>{view.company}</bdi> })}</span>
            </label>
            {problem && <p role="alert" className="text-sm text-[var(--neg)]">{problem}</p>}
            <button type="submit" disabled={busy} className="rounded-lg bg-[var(--brass)] px-4 py-2 font-semibold text-[var(--on-brass)] disabled:opacity-50">{busy ? t('publicEstimatePage.signing') : t('publicEstimatePage.signAccept')}</button>
          </form>
        )}
      </article>
    </main>
  );
}
