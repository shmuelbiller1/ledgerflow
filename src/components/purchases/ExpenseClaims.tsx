import React, { useMemo, useRef, useState } from 'react';
import { Receipt, Plus, Trash2, X } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useNewRecord } from '../../hooks/useNewRecord';
import { useAuthStore } from '../../stores/useAuthStore';
import { keptWith } from '../../lib/formDrafts';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency, formatDate, formatDecimal, getLocalDateISO, readAmountCents } from '../../lib/utils';
import { claimOf, claimProblem, decimalNumber, decisionProblem, isClaimDraft, mileageLine, mileagePlaces, perDiemLine, rateInThousandths, workedLineProblem, type ClaimLine, type ClaimLineKind, type DistanceUnit } from '../../lib/expenseClaims';
import { parseCorporateCardCsv, type CorporateCardImportResult } from '../../lib/corporateCardImport';
import { mileageRateFor, perDiemRateFor, rateSuggestionText, COUNTRY_NAMES, type PerDiemRow, type RateCountry } from '../../areas/tax/domain/tax/expenseRateTables';
import { findGsaLocality, gsaLocalitiesToPerDiemRows, gsaLocalityLabel, readGsaPerDiemCsv, type GsaPerDiemImport } from '../../areas/tax/domain/tax/gsaPerDiemImport';
import type { Bill, ChartAccount, Vendor } from '../../types';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';

export interface NewClaim { payeeName: string; date: string; lines: ClaimLine[]; note: string; /** G-18: set when this answer submits a receipt draft instead of creating a claim */ receiptDocId?: string }

/** One line of the claim form: an expense typed as an amount, or mileage / per diem worked out (BE-09, BE-10). */
interface DraftLine { key: string; kind: ClaimLineKind; description: string; accountId: string; amount: string; from: string; to: string; distance: string; unit: DistanceUnit; rate: string; days: string; /** A-75/A-76: the country whose dated rate table suggests the rate (none = type it) */ country: string; /** A-107: the GSA locality picked for a US per-diem line, as "Destination, ST" (none = the standard rate) */ locality: string }

// the last mileage and per-diem rates used, per currency, in this browser (the person's own rates: no default is made up)
const ratesKey = (currency: string) => `lf_claim_rates_${currency}`;
type SavedRates = { mileageRate?: string; unit?: DistanceUnit; dailyRate?: string };
function savedRates(currency: string): SavedRates {
  try { return JSON.parse(localStorage.getItem(ratesKey(currency)) || '{}') as SavedRates; } catch { return {}; }
}
function saveRates(lines: DraftLine[], currency: string) {
  const mileage = lines.find(l => l.kind === 'mileage' && rateInThousandths(l.rate) > 0);
  const perDiem = lines.find(l => l.kind === 'perDiem' && (readAmountCents(l.rate, { currency }) ?? 0) > 0);
  if (!mileage && !perDiem) return;
  try {
    localStorage.setItem(ratesKey(currency), JSON.stringify({ ...savedRates(currency), ...(mileage ? { mileageRate: mileage.rate, unit: mileage.unit } : {}), ...(perDiem ? { dailyRate: perDiem.rate } : {}) }));
  } catch { /* private window: nothing remembered */ }
}
const blankLine = (accountId = ''): DraftLine => ({ key: crypto.randomUUID(), kind: 'expense', description: '', accountId, amount: '', from: '', to: '', distance: '', unit: 'km', rate: '', days: '', country: '', locality: '' });

