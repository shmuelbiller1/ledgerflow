import RepeatEntryForm, { type EntryRepeat } from '../../areas/accounting/ui/RepeatEntryForm';

import { useEntrySearch } from '../../areas/reports/ui/useEntrySearch';
import { normalizeSearchText } from '../../lib/textNormalization';
import { ClearSearchButton } from '../ui/ClearSearchButton';
import { RowTable } from '../ui/RowTable';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, FilePenLine, Paperclip, Printer, Repeat, Undo2 } from 'lucide-react';
import AmendEntryDialog from '../../areas/accounting/ui/AmendEntryDialog';
import { useUIStore } from '../../stores/useUIStore';
import { DisclosureChevron } from '../ui/ExpandableSection';
import { useKeptState } from '../../hooks/useKeptState';
import { JournalEntry } from '../../types';
import { getLocalDateISO, formatDate } from '../../lib/utils';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import PrintLayoutControl from '../reporting/PrintLayoutControl';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { useReportText } from '../reporting/useReportText';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/** A journal entry as the list shows it: what kind it is and how it relates to reversals. */
export type JournalListEntry = JournalEntry & {
  /** a bank deposit: reversing it puts its payments back to waiting */
  deposit?: boolean;
  /** money paid back of a credit: reversing it opens the credit again */
  refund?: boolean;
  /** followed by a record that has its own undo (a pay run, an asset): the entry alone is not reversed */
  undoneElsewhere?: boolean;
  /** 'journal' for one typed in by hand; documents, payments and runs have their own */
  kind?: string;
  isReversal?: boolean;
  reversedBy?: string;
  /** F-21: a corrected copy of another entry, and the links among original, reversal and corrected copy */
  isCorrection?: boolean;
  correctionOf?: string;
  reversalOf?: string;
  amendmentReversalId?: string;
  amendmentCorrectedId?: string;
  /** the latest corrected copy of this original entry */
  amendedBy?: string;
  autoReverseOn?: string;
  /** written in another currency than the books' */
  foreign?: boolean;
  /** an accountant's adjusting entry (BD-03) */
  adjusting?: boolean;
};

interface JournalViewProps {
  journalEntries: JournalListEntry[];
  formatCurrency: (val: number, currency: string) => string;
  canEdit?: boolean;
  onReverse?: (entry: JournalListEntry, date: string, reason: string) => Promise<unknown> | unknown;
  onDuplicate?: (entry: JournalListEntry) => void;
  /** CD-01: record the entry again on days to come; false when it was not saved */
  onRepeat?: (entry: JournalListEntry, repeat: EntryRepeat) => Promise<boolean>;
  /** opens the journal-entry form — the empty list's "Add your first journal entry" action (A-262) */
  onAddEntry?: () => void;
  /** the entries are still loading: show that, not "no entries yet" (CodeRabbit #440) */
  loading?: boolean;
  /** the entries could not be loaded: the screen notice explains it, not an empty-journal claim */
  failed?: boolean;
}

const PAGE = 200;

