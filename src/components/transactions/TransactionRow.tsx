import { TransactionColumnGrid } from '../ledger/TransactionColumnGrid';
import { gridTracks, orderedGridTracks } from '../../lib/transactionColumns';
import type { ColumnLayout } from '../../lib/columnLayout';
import { OwnFieldCell } from './OwnFieldCell';
import React from 'react';
import InlineEdit from '../ui/InlineEdit';
import { categoryChoices, soleCategoryLine, descriptionSuggestions, lineFieldSuggestions } from '../../lib/accountChoices';
import { amountChange, isDocumentEntry, isHandEntered } from '../../lib/transactionEdits';
import { Transaction } from '../../types';

import { 
  Zap,
  RotateCcw,
  RefreshCcw,
  AlertCircle,
  Columns,
  Copy,
  Lock,
  Edit3,
  BrainCircuit,
  Paperclip
} from 'lucide-react';
import { resolveAccountName, cn, formatDate, formatSignedAmount } from '../../lib/utils';
import { baseAbsoluteTotal, isCashAccount, isInflow } from '../../lib/txFilters';
import { useLedgerStore } from '../../stores/useLedgerStore';
import AsyncButton from '../ui/AsyncButton';
import CategoryWhyPopover from '../common/CategoryWhyPopover';
import { isLockedDate } from '../../lib/periodLock';
import { formatRate } from '../../lib/rateFormat';
import { lineLabel } from '../../lib/canonicalLineDimensions';
import { lineLabelText, withLineLabel } from '../../lib/dimensionUtils';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import type { EntryLabel } from '../../areas/reports/domain/entryLabels';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { amountMoved, settles } from '../../lib/openParts';
import { stateWord } from '../../lib/stateWord';

function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

