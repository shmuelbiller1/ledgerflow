/**
 * EU-I3: a free invoice maker that needs no account (`/make-invoice`). Write an invoice, print it
 * in the browser, get a server PDF or email it through the same server document path as main
 * invoicing (saved behind a one-time capability token with no account or workspace), or
 * "Save this and track who paid" opens the sample company with the same invoice in the form.
 */
import React, { useId, useRef, useState } from 'react';
import { Download, Mail, Plus, Printer, Trash2 } from 'lucide-react';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import {
  FREE_INVOICE_CURRENCIES, freeInvoiceProblem, freeInvoiceTotals, lineAmount, parseQuantity, parseRate, parseTaxPercent, stashFreeInvoice,
  type FreeInvoice,
} from '../../lib/freeInvoice';
import { BRAND_NAME } from '../../config/brand';
import { useAuthStore } from '../../stores/useAuthStore';

interface LineDraft { id: string; description: string; quantity: string; rate: string }

const emptyLine = (): LineDraft => ({ id: crypto.randomUUID(), description: '', quantity: '1', rate: '' });

export default function FreeInvoiceMaker() {
  const ids = { from: useId(), to: useId(), email: useId(), number: useId(), date: useId(), due: useId(), currency: useId(), tax: useId() };
  const serverRef = useRef<{ key: string; token: string; expiresAt: string } | null>(null);
  const actionSeq = useRef(0);
  const today = getLocalDateISO();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [number, setNumber] = useState('1');
  const [date, setDate] = useState(today);
  const [dueDate, setDueDate] = useState('');
  const [currency, setCurrency] = useState<string>('USD');
  const [tax, setTax] = useState('0');
  const [customerEmail, setCustomerEmail] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState<'pdf' | 'email' | null>(null);
  const uid = useAuthStore(st => st.user?.uid);
  const workspaceId = useAuthStore(st => st.currentWorkspaceId);
  // signed in: tax is rounded the way their own books round it; the sample company rounds half up
  const rounding = useAuthStore(st => (st.user ? st.getCurrentWorkspace()?.taxRounding : undefined)) || 'half_up';

  const parsed = lines.map(l => ({
    description: l.description,
    quantity: parseQuantity(l.quantity),
    rateCents: parseRate(l.rate, currency),
    used: Boolean(l.description.trim() || l.rate.trim()),
  }));
  const badQuantity = parsed.findIndex(l => l.used && l.quantity === null);
  const badRate = parsed.findIndex(l => l.rateCents === null);
  const parsedTax = parseTaxPercent(tax);
  const invoice: FreeInvoice = {
    from, to, number, date, dueDate, currency, taxRate: parsedTax ?? 0,
    lines: parsed.map(l => ({ description: l.description, quantity: l.quantity ?? 0, rateCents: l.rateCents ?? 0 })),
    ...(customerEmail.trim() ? { customerEmail: customerEmail.trim() } : {}),
  };
  const totals = freeInvoiceTotals(invoice, rounding);
  const problem = badQuantity >= 0
    ? `Line ${badQuantity + 1}: type the quantity as a number, for example 2 or 1.5.`
    : badRate >= 0
      ? `Line ${badRate + 1}: type the price as a number, for example 120.50.`
      : parsedTax === null
        ? 'Type the tax % as a number between 0 and 100, for example 17 or 8.25.'
        : freeInvoiceProblem(invoice);
  const money = (cents: number) => formatCurrency(cents, currency);
  const setLine = (i: number, patch: Partial<LineDraft>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  // Server save + PDF/email share the one capability token until the invoice or email changes.
  const serverAction = async (kind: 'pdf' | 'email') => {
    if (problem) { setError(problem); return; }
    if (kind === 'email' && !customerEmail.trim()) {
      setError('Add the customer\'s email address, then email the invoice.');
      return;
    }
    const seq = ++actionSeq.current;
    setBusy(kind); setError(''); setStatus('');
    try {
      const payload = { ...invoice, customerEmail: customerEmail.trim() || undefined };
      const key = JSON.stringify(payload);
      let saved = serverRef.current;
      if (!saved || saved.key !== key) {
        const res = await fetch('/api/v1/invoices/public/free', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ledgerflow-request': '1' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({})) as { token?: string; expiresAt?: string; error?: string };
        if (!res.ok || typeof data.token !== 'string') throw new Error(data.error || 'The invoice could not be saved on the server.');
        saved = { key, token: data.token, expiresAt: data.expiresAt || '' };
        serverRef.current = saved;
      }
      if (kind === 'pdf') {
        const res = await fetch(`/api/v1/invoices/public/free/${encodeURIComponent(saved.token)}/pdf`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({})) as { error?: string };
          throw new Error(data.error || 'The PDF could not be made.');
        }
        const blob = await res.blob();
        if (seq !== actionSeq.current) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const base = (number.trim() || 'invoice').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60) || 'invoice';
        link.href = url;
        link.download = `invoice_${base}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setStatus('PDF downloaded from the server.');
      } else {
        const res = await fetch(`/api/v1/invoices/public/free/${encodeURIComponent(saved.token)}/email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ledgerflow-request': '1' },
          body: '{}',
        });
        const data = await res.json().catch(() => ({})) as { error?: string; to?: string; warning?: string };
        if (!res.ok) throw new Error(data.error || 'The email could not be sent.');
        if (seq !== actionSeq.current) return;
        setStatus(`Invoice emailed to ${data.to || customerEmail.trim()}.${data.warning ? ` ${data.warning}` : ''}`);
      }
    } catch (err) {
      if (seq !== actionSeq.current) return;
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      if (seq === actionSeq.current) setBusy(null);
    }
  };

  const saveAndTrack = () => {
    if (problem) { setError(problem); return; }
    let carried: boolean;
    try {
      // signed in: it opens in their own books; otherwise in the sample company
      carried = stashFreeInvoice(window.localStorage, invoice, uid, workspaceId || undefined, rounding);
      if (!uid) {
        window.localStorage.setItem('isGuest', 'true');
        window.localStorage.setItem('has_seen_onboarding', 'true');
      }
    } catch {
      carried = false;
    }
    if (!carried) { setError('This browser blocked saving the draft. Print it instead, or allow site storage and try again.'); return; }
    window.location.assign('/#sales');
  };

  return (
    <main className="min-h-screen bg-[var(--ink)] text-[var(--text)] px-4 py-6 sm:py-10">
      {/* #main-content: the print rules keep only this child of <main> on paper */}
      <div id="main-content" className="mx-auto max-w-3xl space-y-6">
        <header data-print-hide className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold">Make an invoice — free, no account</h1>
          <p className="text-sm text-[var(--muted)]">Fill it in and print it in your browser, get a server PDF or email it. A server PDF or email saves the invoice data you typed on {BRAND_NAME}&apos;s server under a private link; printing stays in your browser.</p>
        </header>

        <section aria-label="Invoice" data-print-root className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.from} className="text-sm font-medium">From (your business)</label>
              <textarea id={ids.from} rows={3} value={from} onChange={e => setFrom(e.target.value)} className="input-field print:hidden w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2" />
              <span className="hidden print:block whitespace-pre-wrap break-words">{from}</span>
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.to} className="text-sm font-medium">Bill to</label>
              <textarea id={ids.to} rows={3} value={to} onChange={e => setTo(e.target.value)} className="input-field print:hidden w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2" />
              <span className="hidden print:block whitespace-pre-wrap break-words">{to}</span>
            </div>
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor={ids.email} className="text-sm font-medium">Customer email (optional)</label>
            <input id={ids.email} type="email" inputMode="email" value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} placeholder="billing@customer.com" className="input-field w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
            <p className="text-xs text-[var(--muted)]">Used only when you email the invoice from the server. Leave blank to print or download only.</p>
          </div>
          <div className="grid gap-4 grid-cols-2 sm:grid-cols-4">
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.number} className="text-sm font-medium">Invoice number</label>
              <input id={ids.number} value={number} onChange={e => setNumber(e.target.value)} className="input-field w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.date} className="text-sm font-medium">Date</label>
              <input id={ids.date} type="date" value={date} onChange={e => setDate(e.target.value)} className="input-field w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.due} className="text-sm font-medium">Due</label>
              <input id={ids.due} type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className="input-field w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor={ids.currency} className="text-sm font-medium">Currency</label>
              <select id={ids.currency} value={currency} onChange={e => setCurrency(e.target.value)} className="input-field w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
                {FREE_INVOICE_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>

          {/* an editable form of lines, not a list: a CSS grid, one group per line */}
          <div className="space-y-2 text-sm" role="group" aria-label="Invoice lines">
            <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_3rem_4.5rem_4.5rem_2.75rem] sm:grid-cols-[1fr_5rem_8rem_8rem_2.75rem] gap-2 text-[var(--muted)]">
              <span>Description</span><span>Qty</span><span>Price</span><span className="text-right">Amount</span><span />
            </div>
            {lines.map((l, i) => (
              <div key={l.id} role="group" aria-label={`Line ${i + 1}`} className="grid grid-cols-[minmax(0,1fr)_3rem_4.5rem_4.5rem_2.75rem] sm:grid-cols-[1fr_5rem_8rem_8rem_2.75rem] items-center gap-2 border-t border-[var(--line)] pt-2">
                <span className="min-w-0">
                  <input aria-label={`Line ${i + 1} description`} value={l.description} onChange={e => setLine(i, { description: e.target.value })} className="input-field print:hidden w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
                  <span className="hidden print:block whitespace-pre-wrap break-words">{l.description}</span>
                </span>
                <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.quantity} onChange={e => setLine(i, { quantity: e.target.value })} className="input-field min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
                <input aria-label={`Line ${i + 1} price`} inputMode="decimal" placeholder="0.00" value={l.rate} onChange={e => setLine(i, { rate: e.target.value })} className="input-field min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
                <span className="text-right font-mono tabular-nums break-all">{money(lineAmount(invoice.lines[i]))}</span>
                <button type="button" data-print-hide aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="min-h-11 min-w-11 flex items-center justify-center disabled:opacity-30">
                  <Trash2 aria-hidden="true" size={16} />
                </button>
              </div>
            ))}
          </div>
          <button type="button" data-print-hide onClick={() => setLines(ls => [...ls, emptyLine()])} className="inline-flex min-h-11 items-center gap-2 text-sm underline">
            <Plus aria-hidden="true" size={16} /> Add a line
          </button>

          <div className="ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between"><span>Subtotal</span><span className="font-mono tabular-nums">{money(totals.subtotal)}</span></div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={ids.tax}>Tax %</label>
              <input id={ids.tax} inputMode="decimal" value={tax} onChange={e => setTax(e.target.value)} className="input-field w-20 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-right" />
              <span className="font-mono tabular-nums">{money(totals.tax)}</span>
            </div>
            <div className="flex justify-between border-t border-[var(--line)] pt-1 font-semibold" data-testid="free-invoice-total"><span>Total</span><span className="font-mono tabular-nums">{money(totals.total)}</span></div>
          </div>
        </section>

        {(error || problem) && <p role={error ? 'alert' : undefined} data-print-hide className="text-sm text-[var(--muted)]">{error || problem}</p>}
        {status && <p role="status" data-print-hide className="text-sm text-[var(--muted)]">{status}</p>}

        <div data-print-hide className="flex flex-col sm:flex-row sm:flex-wrap gap-3">
          <button type="button" disabled={Boolean(problem) || busy !== null} onClick={() => window.print()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 font-semibold disabled:opacity-50">
            <Printer aria-hidden="true" size={18} /> Print or save as PDF
          </button>
          <button type="button" disabled={Boolean(problem) || busy !== null} onClick={() => void serverAction('pdf')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 font-semibold disabled:opacity-50">
            <Download aria-hidden="true" size={18} /> {busy === 'pdf' ? 'Making PDF…' : 'Download PDF from server'}
          </button>
          <button type="button" disabled={Boolean(problem) || busy !== null} onClick={() => void serverAction('email')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 font-semibold disabled:opacity-50">
            <Mail aria-hidden="true" size={18} /> {busy === 'email' ? 'Sending…' : 'Email invoice'}
          </button>
          <button type="button" disabled={busy !== null} onClick={saveAndTrack} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--text)] px-4 font-semibold text-[var(--surface)] disabled:opacity-50">
            Save this and track who paid
          </button>
        </div>
        <p data-print-hide className="text-xs text-[var(--muted)]">{uid
          ? <>You&apos;re signed in: saving opens this invoice as a draft in your own books.</>
          : <>Saving opens {BRAND_NAME}&apos;s sample company with this invoice ready as a draft. Sign up from there to keep it in your own books.</>}</p>
        <p data-print-hide className="text-xs text-[var(--muted)]">Server PDF and email are a free copy kept for 30 days, not an accounting record. Save it in your books to keep track of who paid.</p>
      </div>
    </main>
  );
}