/** Stable keys for an entry's lines: account and amounts, numbered when the same line repeats. */
function keyedLines<L extends { accountId: string; debit: number; credit: number }>(lines: L[]): Array<{ line: L; key: string }> {
  const seen = new Map<string, number>();
  return lines.map(line => {
    const base = `${line.accountId}|${line.debit}|${line.credit}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { line, key: `${base}|${n}` };
  });
}

/**
 * The general journal (K-05): every entry, newest first, or only the ones typed in by hand. Each
 * opens to its lines; a manual entry can be reversed (a mirror entry on the chosen day, through the
 * server) or duplicated into a new entry. Totals are what the list shows — nothing else is claimed.
 */
export default function JournalView({ journalEntries = [], formatCurrency, canEdit = false, onReverse, onDuplicate, onRepeat, onAddEntry, loading = false, failed = false }: JournalViewProps) {
  const words = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const [manualOnly, setManualOnly] = useState(true);
  const [adjustingOnly, setAdjustingOnly] = useState(false);
  const [search, setSearch] = useKeptState('journal.search', '');
  const [open, setOpen] = useState<string | null>(null);
  const [filesOpenId, setFilesOpenId] = useState<string | null>(null);
  const [reversing, setReversing] = useState<string | null>(null);
  const [amending, setAmending] = useState<JournalListEntry | null>(null);
  const openRecord = useUIStore(s => s.openRecord);
  const [reversingBusy, setReversingBusy] = useState(false);
  const [reverseOn, setReverseOn] = useState(getLocalDateISO());
  const [reason, setReason] = useState('');
  const [repeating, setRepeating] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  const found = useEntrySearch(search);
  const entries = useMemo(() => {
    const q = normalizeSearchText(search.trim());
    return journalEntries
      .filter(e => !manualOnly || e.kind === 'journal' || e.deposit || e.refund) // a deposit or a refund is the person's own action, and undone here
      .filter(e => !adjustingOnly || e.adjusting)
      .filter(e => !q || found?.has(e.id) || [e.description, e.reference, ...e.lines.map(l => l.accountName)].some(t => normalizeSearchText(t).includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [journalEntries, manualOnly, adjustingOnly, search, found]);
  const debits = (e: JournalListEntry) => e.lines.reduce((sum, l) => sum + (l.debit || 0), 0);
  const total = entries.reduce((sum, e) => sum + debits(e), 0);

  // Codex #600 P1: the screen paginates (200 at a time) but the printed journal must carry every
  // matching entry, so the heading's count and debit total reconcile with the printed rows.
  // beforeprint expands the list; afterprint restores the reader's pagination.
  const shownRef = useRef(shown);
  const countRef = useRef(entries.length);
  const savedShown = useRef(shown);
  useEffect(() => { shownRef.current = shown; }, [shown]);
  useEffect(() => { countRef.current = entries.length; }, [entries.length]);
  useEffect(() => {
    const beforePrint = () => { savedShown.current = shownRef.current; setShown(countRef.current); };
    const afterPrint = () => setShown(savedShown.current);
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    return () => { window.removeEventListener('beforeprint', beforePrint); window.removeEventListener('afterprint', afterPrint); };
  }, []);

  return (
    // A-277: the journal is its own print root, so printing from the Ledger tab prints the journal
    // alone (the shared print stylesheet hides the app shell around it).
    <section aria-labelledby="journal-title" data-print-root className="bg-[var(--surface)] border border-[var(--line)] rounded-xl overflow-hidden flex-1 flex flex-col">
      <div className="p-4 border-b border-[var(--line)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-[var(--ink)]">
        <div>
          <h2 id="journal-title" className="text-sm font-bold text-[var(--text)]">{words('journalView.generalJournal')}</h2>
          <p className="text-xs text-[var(--muted)]">{words(entries.length === 1 ? 'journalView.1EntryDebits' : 'journalView.entriesDebits', { count: entries.length, amount: formatCurrency(total, bookCurrency) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {/* A-277: the filters stay on screen; the paper carries the title and the entries */}
          <div data-print-hide className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={manualOnly} onChange={e => { setManualOnly(e.target.checked); setShown(PAGE); }} />
            {words('journalView.entriesTypedHandOnly')}
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={adjustingOnly} onChange={e => { setAdjustingOnly(e.target.checked); setShown(PAGE); }} />
            {words('journalView.adjustingEntriesOnly')}
          </label>
          <label className="flex items-center gap-1.5">
            <span className="sr-only">{words('journalView.searchJournal')}</span>
            <input type="search" value={search} onChange={e => { setSearch(e.target.value); setShown(PAGE); }} placeholder={words('journalView.searchDescriptionReferenceAccount')}
              className="input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)] min-w-[14rem]" />
          </label>
          </div>
          {/* A-277: the paper choice and Print, like the Reports page (both stay off the paper) */}
          <PrintLayoutControl columnCount={3} />
          <button type="button" onClick={() => window.print()} aria-label={words('journalView.printJournal')}
            className="btn-tonal">
            <Printer className="w-4 h-4" aria-hidden="true" /> {words('journalView.print')}
          </button>
        </div>
      </div>

      {entries.length === 0 && loading ? <LoadingState what={words('journalView.journalEntries')} /> : entries.length === 0 && failed ? null : entries.length === 0 ? (() => {
        // Distinguish "the journal is empty" from "the filters hide existing entries" (CodeRabbit
        // #440): the hand-typed action only makes sense when no manual entries exist at all.
        const unfilteredManual = journalEntries.filter(e => !manualOnly || e.kind === 'journal');
        const hidExisting = unfilteredManual.length > 0;
        const title = hidExisting
          ? (manualOnly ? words('journalView.noManualEntriesMatchThese') : words('journalView.noEntriesMatch'))
          : (manualOnly ? words('journalView.noJournalEntriesTypedHand') : words('journalView.noEntriesMatch'));
        return (
          <><EmptyState
            title={title}
            description={hidExisting
              ? words('journalView.entriesExistBeyondTheseFilters')
              : manualOnly
                ? words('journalView.adjustmentsYouTypeYourselfAccruals')
                : words('journalView.chooseAnotherSearchFilterWiden')}
            actionLabel={!hidExisting && manualOnly && canEdit && onAddEntry ? words('journalView.addYourFirstJournalEntry') : undefined}
            onAction={!hidExisting && manualOnly && canEdit ? onAddEntry : undefined}
          />{search.trim() && <ClearSearchButton onClear={() => setSearch('')} />}</>
        );
      })() : (
        <ul className="divide-y divide-[var(--line)]">
          {entries.slice(0, shown).map(e => {
            const isOpen = open === e.id;
            const canReverse = canEdit && (e.kind === 'journal' || e.deposit || e.refund) && !e.undoneElsewhere && !e.isReversal && !e.reversedBy && Boolean(onReverse);
            const canAmend = canEdit && (e.kind === 'journal' || e.kind === 'actual' || e.kind === 'adjustment') && !e.undoneElsewhere && !e.isReversal && !e.isCorrection && !e.reversedBy && !e.amendedBy && !e.deposit && !e.refund;
            const related = [
              e.isReversal ? { role: words('journalView.originalEntry'), id: e.reversalOf } : null,
              !e.isReversal && !e.isCorrection && e.reversedBy ? { role: words('journalView.reversalEntry'), id: e.reversedBy } : null,
              !e.isReversal && !e.isCorrection && e.amendedBy ? { role: words('journalView.correctedEntry'), id: e.amendedBy } : null,
              e.isCorrection ? { role: words('journalView.originalEntry'), id: e.correctionOf } : null,
              e.isCorrection && e.amendmentReversalId ? { role: words('journalView.reversalEntry'), id: e.amendmentReversalId } : null,
              e.isReversal && e.amendmentCorrectedId ? { role: words('journalView.correctedEntry'), id: e.amendmentCorrectedId } : null,
            ].filter((item): item is { role: string; id: string } => Boolean(item?.id));
            return (
              <li key={e.id} className="text-sm">
                <div className="flex flex-wrap items-center gap-x-3 px-4 py-2">
                  <button type="button" onClick={() => setOpen(isOpen ? null : e.id)} aria-expanded={isOpen}
                    aria-label={words(isOpen ? 'journalView.hideLines' : 'journalView.showLines', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })}
                    className="btn-quiet btn-icon">
                    <DisclosureChevron open={isOpen} size={16} className="w-4 h-4" />
                  </button>
                  <span className="font-mono text-xs text-[var(--muted)] w-24 shrink-0">{formatDate(e.date)}</span>
                  <span className="flex-1 basis-32 truncate text-[var(--text)]">
                    {e.description || words('journalView.journalEntry')}
                    {e.reference && e.reference !== e.id && <span className="text-[var(--muted)]"> · {e.reference}</span>}
                    {e.adjusting && <span className="ml-2 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">{words('journalView.adjusting')}</span>}
                    {e.isReversal && <span className="ml-2 text-xs font-semibold text-[var(--warn)] dark:text-[var(--warn)]">{words('journalView.reversal')}</span>}
                    {e.isCorrection && <span className="ml-2 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">{words('journalView.replacement')}</span>}
                    {e.reversedBy && <span className="ml-2 text-xs font-semibold text-[var(--muted)]">{words('journalView.reversed')}</span>}
                    {e.reversedBy && <span className="ml-2 text-xs font-semibold text-[var(--muted)]">{words('journalView.replaced')}</span>}
                    {e.autoReverseOn && !e.reversedBy && <span className="ml-2 text-xs font-semibold text-[var(--muted)]">{words('journalView.reverses', { autoReverseOn: formatDate(e.autoReverseOn) })}</span>}
                  </span>
                  <span className="font-mono font-semibold tabular-nums">{formatCurrency(debits(e), bookCurrency)}</span>
                  <span className="flex ms-auto">
                  <button
                    type="button"
                    onClick={() => setFilesOpenId(prev => (prev === e.id ? null : e.id))}
                    aria-expanded={filesOpenId === e.id}
                    aria-label={words('journalView.files', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })}
                    title={words('journalView.attachedFiles')}
                    className="btn-quiet btn-icon"
                  >
                    <Paperclip className="w-4 h-4" aria-hidden="true" />
                  </button>
                  {canEdit && e.kind === 'journal' && onDuplicate && (
                    <button type="button" onClick={() => onDuplicate(e)} title={words('journalView.newEntrySameLines')} aria-label={words('journalView.duplicate', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })}
                      className="btn-quiet btn-icon"><Copy className="w-4 h-4" aria-hidden="true" /></button>
                  )}
                  {canEdit && e.kind === 'journal' && !e.isReversal && !e.reversedBy && onRepeat && (
                    <button type="button" onClick={() => setRepeating(repeating === e.id ? null : e.id)} aria-expanded={repeating === e.id} title={words('repeatEntry.title')} aria-label={words('repeatEntry.repeat', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })}
                      className="btn-quiet btn-icon"><Repeat className="w-4 h-4" aria-hidden="true" /></button>
                  )}
                  {canAmend && (
                    <button type="button" onClick={() => setAmending(e)} title={words('journalView.amendPostedEntry')}
                      aria-label={words('journalView.amend', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })} className="btn-quiet text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]"><FilePenLine className="w-4 h-4" aria-hidden="true" /><span>{words('journalView.amendAction')}</span></button>
                  )}
                  {canReverse && (
                    <button type="button" onClick={() => { setReversing(e.id); setReverseOn(getLocalDateISO()); setReason(''); }} title={e.deposit ? words('journalView.undoDepositItsPaymentsWait') : e.refund ? words('journalView.undoRefundCreditOpen') : words('journalView.undoMirrorEntry')}
                      aria-label={words('journalView.reverse', { description: e.description || words('journalView.entry'), date: formatDate(e.date) })} className="btn-quiet btn-icon text-[var(--warn)]"><Undo2 className="w-4 h-4" aria-hidden="true" /></button>
                  )}
                  </span>
                </div>
                {related.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 px-4 pb-2 pl-12 text-xs text-[var(--muted)]" data-testid={`entry-links-${e.id}`}>
                    <span>{words('journalView.linkedEntries')}:</span>
                    {related.map(item => (
                      <button key={`${item.role}-${item.id}`} type="button" onClick={() => openRecord({ type: 'transaction', id: item.id })}
                        className="link-affordance font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                        {item.role} {item.id}
                      </button>
                    ))}
                  </div>
                )}
                {repeating === e.id && <RepeatEntryForm foreign={Boolean(e.foreign)} onCancel={() => setRepeating(null)}
                  onSave={async repeat => { if (await onRepeat?.(e, repeat)) setRepeating(null); }} />}
                {reversing === e.id && (
                  <div className="px-4 pb-3 pl-12 flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex items-center gap-1">{words('journalView.reverse2')}
                      <input type="date" value={reverseOn} min={String(e.date).slice(0, 10)} onChange={ev => setReverseOn(ev.target.value)} className="input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)]" />
                    </label>
                    <label className="flex items-center gap-1">{words('journalView.why')}
                      <input value={reason} onChange={ev => setReason(ev.target.value)} placeholder={words('journalView.enteredTwice')} className="input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)]" />
                    </label>
                    <button type="button" disabled={!reason.trim() || reverseOn < String(e.date).slice(0, 10) || reversingBusy} aria-busy={reversingBusy}
                      onClick={async () => { if (reversingBusy) return; setReversingBusy(true); try { await onReverse?.(e, reverseOn, reason.trim()); setReversing(null); } finally { setReversingBusy(false); } }}
                      className="btn-danger">{reversingBusy ? words('journalView.reversing') : words('journalView.reverse3')}</button>
                    <button type="button" onClick={() => setReversing(null)} className="btn-quiet">{words('journalEntryModal.cancel')}</button>
                  </div>
                )}
                {isOpen && (
                  <RowTable
caption={<>{words('journalView.lines', { description: e.description || words('journalView.entry') })}</>}
captionClassName={"sr-only"}
tableClassName={"ml-12 mr-4 mb-3 text-xs w-[calc(100%-4rem)]"}
headRowClassName={''}
headerRowClassName={"text-[var(--muted)]"}
bodyClassName={''}
rows={keyedLines(e.lines)}
rowKey={({ key }) => key}
rowHeaderClassName={'font-normal text-start'}
columns={[
{ header: reportText('r.account', 'Account'), headClassName: "text-left font-semibold", className: "py-0.5", cell: ({ line: l }) => (l.accountName || l.accountId) },
{ header: reportText('r.debit', 'Debit'), headClassName: "text-right font-semibold", className: "text-right font-mono", cell: ({ line: l }) => (l.debit ? formatCurrency(l.debit, bookCurrency) : '') },
{ header: reportText('r.credit', 'Credit'), headClassName: "text-right font-semibold", className: "text-right font-mono", cell: ({ line: l }) => (l.credit ? formatCurrency(l.credit, bookCurrency) : '') }
]}
/>
                )}
                {filesOpenId === e.id && (
                  <div className="ml-12 mr-4 mb-3 p-3 rounded-lg border border-[var(--line)] bg-[var(--panel)]">
                    <AttachmentsPanel
                      target={{
                        collection: 'transactions',
                        id: e.id,
                        label: `Journal entry ${e.reference || e.description || e.date}`.trim(),
                      }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {amending && <AmendEntryDialog key={amending.id} entry={amending} onClose={() => setAmending(null)} />}
      {entries.length > shown && (
        <button type="button" onClick={() => setShown(n => n + PAGE)} className="btn-quiet m-3 self-center text-[var(--brass-text)]">
          {words('journalView.showMore', { min: Math.min(PAGE, entries.length - shown), count: entries.length - shown })}
        </button>
      )}
    </section>
  );
}