const HighlightMatch = ({ text, match }: { text: string; match?: string }) => {
  if (!match) return <>{text}</>;
  // #103: the search text is matched literally — characters like [ ( * are not pattern syntax
  const parts = text.split(new RegExp(`(${match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return (
    <>
      {withOccurrenceKeys(parts, part => part).map(({ item: p, key }) =>
        p.toLowerCase() === match.toLowerCase() ? (
          <mark key={key} className="bg-[var(--warn-soft)] text-[var(--warn)] rounded-[2px] px-0.5 font-bold">{p}</mark>
        ) : (
          <span key={key}>{p}</span>
        )
      )}
    </>
  );
};

interface TransactionRowProps {
  tx: Transaction & { balanceCents: number };
  isSelected: boolean;
  isSetA: boolean;
  isSetB: boolean;
  isFocused: boolean;
  isEven: boolean;
  focusedField: string | null;
  onToggleSelection: (id: string) => void;
  onVoid: (id: string) => Promise<void> | void;
  onUpdate?: (id: string, updates: Partial<Transaction>) => void;
  onSelect?: (id: string) => void;
  onCreateRule: (tx: Transaction) => void;
  onProjectClick: (project: string) => void;
  /** how the list reads an entry's projects */
  projectLabel?: EntryLabel;
  onSplit: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onToggleFlag?: (id: string) => void;
  onEditDetails?: (tx: Transaction) => void;
  onReverseAndCorrect?: (tx: Transaction) => void;
  formatCurrency: (cents: number, currency: string) => string;
  isProMode?: boolean;
  isCompactMode?: boolean;
  isMobileGrid?: boolean;
  isTabletGrid?: boolean;
  dateFormat?: string;
  gridColumns: string;
  /** columns switched off in the Columns menu (category, project, class, location, balance, status) */
  hiddenColumns?: ReadonlySet<string>;
  columnLayout?: ColumnLayout;
  anomaly?: { score: number, reason: string };
  internalConflict?: { type: string, message: string };
  searchTerm?: string;
}

const TransactionRow = React.memo(({
  tx,
  isSelected,
  isSetA,
  isSetB,
  isFocused,
  isEven,
  focusedField,
  onToggleSelection,
  onVoid,
  onUpdate,
  onSelect,
  onCreateRule,
  onProjectClick,
  projectLabel,
  onSplit,
  onDuplicate,
  onToggleFlag,
  onEditDetails,
  onReverseAndCorrect,
  formatCurrency,
  isProMode = false,
  isCompactMode = false,
  isMobileGrid = false,
  isTabletGrid = false,
  gridColumns,
  hiddenColumns,
  columnLayout,
  anomaly,
  internalConflict,
  searchTerm
}: TransactionRowProps) => {
  const t = useArea(transactionsWords);
  const canWrite = useCurrentRole() !== 'viewer';
  const bookCurrency = useBookCurrency();
  const show = (column: string) => !hiddenColumns?.has(column);
  const layout = { mobile: isMobileGrid, tablet: isTabletGrid, compact: Boolean(isProMode || isCompactMode) };
  const naturalOrder = gridTracks(layout, hiddenColumns || new Set(), columnLayout?.own).map(([id]) => id);
  const order = orderedGridTracks(layout, hiddenColumns || new Set(), columnLayout).map(([id]) => id);
  const isPrivacyMode = useLedgerStore(state => state.isPrivacyMode);
  const accounts = useLedgerStore(state => state.accounts);
  const lockDate = useLedgerStore(state => state.lockDate);
  const lockException = useLedgerStore(state => state.lockException);
  const isLocked = (!!tx.date && isLockedDate(tx.date, lockDate, lockException)) || !!tx.isLocked;
  const displayTx = tx;
  const [lineProject, ...otherProjects] = projectLabel?.codes(tx) ?? (tx.lines || []).flatMap(l => lineLabel(l, 'project') || []);
  const projectText = lineProject && (projectLabel?.title(lineProject) ?? lineProject) + (otherProjects.length ? ` +${otherProjects.length}` : '');
  // edit in place (I-22): the category of a plain entry, and class / location on every line
  const choices = useLedgerStore(state => categoryChoices(state.accounts, state.transactions));
  const canEditLines = canWrite && !isLocked && !!onUpdate && tx.status !== 'void' && tx.status !== 'reconciled';
  // an entry from an invoice, bill or payment keeps its accounts (changed through that record)
  const categoryLine = canEditLines && !isDocumentEntry(tx) ? soleCategoryLine(tx, accounts) : undefined;
  const setCategory = (accountId: string | number) => {
    const account = accounts.find(a => a.id === accountId);
    if (!account || !categoryLine) return;
    onUpdate?.(tx.id, { lines: (tx.lines || []).map(l => (l === categoryLine ? { ...l, accountId: account.id, accountName: account.name } : l)) });
  };
  // ARCH-2: through each line's map, so the ledger door does not put the old map value back over the edit
  const setOnLines = (field: 'class' | 'location', value: string | number) =>
    onUpdate?.(tx.id, { lines: (tx.lines || []).map(l => withLineLabel(l, field, String(value), dimensionNodes)) });

  // date and amount only on entries typed in by hand (a generated one changes with its invoice,
  // bill, payment or bank line); the amount only with two lines, both change so it stays balanced
  const canEditDate = canEditLines && isHandEntered(tx);
  const canEditAmount = canEditDate && (tx.lines || []).length === 2;
  const descriptions = useLedgerStore(state => descriptionSuggestions(state.transactions));
  // I-23: the classes and locations already used, most used first
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes);
  const classes = useLedgerStore(state => lineFieldSuggestions(state.transactions, 'class', state.dimensionNodes));
  const locations = useLedgerStore(state => lineFieldSuggestions(state.transactions, 'location', state.dimensionNodes));
  // ARCH-2: the first line's class and location as people read them (a node id shown as its name)
  const classText = (tx.lines || []).map(l => lineLabelText(l, 'class', dimensionNodes)).find(Boolean);
  const locationText = (tx.lines || []).map(l => lineLabelText(l, 'location', dimensionNodes)).find(Boolean);
  const setAmount = (cents: string | number) => {
    const next = amountChange(tx, Number(cents));
    if (next) onUpdate?.(tx.id, next);
  };

  return (
    <div className="flex flex-col w-full h-full relative group/row">
      <TransactionColumnGrid naturalOrder={naturalOrder} order={order} role="presentation"
        onClick={() => onSelect?.(tx.id)}
        className={cn(
          "grid w-full h-full items-center transition-all border-b border-[var(--line)] cursor-pointer relative",
          tx.type === 'reversal' && "bg-[var(--neg)]/10",
          tx.type === 'adjustment' && "bg-[var(--warn-soft)]",
          (anomaly || internalConflict) && "bg-[var(--brass)]/[0.03]",
          isSetA && "bg-[var(--warn-soft)]",
          isSetB && "bg-[var(--pos)]/10",
          isFocused ? "bg-[var(--brass)]/[0.15]" : (isEven ? "bg-[var(--ink)]" : "bg-[var(--surface)]"),
          isSelected && "bg-[var(--brass)]/[0.2]",
          tx.isFlagged && "bg-[var(--warn)]/5",
          "hover:bg-[var(--text)] hover:text-[var(--ink)] group/active"
        )}
        style={{ gridTemplateColumns: gridColumns }}
      >
        <div className={cn("px-4 relative h-full flex items-center justify-center border-r border-[var(--line)]/50", isProMode && "px-2", isCompactMode && "px-1")}>
          {isFocused && <div className="absolute inset-y-0 left-0 w-1 bg-[var(--surface)] shadow-[0_0_10px_rgba(0,0,0,0.2)]" />}
          {canWrite && <input aria-label={t('transactionRow.selectTransaction', { description: tx.description })}
            type="checkbox" 
            checked={isSelected}
            onChange={(e) => { e.stopPropagation(); onToggleSelection(tx.id); }}
            className={cn(
              "w-4 h-4 rounded border-[var(--line)] text-[var(--text)] focus:ring-[var(--line)]/20 cursor-pointer relative z-10 accent-ledger-ink transition-all group-hover/active:border-[var(--ink)]/40",
              isCompactMode && "w-3.5 h-3.5"
            )}
          />}
        </div>
        <div className={cn(
          "px-4 max-md:px-1 text-[var(--muted)] font-mono whitespace-nowrap max-md:whitespace-normal text-xs h-full flex items-center border-r border-[var(--line)]/50 transition-colors group-hover/active:text-[var(--ink)]/60", 
          isProMode && "px-2 text-xs",
          isCompactMode && "px-1 text-xs",
          isFocused && focusedField === 'date' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
        )}>
          <InlineEdit kind="date" value={displayTx.date} label={t('transactionRow.date', { description: displayTx.description || t('transactionRow.entry') })} canEdit={canEditDate}
            display={displayTx.date ? formatDate(displayTx.date) : 'N/A'} onSave={v => onUpdate?.(tx.id, { date: String(v) })}
            validate={v => (v ? null : t('transactionRow.enterDate'))} />
        </div>
        <div 
          className={cn(
            "px-4 max-md:px-2 font-bold text-[var(--text)] transition-colors text-xs h-full flex flex-col justify-center relative border-r border-[var(--line)]/50 group-hover/active:text-[var(--ink)]", 
            isProMode && "px-2 text-xs",
            isFocused && focusedField === 'description' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5",
            "overflow-hidden"
          )} 
          dir="auto"
          title={displayTx.description}
        >
          <>
              <div className="text-left w-full min-w-0 font-sans tracking-tight flex items-center gap-1.5">
                <InlineEdit value={displayTx.description} label={t('transactionRow.description', { description: displayTx.description || t('transactionRow.entry') })}
                  canEdit={!isLocked && !!onUpdate && tx.status !== 'void'} suggestions={descriptions}
                  display={<span className="line-clamp-2 break-words">{<HighlightMatch text={displayTx.description} match={searchTerm} />}</span>}
                  validate={v => (String(v).trim() ? null : t('transactionRow.enterDescription'))}
                  onSave={v => onUpdate?.(tx.id, { description: String(v) })} className="leading-tight min-w-0" />
                {displayTx.fileUrls && displayTx.fileUrls.length > 0 && (
                  <span 
                    data-testid="attachment-badge"
                    title={displayTx.fileUrls.length === 1 ? t('transactionRow.1Attachment') : t('transactionRow.attachments', { count: displayTx.fileUrls.length })}
                    aria-label={displayTx.fileUrls.length === 1 ? t('transactionRow.1Attachment') : t('transactionRow.attachments', { count: displayTx.fileUrls.length })}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium uppercase tracking-wider border bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] border-[var(--brass)]/20 shrink-0 select-none group-hover/active:bg-[var(--brass)] group-hover/active:text-[var(--on-brass)] group-hover/active:border-[var(--ink)]/20"
                  >
                    <Paperclip aria-hidden="true" size={10} className="shrink-0" />
                    <span>{displayTx.fileUrls.length}</span>
                  </span>
                )}
                {isLocked && (
                  <span title={t('transactionRow.lockedUnderAbsoluteIntegrity')}>
                    <Lock aria-hidden="true" className="text-[var(--warn)] inline shrink-0 animate-pulse" size={11} />
                  </span>
                )}
              </div>
              {!isCompactMode && tx.verification?.hash && (
                <span className="text-xs text-[var(--muted)] font-mono flex items-center gap-1 transition-colors group-hover/active:text-[var(--ink)]/40">
                  <Zap aria-hidden="true" size={9} className={isLocked ? "text-[var(--warn)]" : "text-[var(--pos)]"} />
                  {tx.verification.hash.slice(0, 8)} {isLocked && <span className="text-xs font-black tracking-widest uppercase bg-[var(--warn-soft)] text-[var(--warn)] dark:text-[var(--warn)] px-1.5 py-0.5 border border-[var(--warn-line)]/20 rounded font-sans scale-90 origin-left">{t('transactionRow.sealed')}</span>}
                </span>
              )}
          </>
        </div>
        {!isMobileGrid && show('category') && (
          <div className={cn(
            "px-4 h-full flex items-center border-r border-[var(--line)]/50", 
            isProMode && "px-2", 
            isCompactMode && "px-1",
            isFocused && focusedField === 'category' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}>
            <div className="flex flex-col gap-0.5 w-full min-w-0">
              {(() => {
                // one clear line: the category (the side that is not the bank account); the bank account
                // and any further lines are in the tooltip. Two coloured boxes per entry made rows tall.
                const lines = tx.lines || [];
                const isCash = (accountId: string) => isCashAccount(accounts.find(a => a.id === accountId));
                const shown = categoryLine ?? lines.find(l => !isCash(l.accountId)) ?? lines[0];
                if (!shown) return <span className="text-[var(--faint)]">—</span>;
                const others = lines.filter(l => l !== shown).map(l => resolveAccountName(accounts, l.accountId, l.accountName));
                const name = resolveAccountName(accounts, shown.accountId, shown.accountName);
                return (
                  <div className="flex items-center gap-1 w-full min-w-0" title={others.length ? `${name} · ${others.join(', ')}` : name}>
                    <span dir="auto" className="line-clamp-2 break-words leading-tight min-w-0 flex-1 text-xs font-medium text-[var(--text)] group-hover/active:text-[var(--surface)]">
                      {shown === categoryLine ? (
                        <InlineEdit kind="select" value={shown.accountId} label={t('transactionRow.category', { description: displayTx.description || t('transactionRow.entry') })}
                          options={choices.some(c => c.value === shown.accountId) ? choices : [{ value: shown.accountId, label: name }, ...choices]}
                          display={<span className="line-clamp-2 break-words">{<HighlightMatch text={name} match={searchTerm} />}</span>}
                          onSave={setCategory} className="leading-tight min-w-0" />
                      ) : <HighlightMatch text={name} match={searchTerm} />}
                    </span>
                    {lines.length > 2 && <span className="shrink-0 text-xs text-[var(--muted)]">+{lines.length - 2}</span>}
                    <span className="shrink-0 inline-flex md:hidden md:group-hover/active:inline-flex md:group-focus-within/active:inline-flex">
                      <CategoryWhyPopover description={displayTx.description} accountName={name} />
                    </span>
                  </div>
                );
              })()}

              {tx.lines?.map(l => l.tags || []).flat().filter((v, i, a) => a.indexOf(v) === i).slice(0, 2).map(tag => (
                <span 
                  key={`tag-${tag}`}
                  dir="auto"
                  className="px-2 py-0.5 rounded text-xs font-bold uppercase tracking-widest truncate w-full border transition-all bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)] group-hover/active:bg-[var(--brass)] group-hover/active:text-[var(--on-brass)] group-hover/active:border-[var(--ink)]/20"
                >
                  <HighlightMatch text={tag} match={searchTerm} />
                </span>
              ))}
            </div>
          </div>
        )}
        {!isMobileGrid && !isTabletGrid && show('project') && (
          <div className={cn(
            "px-2 h-full flex items-center border-r border-[var(--line)]/50", 
            isProMode && "px-2",
            isFocused && focusedField === 'project' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}>
            <div className="flex flex-wrap gap-1 w-full">
              {lineProject && (
                <button 
                  onClick={(e) => {
                    e.stopPropagation();
                    onProjectClick(lineProject);
                  }}
                  aria-label={projectText}
                  title={projectLabel?.text(tx)}
                  dir="auto"
                  className="px-2 py-0.5 bg-[var(--ink)] text-[var(--muted)] rounded text-xs font-bold border border-[var(--line)] hover:border-[var(--line)] transition-colors truncate uppercase group-hover/active:text-[var(--ink)] group-hover/active:border-[var(--ink)]/20 group-hover/active:bg-[var(--surface)]/10"
                >
                  <HighlightMatch text={projectText} match={searchTerm} />
                </button>
              )}
            </div>
          </div>
        )}
        {!isMobileGrid && !isTabletGrid && show('class') && (
          <div className={cn(
            "px-2 h-full flex items-center border-r border-[var(--line)]/50", 
            isProMode && "px-2",
            isFocused && focusedField === 'class' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}>
            <div className="flex flex-wrap gap-1 w-full">
              <InlineEdit value={classText} label={t('transactionRow.class', { description: displayTx.description || t('transactionRow.entry') })} canEdit={canEditLines}
                placeholder="—" suggestions={classes} onSave={v => setOnLines('class', v)}
                display={classText ? (
                  <span title={classText} className="inline-block align-bottom max-w-full px-2 py-0.5 bg-[var(--ink)] text-[var(--muted)] rounded text-xs font-bold border border-[var(--line)] truncate uppercase group-hover/active:text-[var(--ink)] group-hover/active:border-[var(--ink)]/20 group-hover/active:bg-[var(--surface)]/10">
                    <HighlightMatch text={classText} match={searchTerm} />
                  </span>
                ) : null} />
            </div>
          </div>
        )}
        {!isMobileGrid && !isTabletGrid && show('location') && (
          <div className={cn(
            "px-2 h-full flex items-center border-r border-[var(--line)]/50", 
            isProMode && "px-2",
            isFocused && focusedField === 'location' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}>
            <div className="flex flex-wrap gap-1 w-full">
              <InlineEdit value={locationText} label={t('transactionRow.location', { description: displayTx.description || t('transactionRow.entry') })} canEdit={canEditLines}
                placeholder="—" suggestions={locations} onSave={v => setOnLines('location', v)}
                display={locationText ? (
                  <span title={locationText} className="inline-block align-bottom max-w-full px-2 py-0.5 bg-[var(--ink)] text-[var(--muted)] rounded text-xs font-bold border border-[var(--line)] truncate uppercase group-hover/active:text-[var(--ink)] group-hover/active:border-[var(--ink)]/20 group-hover/active:bg-[var(--surface)]/10">
                    <HighlightMatch text={locationText} match={searchTerm} />
                  </span>
                ) : null} />
            </div>
          </div>
        )}
        {!isMobileGrid && !isTabletGrid && columnLayout?.own?.filter(field => show(field.id)).map(field => <OwnFieldCell key={field.id} field={field} tx={tx} tight={Boolean(isProMode)} />)}
        <div 
          className={cn(
            "px-3 text-right font-black font-mono transition-colors text-sm h-full flex flex-col justify-center relative overflow-hidden border-r border-[var(--line)]/50 items-end",
            isInflow(tx, accounts)
              ? "text-[var(--pos)] group-hover/active:text-[var(--pos)]"
              : "text-[var(--neg)] group-hover/active:text-[var(--neg)]",
            isFocused && focusedField === 'amountCents' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}
        >
          <span data-testid="tx-amount" className={cn("relative z-10 tabular-nums tracking-tight whitespace-nowrap", isPrivacyMode && "blur-[6px] select-none pointer-events-none opacity-20 transition-all")}>
            {/* sign as well as colour (E-26): money in +, money out − */}
            <InlineEdit kind="money" currency={displayTx.currency} value={displayTx.totalAmountCents} label={t('transactionRow.amount', { description: displayTx.description || t('transactionRow.entry') })} canEdit={canEditAmount}
              display={formatSignedAmount(settles(displayTx) ? amountMoved(displayTx, baseAbsoluteTotal(displayTx, bookCurrency)) : baseAbsoluteTotal(displayTx, bookCurrency), isInflow(tx, accounts) ? 'in' : 'out', bookCurrency)}
              validate={v => (Number(v) > 0 ? null : t('inlineEntryRow.enterAmountAbove0'))} onSave={setAmount} inputClassName="text-right w-28" />
          </span>
          {tx.originalCurrency && tx.exchangeRate && (
            <span className={cn("text-xs font-sans font-bold uppercase tracking-wider text-[var(--muted)] mt-0.5 truncate whitespace-nowrap", isPrivacyMode && "blur-[6px] select-none pointer-events-none opacity-20 transition-all")}>
              {tx.originalCurrency} @ {formatRate(tx.exchangeRate)}
            </span>
          )}
        </div>
        {!isMobileGrid && !isTabletGrid && show('balance') && (
          <div className={cn(
            "px-4 text-right font-bold font-mono text-[var(--muted)] text-xs h-full flex items-center justify-end border-r border-[var(--line)]/50 transition-colors group-hover/active:text-[var(--ink)]/60 whitespace-nowrap tabular-nums",
            isProMode && "px-2 text-xs"
          )}>
            {formatCurrency(tx.balanceCents || 0, bookCurrency)}
          </div>
        )}
        {!isMobileGrid && show('status') && (
          <div className={cn(
            "px-4 text-center h-full flex items-center justify-center border-r border-[var(--line)]/50", 
            isProMode && "px-2",
            isFocused && focusedField === 'status' && "ring-2 ring-inset ring-[var(--focus)] bg-[var(--brass)]/5"
          )}>
            <span className={cn(
              "px-2 py-0.5 rounded text-xs font-medium uppercase tracking-wider border transition-all",
              tx.status === 'approved' ? "bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] border-[var(--pos)]/30/20 group-hover/active:bg-[var(--pos)] group-hover:text-[var(--on-pos)]" :
              tx.status === 'flagged' ? "bg-[var(--warn)]/10 text-[var(--warn)] border-[var(--warn-line)]/20 group-hover/active:bg-[var(--warn)] group-hover:text-[var(--on-warn)]" :
              tx.status === 'void' ? "bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30/20 group-hover/active:bg-[var(--neg)] group-hover:text-[var(--on-neg)]" :
              tx.status === 'draft' ? "bg-[var(--muted)]/10 text-[var(--muted)] border-[var(--line)]/20 group-hover/active:bg-[var(--muted)]/20 group-hover/active:text-[var(--text)]" :
              "bg-[var(--ink)] text-[var(--muted)] border-[var(--line)] group-hover/active:bg-[var(--surface)]/10 group-hover/active:text-[var(--ink)] group-hover/active:border-[var(--ink)]/20",
              tx.lines?.some(l => l.isAnalyticalTagged) && "border-[var(--warn-line)] shadow-[0_0_8px_rgba(245,158,11,0.3)]"
            )}>
              {stateWord(tx.status) || stateWord(tx.type)}
            </span>
          </div>
        )}
        {!isMobileGrid && !isTabletGrid && (
          <div className={cn("px-4 text-right h-full flex items-center justify-end group-hover/active:text-[var(--ink)]")}>
            {!canWrite ? null : isLocked ? (
              <div className="flex items-center justify-end gap-1.5">
                <div className="flex items-center gap-1 text-xs font-medium uppercase tracking-wider text-[var(--muted)] bg-[var(--warn-soft)] px-2 py-1 rounded border border-[var(--warn-line)]/20 shrink-0 select-none">
                  <Lock aria-hidden="true" size={10} className="text-[var(--muted)]" /> {t('transactionRow.immutable')}
                </div>
                {!tx.reversalEventId && tx.type !== 'reversal' && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onReverseAndCorrect) {
                        onReverseAndCorrect(tx);
                      } else {
                        onEditDetails?.(tx);
                      }
                    }}
                    className="flex items-center gap-1 px-2 py-1 bg-[var(--brass)]/10 hover:bg-[var(--brass-hover)] text-[var(--brass-text)] hover:text-[var(--on-brass)] dark:text-[var(--brass-text)] dark:hover:text-[var(--on-brass)] rounded border border-[var(--brass)]/20 text-xs font-bold transition-all shrink-0 cursor-pointer"
                    title={t('transactionRow.reverseCorrectSanctionedClosedPeriod')}
                  >
                    <RefreshCcw aria-hidden="true" size={10} />
                    <span className="hidden sm:inline">{t('transactionEditModalView.reverseCorrect')}</span>
                  </button>
                )}
                {tx.reversalEventId && (
                  <span className="px-1.5 py-0.5 rounded text-xs font-mono font-bold uppercase tracking-wider bg-[var(--neg)]/10 text-[var(--neg)] border border-[var(--neg)]/30/20 select-none">
                    {t('transactionRow.reversed')}
                  </span>
                )}
              </div>
            ) : (
              <div className={cn(
                "flex items-center justify-end gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity",
                (isProMode || isCompactMode) && "opacity-100"
              )}>
                <button aria-label={t('transactionRow.editTransactionDetails')}
                  onClick={(e) => { e.stopPropagation(); onEditDetails?.(tx); }}
                  className="p-1 text-[var(--muted)] hover:text-[var(--brass-text)] rounded transition-all"
                  title={t('transactionRow.editTransactionDetails')}
                >
                  <Edit3 aria-hidden="true" size={14} />
                </button>
                <button aria-label={t('transactionRow.splitTransaction')}
                  onClick={(e) => { e.stopPropagation(); onSplit(tx.id); }}
                  className="p-1 text-[var(--muted)] hover:text-[var(--brass-text)] rounded transition-all"
                  title={t('transactionRow.splitTransaction')}
                >
                  <Columns aria-hidden="true" size={14} />
                </button>
                <button aria-label={t('transactionRow.duplicateTransaction')}
                  onClick={(e) => { e.stopPropagation(); onDuplicate?.(tx.id); }}
                  className="p-1 text-[var(--muted)] hover:text-[var(--brass-text)] rounded transition-all"
                  title={t('transactionRow.duplicateTransaction')}
                >
                  <Copy aria-hidden="true" size={14} />
                </button>
                <button 
                  onClick={(e) => { e.stopPropagation(); onCreateRule(tx); }}
                  className="p-1 text-[var(--muted)] hover:text-[var(--brass-text)] rounded transition-all cursor-pointer"
                  title={t('transactionRow.createAutoCategorizationRule')}
                  aria-label={t('transactionRow.createAutoCategorizationRule')}
                >
                  <Zap aria-hidden="true" size={14} />
                </button>
                <button aria-label={tx.isFlagged ? t('transactionRow.unflagTransaction') : t('transactionRow.flagReview')}
                  onClick={(e) => { e.stopPropagation(); onToggleFlag?.(tx.id); }}
                  className={cn(
                    "p-1 rounded transition-all",
                    tx.isFlagged ? "text-[var(--warn)]" : "text-[var(--muted)] hover:text-[var(--warn)]"
                  )}
                  title={t('transactionRow.flagReview')}
                >
                  <AlertCircle aria-hidden="true" size={14} />
                </button>
                <AsyncButton aria-label={t('transactionRow.reverseTransaction')}
                  onClick={(e) => { e.stopPropagation(); return onVoid(tx.id); }}
                  className="p-1 text-[var(--muted)] hover:text-[var(--neg)] rounded transition-all"
                  variant="ghost"
                  size="icon"
                  disabled={tx.type === 'reversal' || !!tx.reversalEventId || isDocumentEntry(tx)}
                  title={isDocumentEntry(tx) ? t('transactionRow.changeEntryThroughItsDocument') : t('transactionRow.reverseTransaction')}
                >
                  <RotateCcw aria-hidden="true" size={14} />
                </AsyncButton>
              </div>
            )}
          </div>
        )}
      </TransactionColumnGrid>
      
      {/* Anomaly Resolution Panel */}
      {anomaly && (
        <div className="bg-[var(--brass-soft)] border-b border-[var(--line)] px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] flex items-center justify-center flex-shrink-0 mt-0.5">
              <BrainCircuit aria-hidden="true" className="text-[var(--brass-text)]" size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--brass-text)]">{t('transactionRow.anomalyDetected')}</h2>
              <p className="text-xs text-[var(--brass-text)]/80 mt-0.5">{anomaly.reason}</p>
            </div>
          </div>
          {canWrite && (
            <div className="flex items-center gap-2">
              <button 
                onClick={(e) => { e.stopPropagation(); onUpdate?.(tx.id, { isFlagged: false }); /* mark reviewed */ }}
                className="px-3 py-1.5 bg-[var(--panel)] border border-[var(--brass-line)] text-[var(--brass-text)] text-xs font-bold rounded-lg hover:bg-[var(--brass-soft)] transition-colors shadow-sm"
              >
                {t('transactionRow.markReviewed')}
              </button>
              <button 
                onClick={(e) => { e.stopPropagation(); onUpdate?.(tx.id, { isFlagged: false }); /* dismiss */ }}
                className="px-3 py-1.5 bg-[var(--panel)] border border-[var(--brass-line)] text-[var(--muted)] text-xs font-bold rounded-lg hover:bg-[var(--surface)] transition-colors shadow-sm"
              >
                {t('transactionRow.dismiss')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export default TransactionRow;