/** The claim line a draft line stands for (mileage and per diem worked out), and what it still needs. */
function toClaimLine(l: DraftLine, currency: string): { line: ClaimLine; problem: string | null } {
  if (l.kind === 'mileage') {
    const input = { distance: decimalNumber(l.distance), rateThousandths: rateInThousandths(l.rate) };
    return { line: mileageLine({ purpose: l.description, from: l.from, to: l.to, unit: l.unit, accountId: l.accountId, currency, ...input }), problem: workedLineProblem('mileage', input) };
  }
  if (l.kind === 'perDiem') {
    // MU-01: typed amounts are in the claim's currency, so its minor units (¥ whole, KWD three decimals)
    const input = { days: decimalNumber(l.days), dailyRateCents: readAmountCents(l.rate, { currency }) ?? 0 };
    return { line: perDiemLine({ purpose: l.description, accountId: l.accountId, currency, ...input }), problem: workedLineProblem('perDiem', input) };
  }
  const amountCents = readAmountCents(l.amount, { currency });
  return { line: { description: l.description, accountId: l.accountId, amountCents: amountCents ?? 0 }, problem: l.amount.trim() !== '' && amountCents === null ? purchases.t('expenseClaims.enterAmountAsNumber') : null };
}

interface Props {
  bills: Bill[];
  vendors: Vendor[];
  accounts: ChartAccount[];
  userRole: string;
  uid: string;
  currency: string;
  /** false when it was not saved: the form then stays open with what was typed */
  onSubmit: (claim: NewClaim) => Promise<unknown> | unknown;
  onDecide: (bill: Bill, approve: boolean, reason?: string) => Promise<unknown> | unknown;
}

const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';

/**
 * Expense claims (K-22) on the Purchases page: claims waiting for a decision, with Approve / Reject for
 * owners and accountants (not one's own, unless owner), and "New expense claim" for everyone who can
 * write. An approved claim is a bill owed to the person, paid like any bill.
 */
