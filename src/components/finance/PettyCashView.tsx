/**
 * Petty cash (A-3, K-31, AI #3): the cash box and the three things it posts.
 *
 * The box is one of the workspace's own cash-type accounts — there is no petty cash collection
 * and no new table; "cash in the box" is what the ledger says that account holds. Spending,
 * topping up from a bank and a count all go through `POST /api/v1/transactions`, the same route
 * every posting screen uses, so the server validates the entry and the period lock and the role
 * apply (`src/lib/pettyCash.ts` holds the pure maths and the refusals in plain words). The screen
 * never invents an account: the pickers list the workspace's own chart and an action is refused
 * when the right account is missing. Which account is the box (and where a count difference goes)
 * is a browser preference per workspace, like the dashboard layout — it is not money.
 *
 * Viewer role: can read everything, posts nothing.
 */
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { RowTable } from '../ui/RowTable';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ArrowDownToLine, ClipboardCheck, ReceiptText, Wallet } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatDate, cn, formatCurrency, getLocalDateISO, isAmountText, parseAmountToCents } from '../../lib/utils';
import { EmptyState } from '../ui/EmptyState';
import {
  boxSentence,
  countProblem,
  createPettyCashCountEntry,
  createPettyCashSpendEntry,
  createPettyCashTopUpEntry,
  overShortChoices,
  pettyCashBalanceCents,
  pettyCashBoxChoices,
  pettyCashCategoryChoices,
  pettyCashMovements,
  spendProblem,
  topUpProblem,
} from '../../lib/pettyCash';
import type { ChartAccount, Transaction } from '../../types';
import { useBalanceEntries } from '../../hooks/useBalanceEntries';

import { BRAND_NAME } from '../../config/brand';
import { runCommand, writeWasAccepted } from '../../lib/runCommand';
import { useReportText } from '../reporting/useReportText';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
const inputClass = 'w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';
const labelClass = 'block text-xs font-semibold text-[var(--muted)] mb-1';
const buttonClass = 'px-4 py-2 rounded-lg bg-[var(--text)] text-[var(--surface)] text-sm font-bold disabled:opacity-50';

const accountLabel = (a: ChartAccount) => (a.code ? `${a.code} · ${a.name}` : a.name);

/** Which account is the box and where a count difference goes — a browser note, not money. */
interface BoxPreference {
  boxAccountId?: string;
  overShortAccountId?: string;
}

const preferenceKey = (workspaceId: string) => `lf_petty_cash_${workspaceId}`;

function readPreference(workspaceId: string): BoxPreference {
  try {
    return JSON.parse(localStorage.getItem(preferenceKey(workspaceId)) || '{}') as BoxPreference;
  } catch {
    return {};
  }
}

function writePreference(workspaceId: string, preference: BoxPreference) {
  try {
    localStorage.setItem(preferenceKey(workspaceId), JSON.stringify(preference));
  } catch {
    // a full or blocked localStorage only loses the convenience of remembering the pick
  }
}

/**
 * Post one entry through the ordinary server route. Nothing is written when the server refuses
 * (a locked period, a balance that is off, a missing account), and the refusal is thrown in the
 * server's own words.
 */
async function postEntry(transaction: Partial<Transaction>): Promise<string> {
  const id = `tx_petty_${crypto.randomUUID()}`;
  try {
    await runCommand({
      path: '/api/v1/transactions',
      method: 'POST',
      // the entry's own id is the idempotency key: a retry posts one entry, not two
      headers: { 'x-operation-id': id },
      body: {
        transaction: {
          ...transaction,
          id,
          isCleared: false,
          schemaVersion: '1.1',
          createdAt: new Date().toISOString(),
        },
      },
    });
  } catch (error) {
    // A cut-off answer is not a failed spend. The entry is committed; showing the error would leave the
    // amount in the form and invite a second click, which posts a second spend under a fresh id.
    if (!writeWasAccepted(error)) throw error;
  }
  return id;
}