export default function ExpenseClaims({ bills, vendors, accounts, userRole: role, uid, currency, onSubmit, onDecide }: Props) {
  const t = useArea(purchases);
  const [creating, setCreating] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const waiting = useMemo(() => bills.filter(b => claimOf(b)?.state === 'submitted' && b.status === 'draft'), [bills]);
  // G-18: receipts snapped on the phone whose person has not been named yet. They are not submitted
  // and are not payables; they wait here until someone says who paid.
  const drafts = useMemo(() => bills.filter(b => isClaimDraft(b) && b.status === 'draft'), [bills]);
  const [submittingDraft, setSubmittingDraft] = useState<Bill | null>(null);
  const canSubmit = role !== 'viewer';
  useNewRecord('expenseClaim', canSubmit, () => setCreating(true));
  if (!canSubmit && waiting.length === 0) return null;

  return (
    <section aria-labelledby="claims-title" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="claims-title" className="text-sm font-bold text-[var(--text)] flex items-center gap-2">
          <Receipt className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
          {t('expenseClaims.expenseClaims')} {waiting.length > 0 && <span className="text-[var(--muted)] font-normal">{t('expenseClaims.waiting', { count: waiting.length })}</span>}
        </h2>
        {canSubmit && (
          <button type="button" onClick={() => setCreating(true)} className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance flex items-center gap-1">
            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {t('expenseClaims.newExpenseClaim')}
          </button>
        )}
      </div>
      {waiting.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">{t('expenseClaims.paidBusinessOutYourOwn')}</p>
      ) : (
        <ul className="divide-y divide-[var(--line)]">
          {waiting.map(b => {
            const claim = claimOf(b)!;
            const problem = decisionProblem(claim, role, uid);
            return (
              <li key={b.id} className="py-2 text-sm flex flex-wrap items-center gap-3">
                <span className="flex-1 min-w-0">
                  <span className="font-semibold text-[var(--text)]">{b.vendorName}</span>
                  <span className="text-[var(--muted)]"> · {String(b.date || '').slice(0, 10)} · {(b.splits || []).map(s => s.description).filter(Boolean).join(', ')}</span>
                  {claim.submittedByName && <span className="block text-xs text-[var(--muted)]">{t('expenseClaims.submitted', { submittedByName: claim.submittedByName })}</span>}
                </span>
                <span className="font-mono font-bold">{formatCurrency(b.amountCents || 0, b.currency || currency)}</span>
                {problem ? (
                  <span className="text-xs text-[var(--muted)]">{role !== 'owner' && role !== 'accountant' ? t('expenseClaims.waitingApproval') : problem}</span>
                ) : rejecting === b.id ? (
                  <span className="flex items-center gap-2">
                    <label htmlFor={`reject-${b.id}`} className="sr-only">{t('expenseClaims.whyRejected')}</label>
                    <input id={`reject-${b.id}`} value={reason} onChange={e => setReason(e.target.value)} placeholder={t('expenseClaims.whyOptional')} className="input-field px-2 py-1 text-xs border border-[var(--line)] rounded bg-[var(--panel)]" />
                    <button type="button" onClick={() => { void onDecide(b, false, reason.trim() || undefined); setRejecting(null); setReason(''); }} className="text-xs font-semibold text-[var(--neg)]">{t('billApproval.reject')}</button>
                    <button type="button" onClick={() => setRejecting(null)} className="text-xs text-[var(--muted)]">{t('billApproval.cancel')}</button>
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <button type="button" onClick={() => void onDecide(b, true)} aria-label={t('expenseClaims.approveClaim', { vendorName: String(b.vendorName) })}
                      className="px-2 py-1 text-xs font-semibold rounded bg-[var(--pos)] text-[var(--on-pos)] hover:bg-[var(--pos)]">{t('billApproval.approve')}</button>
                    <button type="button" onClick={() => setRejecting(b.id)} aria-label={t('expenseClaims.rejectClaim', { vendorName: String(b.vendorName) })}
                      className="px-2 py-1 text-xs font-semibold rounded border border-[var(--line)] text-[var(--neg)]">{t('billApproval.reject')}</button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {drafts.length > 0 && (
        <>
          <h3 className="text-xs font-bold text-[var(--muted)] pt-1">{t('expenseClaims.receiptsWaitingWhoPaid')}</h3>
          <ul className="divide-y divide-[var(--line)]">
            {drafts.map(b => (
              <li key={b.id} className="py-2 text-sm flex flex-wrap items-center gap-3">
                <span className="flex-1 min-w-0">
                  <span className="font-semibold text-[var(--text)]">{t('expenseClaims.receiptFrom', { date: formatDate(String(b.date || '').slice(0, 10)) })}</span>
                  <span className="block text-xs text-[var(--muted)]">{t('expenseClaims.snappedPhoneNothingClaimedPosted')}</span>
                </span>
                <span className="font-mono font-bold">{formatCurrency(b.amountCents || 0, b.currency || currency)}</span>
                {canSubmit && (
                  <button type="button" onClick={() => setSubmittingDraft(b)}
                    className="px-2 py-1 text-xs font-semibold rounded border border-[var(--line)] text-[var(--brass-text)] dark:text-[var(--brass-text)]">{t('expenseClaims.sayWhoPaid')}</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {submittingDraft && (
        <NewClaimDialog bills={bills} vendors={vendors} accounts={accounts} currency={currency} draft={submittingDraft}
          onClose={() => setSubmittingDraft(null)}
          onSubmit={async claim => { const saved = await onSubmit({ ...claim, receiptDocId: String(submittingDraft.metadata?.receiptDocId || '') }) !== false; if (saved) setSubmittingDraft(null); return saved; }} />
      )}
      {creating && (
        <NewClaimDialog bills={bills} vendors={vendors} accounts={accounts} currency={currency} onClose={() => setCreating(false)}
          onSubmit={async claim => { const saved = await onSubmit(claim) !== false; if (saved) setCreating(false); return saved; }} />
      )}
    </section>
  );
}

function NewClaimDialog({ bills, vendors, accounts, currency, draft, onClose, onSubmit }: {
  bills: Bill[]; vendors: Vendor[]; accounts: ChartAccount[]; currency: string; /** G-18: the snapped receipt this claim answers for */ draft?: Bill; onClose: () => void; onSubmit: (claim: NewClaim) => Promise<boolean>;
}) {
  const t = useArea(purchases);
  const expenseAccounts = useMemo(() => accounts.filter(a => !a.isArchived && resolveAccountRole(a) === 'expense'), [accounts]);
  const people = useMemo(() => vendors.filter(v => v.type === 'employee').map(v => v.name), [vendors]);
  const places = useMemo(() => mileagePlaces(bills.flatMap(b => (b.splits || []).map(l => l.description))), [bills]);
  const [payeeName, setPayeeName] = useState('');
  // a receipt draft already knows its date, amount and what was photographed; only "who paid" and
  // the category are missing, so the form opens with the rest filled in rather than asking twice
  const [date, setDate] = useState(draft ? String(draft.date || '').slice(0, 10) || getLocalDateISO() : getLocalDateISO());
  const [note, setNote] = useState(String(draft?.metadata?.memo || ''));
  const [lines, setLines] = useState<DraftLine[]>(draft
    ? [{ ...blankLine(), description: 'Receipt', amount: formatDecimal(draft.amountCents || 0, draft.currency || currency) }]
    : [blankLine()]);
  const [saving, setSaving] = useState(false);
  // A-107: the GSA locality table read from the person's own GSA file for this claim only.
  // It is held in the dialog and never saved: a rate it suggests fills an empty field exactly
  // like the built-in table's, and the claim still records the rate left in the field.
  const [gsa, setGsa] = useState<{ read: GsaPerDiemImport; rows: PerDiemRow[]; fileName: string } | null>(null);
  const [gsaProblem, setGsaProblem] = useState('');
  const gsaReadSeqRef = useRef(0);
  // A-134: corporate card CSV statement import into editable expense claim lines.
  const [cardImport, setCardImport] = useState<{ result: CorporateCardImportResult; fileName: string } | null>(null);
  const [cardProblem, setCardProblem] = useState('');
  const cardReadSeqRef = useRef(0);
  const claimSnap = JSON.stringify([
    payeeName, date, note, gsa !== null, cardImport !== null,
    lines.map(({ key: _key, ...rest }) => rest),
  ]);
  const [initialClaimSnap] = useState(claimSnap);
  const claimDirty = claimSnap !== initialClaimSnap;
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const kept = { payeeName, date, note, lines, currency };
  // a snapped receipt is already saved and waits in the list, so only a new claim is kept here
  const unfinished = useFormDraft({
    form: 'expense-claim', workspaceId, open: !draft, dirty: claimDirty, value: kept,
    // the amounts were typed in that currency, so a draft in another one cannot be taken back
    valid: (v: unknown): v is typeof kept => keptWith(v, ['payeeName', 'date', 'note'], 'lines') && v.currency === currency,
    restore: v => { setPayeeName(v.payeeName); setDate(v.date); setNote(v.note); setLines(v.lines.map(l => ({ ...blankLine(), ...l }))); },
  });
  const requestClose = useGuardedClose(claimDirty, t('expenseClaims.expenseClaim'), () => { unfinished.clear(); onClose(); });
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const worked = lines.map(l => toClaimLine(l, currency));
  const claimLines: ClaimLine[] = worked.map(w => w.line);
  const total = claimLines.reduce((sum, l) => sum + (l.amountCents > 0 ? l.amountCents : 0), 0);
  const problem = worked.find(w => w.problem)?.problem || claimProblem({ payeeName, date, lines: claimLines });
  const setLine = (key: string, change: Partial<DraftLine>) => setLines(prev => prev.map(l => (l.key === key ? { ...l, ...change } : l)));
  // A-75/A-76: the dated rate table suggests the rate for the claim's date and the line's country.
  // It fills the field only while the field is empty (and only in the claim's own currency and the
  // line's own distance unit) — what the person types is what the claim records.
  // A-107: the imported row for the locality this line picked (exact "Destination, ST"), if any.
  const gsaRowsFor = (l: DraftLine): PerDiemRow[] => {
    if (!gsa || l.kind !== 'perDiem' || l.country !== 'US') return [];
    const locality = findGsaLocality(gsa.read.localities, l.locality);
    if (!locality) return [];
    const label = gsaLocalityLabel(locality);
    return gsa.rows.filter(r => r.area.startsWith(`${label} locality`));
  };
  const suggestionFor = (l: DraftLine, onDate = date) => {
    if (!l.country) return null;
    const country = l.country as RateCountry;
    return l.kind === 'mileage'
      ? mileageRateFor({ country, date: onDate, unit: l.unit, currency })
      : l.kind === 'perDiem'
        ? perDiemRateFor({ country, date: onDate, currency, extraRows: gsaRowsFor(l) })
        : null;
  };
  const suggestionRate = (s: ReturnType<typeof suggestionFor>): string => {
    if (!s || !s.matchesCurrency) return '';
    if ('matchesUnit' in s && !s.matchesUnit) return '';
    return 'rateText' in s ? s.rateText : s.dailyText;
  };
  const withTableRate = (l: DraftLine, change: Partial<DraftLine>): Partial<DraftLine> => {
    const next = { ...l, ...change };
    if (next.kind === 'expense' || (change.rate !== undefined ? change.rate : next.rate)) return change;
    const fill = suggestionRate(suggestionFor(next));
    return fill ? { ...change, rate: fill } : change;
  };
  const setDateAndPrefill = (value: string) => {
    setDate(value);
    setLines(prev => prev.map(l => {
      if (l.kind === 'expense' || l.rate) return l;
      const fill = suggestionRate(suggestionFor(l, value));
      return fill ? { ...l, rate: fill } : l;
    }));
  };
  // switching a line to mileage or per diem fills in the rate used last time
  const setKind = (key: string, kind: ClaimLineKind) => {
    const remembered = savedRates(currency);
    setLines(prev => prev.map(l => {
      if (l.key !== key) return l;
      const change: Partial<DraftLine> = kind === 'mileage'
        ? { kind, rate: remembered.mileageRate || '', unit: remembered.unit || 'km' }
        : kind === 'perDiem'
          ? { kind, rate: remembered.dailyRate || '' }
          : { kind, rate: '' };
      return { ...l, ...withTableRate(l, change) };
    }));
  };

  // A-107: read the GSA fiscal-year file (saved as CSV) for this claim's locality rates.
  // A file that does not read cleanly imports nothing and says why; a rate already typed is
  // never overwritten — only empty US per-diem lines with their locality picked are filled.
  const onGsaFile = async (file: File | undefined) => {
    if (!file) return;
    const seq = ++gsaReadSeqRef.current;
    setGsaProblem('');
    try {
      const text = await file.text();
      if (gsaReadSeqRef.current !== seq) return;
      const read = readGsaPerDiemCsv(text);
      const rows = gsaLocalitiesToPerDiemRows(read.localities, getLocalDateISO());
      setGsa({ read, rows, fileName: file.name });
      setLines(prev => prev.map(l => {
        if (l.kind !== 'perDiem' || l.country !== 'US' || l.rate) return l;
        const locality = findGsaLocality(read.localities, l.locality);
        if (!locality) return l;
        const label = gsaLocalityLabel(locality);
        const suggestion = perDiemRateFor({ country: 'US', date, currency, extraRows: rows.filter(r => r.area.startsWith(`${label} locality`)) });
        return suggestion && suggestion.matchesCurrency ? { ...l, rate: suggestion.dailyText } : l;
      }));
    } catch (err) {
      if (gsaReadSeqRef.current !== seq) return;
      setGsa(null);
      setGsaProblem(err instanceof Error ? err.message : String(err));
    }
  };

  // A-134: read a corporate card CSV statement into ordinary editable expense lines on this claim.
  const onCardStatementFile = async (file: File | undefined) => {
    if (!file) return;
    const seq = ++cardReadSeqRef.current;
    setCardProblem('');
    try {
      const text = await file.text();
      if (cardReadSeqRef.current !== seq) return;
      const result = parseCorporateCardCsv(text, { claimCurrency: currency, existingBills: bills });
      setCardImport({ result, fileName: file.name });
      setDate(result.statementDate);
      const holder = result.charges.find(c => c.cardholder)?.cardholder;
      if (holder && !payeeName.trim()) setPayeeName(holder);
      setLines(prev => {
        const defaultAccount = prev[prev.length - 1]?.accountId || expenseAccounts[0]?.id || '';
        const imported: DraftLine[] = result.charges.map(c => ({
          ...blankLine(defaultAccount),
          description: c.description,
          amount: c.amountText,
        }));
        const keep = prev.filter(l => l.description.trim() || l.amount.trim() || l.kind !== 'expense');
        return keep.length > 0 ? [...keep, ...imported] : imported;
      });
    } catch (err) {
      if (cardReadSeqRef.current !== seq) return;
      setCardImport(null);
      setCardProblem(err instanceof Error ? err.message : String(err));
    }
  };

  const submit = async () => {
    if (problem || saving) return;
    setSaving(true);
    try {
      const saved = await onSubmit({ payeeName: payeeName.trim(), date, lines: claimLines.filter(l => l.description.trim() || l.amountCents), note });
      if (!saved) return;
      unfinished.clear();
      saveRates(lines, currency);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{draft ? t('expenseClaims.whoPaidReceipt') : t('expenseClaims.newExpenseClaim')}</h2>
          <button type="button" onClick={requestClose} aria-label={t('expenseClaims.closeExpenseClaim')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]"><X aria-hidden="true" className="w-5 h-5" /></button>
        </div>
        {unfinished.banner}
        <div className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('expenseClaims.whoPaid')}</span>
              <input list="claim-people" aria-label={t('expenseClaims.whoPaid')} value={payeeName} onChange={e => setPayeeName(e.target.value)} placeholder={t('expenseClaims.name')} className={['input-field', field].filter(Boolean).join(' ')} />
              <datalist id="claim-places">{places.map(p => <option key={p} value={p} />)}</datalist>
              <datalist id="claim-people">{people.map(p => <option key={p} value={p} />)}</datalist>
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('expenseClaims.paid')}</span>
              <input type="date" value={date} onChange={e => setDateAndPrefill(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-[var(--muted)]">{t('expenseClaims.whatWasPaid')}</legend>
            {lines.map((l, i) => (
              <div key={l.key} className="space-y-1.5 border-b border-[var(--line)] pb-2 last:border-0">
                <div className="grid grid-cols-[6.5rem_1fr_1fr_7rem_auto] gap-2 items-center">
                  <select aria-label={t('expenseClaims.kindLine', { i: i + 1 })} value={l.kind} onChange={e => setKind(l.key, e.target.value as ClaimLineKind)} className={['input-field', field].filter(Boolean).join(' ')}>
                    <option value="expense">{t('expenseClaims.expense')}</option>
                    <option value="mileage">{t('expenseClaims.mileage')}</option>
                    <option value="perDiem">{t('expenseClaims.perDiem')}</option>
                  </select>
                  <input aria-label={t('expenseClaims.whatLine', { i: i + 1 })} value={l.description} onChange={e => setLine(l.key, { description: e.target.value })}
                    placeholder={l.kind === 'expense' ? t('expenseClaims.taxiClient') : t('expenseClaims.clientVisit')} className={['input-field', field].filter(Boolean).join(' ')} />
                  <select aria-label={t('expenseClaims.categoryLine', { i: i + 1 })} value={l.accountId} onChange={e => setLine(l.key, { accountId: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                    <option value="">{t('expenseClaims.category')}</option>
                    {expenseAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  {l.kind === 'expense' ? (
                    <input aria-label={t('expenseClaims.amountLine', { i: i + 1 })} inputMode="decimal" value={l.amount} onChange={e => setLine(l.key, { amount: e.target.value })} placeholder="0.00" className={`input-field ${field} text-right font-mono`} />
                  ) : (
                    <output aria-label={t('expenseClaims.amountLine', { i: i + 1 })} className="text-right font-mono px-1">{formatCurrency(worked[i].line.amountCents, currency)}</output>
                  )}
                  <button type="button" onClick={() => setLines(prev => (prev.length > 1 ? prev.filter(x => x.key !== l.key) : prev))} aria-label={t('expenseClaims.removeLine', { i: i + 1 })} className="p-1 text-[var(--muted)] hover:text-[var(--neg)]">
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
                {l.kind === 'mileage' && (
                  <div className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_5rem_4.5rem_6rem] gap-2 items-center pl-[7rem]">
                    <input aria-label={t('expenseClaims.fromLine', { i: i + 1 })} list="claim-places" value={l.from} onChange={e => setLine(l.key, { from: e.target.value })} placeholder={t('expenseClaims.from')} className={['input-field', field].filter(Boolean).join(' ')} />
                    <input aria-label={t('expenseClaims.line', { i: i + 1 })} list="claim-places" value={l.to} onChange={e => setLine(l.key, { to: e.target.value })} placeholder={t('expenseClaims.to')} className={['input-field', field].filter(Boolean).join(' ')} />
                    <input aria-label={t('expenseClaims.distanceLine', { i: i + 1 })} inputMode="decimal" value={l.distance} onChange={e => setLine(l.key, { distance: e.target.value })} placeholder="0" className={`input-field ${field} text-right font-mono`} />
                    <select aria-label={t('expenseClaims.unitLine', { i: i + 1 })} value={l.unit} onChange={e => setLine(l.key, withTableRate(l, { unit: e.target.value as DistanceUnit }))} className={['input-field', field].filter(Boolean).join(' ')}>
                      <option value="km">km</option>
                      <option value="mi">{t('expenseClaims.miles')}</option>
                    </select>
                    <input aria-label={l.unit === 'mi' ? t('expenseClaims.ratePerMileLine', { i: i + 1 }) : t('expenseClaims.ratePerKmLine', { i: i + 1 })} inputMode="decimal" value={l.rate} onChange={e => setLine(l.key, { rate: e.target.value })} placeholder={`${currency}/${l.unit}`} className={`input-field ${field} text-right font-mono`} />
                  </div>
                )}
                {l.kind === 'perDiem' && (
                  <div className="grid grid-cols-2 sm:grid-cols-[5rem_7rem] gap-2 items-center pl-[7rem]">
                    <input aria-label={t('expenseClaims.daysLine', { i: i + 1 })} inputMode="decimal" value={l.days} onChange={e => setLine(l.key, { days: e.target.value })} placeholder={t('expenseClaims.days')} className={`input-field ${field} text-right font-mono`} />
                    <input aria-label={t('expenseClaims.dailyRateLine', { i: i + 1 })} inputMode="decimal" value={l.rate} onChange={e => setLine(l.key, { rate: e.target.value })} placeholder={t('expenseClaims.day', { currency })} className={`input-field ${field} text-right font-mono`} />
                  </div>
                )}
                {(l.kind === 'mileage' || l.kind === 'perDiem') && (
                  <div className="flex flex-wrap items-center gap-2 pl-[7rem]">
                    <select aria-label={t('expenseClaims.countryLine', { i: i + 1 })} value={l.country} onChange={e => setLine(l.key, withTableRate(l, { country: e.target.value }))} className={`input-field ${field} w-auto`}>
                      <option value="">{t('expenseClaims.country')}</option>
                      {(Object.keys(COUNTRY_NAMES) as RateCountry[]).map(c => <option key={c} value={c}>{COUNTRY_NAMES[c]}</option>)}
                    </select>
                    {l.kind === 'perDiem' && l.country === 'US' && gsa && (
                      <>
                        <input aria-label={t('expenseClaims.gsaLocalityLine', { i: i + 1 })} list="claim-gsa-localities" value={l.locality}
                          onChange={e => setLine(l.key, withTableRate(l, { locality: e.target.value }))}
                          placeholder={t('expenseClaims.localityGsa')} className={`input-field ${field} w-auto`} />
                        <datalist id="claim-gsa-localities">{gsa.read.localities.map(loc => <option key={`${loc.state}-${loc.destination}-${loc.county}`} value={gsaLocalityLabel(loc)} />)}</datalist>
                      </>
                    )}
                    <p className="text-xs text-[var(--muted)] flex-1 min-w-[12rem]" role="note">
                      {l.kind === 'perDiem' && l.country === 'US' && gsa && l.locality.trim() && !findGsaLocality(gsa.read.localities, l.locality) ? t('expenseClaims.notLocalityImportedFyFile', { locality: l.locality.trim(), fiscalYear: gsa.read.fiscalYear }) : suggestionFor(l) ? rateSuggestionText(suggestionFor(l)!, date) : l.country ? t('expenseClaims.noTableRowTypeRate', { countryNames: COUNTRY_NAMES[l.country as RateCountry] || l.country, date: formatDate(date) }) : t('expenseClaims.chooseCountrySuggestDatedRate')}
                    </p>
                  </div>
                )}
              </div>
            ))}
            <button type="button" onClick={() => setLines(prev => [...prev, blankLine(prev[prev.length - 1]?.accountId || '')])}
              className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">{t('expenseClaims.addLine')}</button>
          </fieldset>
          <div className="space-y-1">
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('expenseClaims.importCorporateCardStatementCsv')}</span>
              <input aria-label={t('expenseClaims.corporateCardStatementCsv')} type="file" accept=".csv,text/csv" className={field}
                onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void onCardStatementFile(file); }} />
            </label>
            {cardImport ? (
              <p className="text-xs text-[var(--muted)]" role="status">
                {cardImport.result.charges.length === 1 ? cardImport.result.skippedCreditsCount > 0 ? t('expenseClaims.imported1ChargeFromCard', { fileName: cardImport.fileName, skippedCreditsCount: cardImport.result.skippedCreditsCount }) : t('expenseClaims.imported1ChargeFrom', { fileName: cardImport.fileName }) : cardImport.result.skippedCreditsCount > 0 ? t('expenseClaims.importedChargesFromCardPayment', { count: cardImport.result.charges.length, fileName: cardImport.fileName, skippedCreditsCount: cardImport.result.skippedCreditsCount }) : t('expenseClaims.importedChargesFrom', { count: cardImport.result.charges.length, fileName: cardImport.fileName })}{cardImport.result.duplicateCount > 0 ? ` ${t('expenseClaims.possibleDuplicateSAlreadyClaim', { duplicateCount: cardImport.result.duplicateCount, filter: cardImport.result.charges.filter(c => c.duplicateOf).map(c => `${c.description} [${c.duplicateOf}]`).join('; ') })} ` : '. '}{t('expenseClaims.reviewCategoriesBeforeSubmitting')}
              </p>
            ) : (
              <p className="text-xs text-[var(--muted)]">{t('expenseClaims.loadCardStatementRowsDate', { currency })}</p>
            )}
            {cardProblem && <p role="alert" className="text-xs text-[var(--neg)]">{cardProblem}</p>}
          </div>
          {lines.some(l => l.kind === 'perDiem') && (
            <div className="space-y-1">
              <label className="block">
                <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('expenseClaims.usLocalityRatesGsaPer')}</span>
                <input aria-label={t('expenseClaims.gsaPerDiemRatesCsv')} type="file" accept=".csv,text/csv" className={field}
                  onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void onGsaFile(file); }} />
              </label>
              {gsa
                ? <p className="text-xs text-[var(--muted)]" role="status">
                  {gsa.read.localities.length} {t('expenseClaims.fyLocalitiesReadFromPick', { fiscalYear: gsa.read.fiscalYear, fileName: gsa.fileName })}
                </p>
                : <p className="text-xs text-[var(--muted)]">{t('expenseClaims.listedUsLocalityNotStandard')}</p>}
              {gsaProblem && <p role="alert" className="text-xs text-[var(--neg)]">{gsaProblem}</p>}
            </div>
          )}
          <label className="block">
            <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('expenseClaims.noteOptional')}</span>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={t('expenseClaims.clientVisitReceiptsSharedFolder')} className={['input-field', field].filter(Boolean).join(' ')} />
          </label>
          {problem && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          <div className="flex items-center justify-between">
            <span className="font-semibold">{t('expenseClaims.total', { amount: formatCurrency(total, currency) })}</span>
            <div className="flex gap-2">
              <button type="button" onClick={requestClose} className="px-3 py-2 text-[var(--muted)] link-affordance">{t('billApproval.cancel')}</button>
              <button type="button" onClick={() => void submit()} disabled={Boolean(problem) || saving}
                className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--on-brass)] font-semibold disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">{saving ? t('expenseClaims.submitting') : t('expenseClaims.submitApproval')}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