export default function PettyCashView() {
  const t = useArea(financeWords);
  const reportText = useReportText();
  // transactions and accounts are core collections: they load when the workspace opens
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const role = useCurrentRole();
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const workspace = getCurrentWorkspace();
  const workspaceId = workspace?.id || '';
  const currency = useBookCurrency();
  const money = (cents: number) => formatCurrency(cents, currency);
  const canWrite = role !== 'viewer';

  // the memos depend on the stored references themselves (a fresh `|| []` would rebuild them)
  const boxes = useMemo(() => pettyCashBoxChoices(accounts || []), [accounts]);
  const categories = useMemo(() => pettyCashCategoryChoices(accounts || []), [accounts]);
  const overShortAccounts = useMemo(() => overShortChoices(accounts || []), [accounts]);
  const chart = accounts || [];
  const ledger = transactions || [];

  const [preference, setPreference] = useState<BoxPreference>(() => readPreference(workspaceId));
  const boxAccountId = boxes.some(a => a.id === preference.boxAccountId) ? preference.boxAccountId || '' : '';
  const box = chart.find(a => a.id === boxAccountId);

  const today = getLocalDateISO();
  const [spend, setSpend] = useState({ amount: '', categoryAccountId: '', note: '', receipt: '', date: today });
  const [topUp, setTopUp] = useState({ amount: '', bankAccountId: '', date: today });
  const [count, setCount] = useState({ counted: '', date: today });
  const [refusals, setRefusals] = useState<Record<string, string | null>>({});
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<'spend' | 'top-up' | 'count' | null>(null);

  // L-123 step 3c: the box's balance reads the server's sum through the oldest loaded day (the movements stay the loaded entries)
  const { entries: balanceLedger } = useBalanceEntries(ledger, undefined, workspaceId || undefined);
  const balance = box ? pettyCashBalanceCents(box.id, balanceLedger, currency) : 0;
  const movements = useMemo(
    () => (boxAccountId ? pettyCashMovements(boxAccountId, transactions || [], currency).slice(0, 20) : []),
    [boxAccountId, transactions, currency],
  );

  const remember = (patch: BoxPreference) => {
    const next = { ...preference, ...patch };
    setPreference(next);
    if (workspaceId) writePreference(workspaceId, next);
  };

  const refuse = (form: string, problem: string | null) => setRefusals(current => ({ ...current, [form]: problem }));

  const spendDraft = {
    boxAccountId,
    categoryAccountId: spend.categoryAccountId,
    amountCents: spend.amount.trim() && isAmountText(spend.amount, { complete: true }) ? parseAmountToCents(spend.amount, { currency }) : 0,
    date: spend.date,
    note: spend.note,
    receipt: spend.receipt,
  };
  const topUpDraft = {
    boxAccountId,
    bankAccountId: topUp.bankAccountId,
    amountCents: topUp.amount.trim() && isAmountText(topUp.amount, { complete: true }) ? parseAmountToCents(topUp.amount, { currency }) : 0,
    date: topUp.date,
  };
  // a typo is no count: NaN is refused by countProblem, where 0 would record the whole balance as short
  const countedCents = count.counted.trim() && isAmountText(count.counted, { complete: true }) ? parseAmountToCents(count.counted, { currency }) : Number.NaN;
  const countDraft = {
    boxAccountId,
    overShortAccountId: overShortAccounts.some(a => a.id === preference.overShortAccountId) ? preference.overShortAccountId || '' : '',
    countedCents,
    date: count.date,
  };
  const countDiff = Number.isInteger(countedCents) && box ? countedCents - balance : null;

  const recordSpend = async () => {
    const problem = spendProblem(spendDraft, chart);
    if (problem) { refuse('spend', problem); return; }
    const category = chart.find(a => a.id === spendDraft.categoryAccountId);
    if (!box || !category) return;
    setBusy(true);
    setBusyAction('spend');
    try {
      await postEntry(createPettyCashSpendEntry({
        workspaceId, uid: workspace?.uid, currency, draft: spendDraft, box, category,
      }));
      const said = t('pettyCashView.spentFrom', { amount: money(spendDraft.amountCents), name: box.name, name2: category.name });
      setNotice(said);
      toast.success(said);
      setSpend(current => ({ ...current, amount: '', note: '', receipt: '' }));
      refuse('spend', null);
    } catch (error) {
      refuse('spend', error instanceof Error ? error.message : t('loansView.entryWasRefused'));
    } finally {
      setBusy(false);
      setBusyAction(null);
    }
  };

  const recordTopUp = async () => {
    const problem = topUpProblem(topUpDraft, chart);
    if (problem) { refuse('top-up', problem); return; }
    const bank = chart.find(a => a.id === topUpDraft.bankAccountId);
    if (!box || !bank) return;
    setBusy(true);
    setBusyAction('top-up');
    try {
      await postEntry(createPettyCashTopUpEntry({
        workspaceId, uid: workspace?.uid, currency, draft: topUpDraft, box, bank,
      }));
      const said = t('pettyCashView.movedFromInto', { amount: money(topUpDraft.amountCents), name: bank.name, name2: box.name });
      setNotice(said);
      toast.success(said);
      setTopUp(current => ({ ...current, amount: '' }));
      refuse('top-up', null);
    } catch (error) {
      refuse('top-up', error instanceof Error ? error.message : t('loansView.entryWasRefused'));
    } finally {
      setBusy(false);
      setBusyAction(null);
    }
  };

  const recordCount = async () => {
    const problem = countProblem(countDraft, chart);
    if (problem) { refuse('count', problem); return; }
    const overShort = chart.find(a => a.id === countDraft.overShortAccountId);
    if (!box || !overShort) return;
    const entry = createPettyCashCountEntry({
      workspaceId, uid: workspace?.uid, currency, draft: countDraft, box, overShort, bookCents: balance, money,
    });
    if (!entry) {
      const said = t('pettyCashView.countAgreesBooksNothingPost');
      setNotice(said);
      toast.success(said);
      refuse('count', null);
      return;
    }
    setBusy(true);
    setBusyAction('count');
    try {
      await postEntry(entry);
      const diff = countDraft.countedCents - balance;
      const said = t(diff < 0 ? 'pettyCashView.countRecordedShortBooked' : 'pettyCashView.countRecordedOverBooked', { amount: money(Math.abs(diff)), name: overShort.name });
      setNotice(said);
      toast.success(said);
      setCount(current => ({ ...current, counted: '' }));
      refuse('count', null);
    } catch (error) {
      refuse('count', error instanceof Error ? error.message : t('loansView.entryWasRefused'));
    } finally {
      setBusy(false);
      setBusyAction(null);
    }
  };

  const heading = (
    <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
      <Wallet className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {t('pettyCashView.pettyCash')}
    </h1>
  );

  if (!boxes.length) {
    return (
      <div className="h-full overflow-auto p-6 md:p-8 space-y-4" id="petty-cash-view">
        {/* every screen has its page heading, the empty one too */}
        <div className="max-w-5xl mx-auto">{heading}</div>
        <div className="max-w-5xl mx-auto">
          <EmptyState
            title={t('pettyCashView.noCashAccountPettyCash')}
            description={t('pettyCashView.pettyCashBoxOneWorkspaces', { product: BRAND_NAME })}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-6 md:p-8" id="petty-cash-view">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div>
            {heading}
            <p className="text-sm text-[var(--muted)] mt-1">
              {t('pettyCashView.boxOneWorkspacesOwnCash')}
            </p>
          </div>
          <div className="min-w-[16rem]">
            <label htmlFor="petty-cash-box" className={labelClass}>{t('pettyCashView.pettyCashAccount')}</label>
            <select
              id="petty-cash-box"
              value={boxAccountId}
              onChange={e => remember({ boxAccountId: e.target.value || undefined })}
              className={['input-field', inputClass].filter(Boolean).join(' ')}
            >
              <option value="">{t('pettyCashView.chooseCashAccountBox')}</option>
              {boxes.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
            </select>
          </div>
        </div>

        {!box && (
          <EmptyState
            title={t('pettyCashView.chooseBox')}
            description={t('pettyCashView.pickWhichCashAccountPetty')}
          />
        )}

        {box && (
          <>
            <section aria-labelledby="petty-cash-balance" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5">
              <h2 id="petty-cash-balance" className="text-sm font-semibold text-[var(--muted)]">{t('pettyCashView.cashBoxBooks')}</h2>
              <p className="text-3xl font-bold tabular-nums text-[var(--text)] mt-1">{money(balance)}</p>
              <p className="text-sm text-[var(--muted)] mt-1">{boxSentence(box, balance, money)} {t('pettyCashView.countBelowSettlesAnyDifference')}</p>
            </section>

            {notice && <p role="status" className="text-sm text-[var(--text)]">{notice}</p>}

            {canWrite && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <section aria-labelledby="petty-cash-spend" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
                  <h2 id="petty-cash-spend" className="text-base font-semibold text-[var(--text)] flex items-center gap-2">
                    <ReceiptText className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" /> {t('pettyCashView.spendFromPettyCash')}
                  </h2>
                  {!categories.length && (
                    <p role="alert" className="text-sm text-[var(--warn)] flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 mt-0.5" aria-hidden="true" />
                      <span>{t('pettyCashView.workspaceHasNoExpenseAccount', { product: BRAND_NAME })}</span>
                    </p>
                  )}
                  <div>
                    <label htmlFor="petty-spend-amount" className={labelClass}>{t('creditActionDialog.amount')}</label>
                    <input id="petty-spend-amount" inputMode="decimal" value={spend.amount} onChange={e => setSpend(c => ({ ...c, amount: e.target.value }))} placeholder="0.00" className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  <div>
                    <label htmlFor="petty-spend-category" className={labelClass}>{t('pettyCashView.categoryExpenseAccount')}</label>
                    <select id="petty-spend-category" value={spend.categoryAccountId} onChange={e => setSpend(c => ({ ...c, categoryAccountId: e.target.value }))} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                      <option value="">{t('loansView.chooseAccount')}</option>
                      {categories.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="petty-spend-note" className={labelClass}>{t('pettyCashView.note')}</label>
                    <input id="petty-spend-note" value={spend.note} onChange={e => setSpend(c => ({ ...c, note: e.target.value }))} placeholder={t('pettyCashView.eGStamps')} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  <div>
                    <label htmlFor="petty-spend-receipt" className={labelClass}>{t('pettyCashView.receiptNumberOptional')}</label>
                    <input id="petty-spend-receipt" value={spend.receipt} onChange={e => setSpend(c => ({ ...c, receipt: e.target.value }))} placeholder={t('pettyCashView.eGPc0042')} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  <div>
                    <label htmlFor="petty-spend-date" className={labelClass}>{t('creditActionDialog.date')}</label>
                    <input id="petty-spend-date" type="date" value={spend.date} onChange={e => setSpend(c => ({ ...c, date: e.target.value }))} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  {refusals['spend'] && <p role="alert" className="text-sm text-[var(--neg)]">{refusals['spend']}</p>}
                  <button type="button" disabled={busy} aria-label={t('pettyCashView.recordSpending')} onClick={recordSpend} className={buttonClass}>{busy && busyAction === 'spend' ? t('pettyCashView.saving') : t('pettyCashView.recordSpending')}</button>
                </section>

                <section aria-labelledby="petty-cash-top-up" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
                  <h2 id="petty-cash-top-up" className="text-base font-semibold text-[var(--text)] flex items-center gap-2">
                    <ArrowDownToLine className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" /> {t('pettyCashView.topUpFromBank')}
                  </h2>
                  <div>
                    <label htmlFor="petty-topup-amount" className={labelClass}>{t('creditActionDialog.amount')}</label>
                    <input id="petty-topup-amount" inputMode="decimal" value={topUp.amount} onChange={e => setTopUp(c => ({ ...c, amount: e.target.value }))} placeholder="0.00" className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  <div>
                    <label htmlFor="petty-topup-bank" className={labelClass}>{t('pettyCashView.fromBankAccount')}</label>
                    <select id="petty-topup-bank" value={topUp.bankAccountId} onChange={e => setTopUp(c => ({ ...c, bankAccountId: e.target.value }))} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                      <option value="">{t('loansView.chooseAccount')}</option>
                      {boxes.filter(a => a.id !== box.id).map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="petty-topup-date" className={labelClass}>{t('creditActionDialog.date')}</label>
                    <input id="petty-topup-date" type="date" value={topUp.date} onChange={e => setTopUp(c => ({ ...c, date: e.target.value }))} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  {refusals['top-up'] && <p role="alert" className="text-sm text-[var(--neg)]">{refusals['top-up']}</p>}
                  <button type="button" disabled={busy} aria-label={t('pettyCashView.recordTopUp')} onClick={recordTopUp} className={buttonClass}>{busy && busyAction === 'top-up' ? t('pettyCashView.saving') : t('pettyCashView.recordTopUp')}</button>
                </section>

                <section aria-labelledby="petty-cash-count" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
                  <h2 id="petty-cash-count" className="text-base font-semibold text-[var(--text)] flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" /> {t('pettyCashView.countBox')}
                  </h2>
                  <div>
                    <label htmlFor="petty-count-amount" className={labelClass}>{t('pettyCashView.cashBoxCounted')}</label>
                    <input id="petty-count-amount" inputMode="decimal" value={count.counted} onChange={e => setCount(c => ({ ...c, counted: e.target.value }))} placeholder="0.00" className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  <div>
                    <label htmlFor="petty-count-overshort" className={labelClass}>{t('pettyCashView.overShortAccount')}</label>
                    <select id="petty-count-overshort" value={countDraft.overShortAccountId} onChange={e => remember({ overShortAccountId: e.target.value || undefined })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                      <option value="">{t('pettyCashView.chooseExpenseAccount')}</option>
                      {overShortAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="petty-count-date" className={labelClass}>{t('creditActionDialog.date')}</label>
                    <input id="petty-count-date" type="date" value={count.date} onChange={e => setCount(c => ({ ...c, date: e.target.value }))} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                  </div>
                  {countDiff !== null && (
                    <p className={cn('text-sm font-medium', countDiff === 0 ? 'text-[var(--pos)]' : 'text-[var(--warn)]')}>
                      {countDiff === 0 ? t('pettyCashView.countAgreesBooksNothingPost') : t(countDiff < 0 ? 'pettyCashView.shortBooksSay' : 'pettyCashView.overBooksSay', { amount: money(Math.abs(countDiff)), amount2: money(balance) })}
                    </p>
                  )}
                  {refusals['count'] && <p role="alert" className="text-sm text-[var(--neg)]">{refusals['count']}</p>}
                  <button type="button" disabled={busy} aria-label={t('pettyCashView.recordCount')} onClick={recordCount} className={buttonClass}>{busy && busyAction === 'count' ? t('pettyCashView.saving') : t('pettyCashView.recordCount')}</button>
                </section>
              </div>
            )}

            <section aria-labelledby="petty-cash-movements" className="space-y-2">
              <h2 id="petty-cash-movements" className="text-base font-semibold text-[var(--text)]">{t('pettyCashView.latestMovementsBox')}</h2>
              {movements.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{t('pettyCashView.nothingHasTouchedYetTop', { name: box.name })}</p>
              ) : (
                // a table that can scroll sideways is a focusable, labelled region
                <div className="overflow-x-auto rounded-xl border border-[var(--line)]" role="region" aria-label={t('pettyCashView.latestMovementsPettyCashBox')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                  <RowTable
                    caption={
                      <>
                        {t('pettyCashView.lastPostedEntriesMovedMoney', { count: movements.length, name: box.name })}
                      </>
                    }
                    captionClassName="sr-only"
                    tableClassName="w-full border-collapse text-sm tabular-nums"
                    headRowClassName="bg-[var(--ink)]"
                    bodyClassName=""
                    rowClassName="border-t border-[var(--line)]"
                    rows={movements}
                    rowKey={(m) => m.transaction.id}
                    rowHeaderClassName="font-normal text-start"
                    columns={[
                      { header: reportText('r.rov.col.date', 'Date'), headClassName: 'p-3 text-left whitespace-nowrap', className: 'p-3 whitespace-nowrap', cell: (m) => formatDate(m.transaction.date) },
                      { header: reportText('r.col-what', 'What'), headClassName: 'p-3 text-left', className: 'p-3', cell: (m) => m.transaction.description || '—' },
                      { header: reportText('r.reference', 'Reference'), headClassName: 'p-3 text-left', className: 'p-3 whitespace-nowrap', cell: (m) => m.transaction.reference || '—' },
                      {
                        header: reportText('r.col-in-out-box', 'In / out of the box'),
                        headClassName: 'p-3 text-right whitespace-nowrap',
                        cellProps: (m) => ({ className: cn('p-3 text-right whitespace-nowrap font-medium', m.amountCents < 0 ? 'text-[var(--neg)]' : 'text-[var(--pos)]') }),
                        cell: (m) => money(m.amountCents),
                      },
                    ]}
                  />
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
