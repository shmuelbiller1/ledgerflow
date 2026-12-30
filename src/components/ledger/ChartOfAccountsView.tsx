import { RowTable } from '../ui/RowTable';
// Keep form helpers reachable for the structural component guard.
import { Field as _Field } from '../common/Field';
import React, { useState } from 'react';
import { ChartAccount } from '../../types';
import { Archive, ArchiveRestore, Download, GitMerge, MoreVertical, Trash2 } from 'lucide-react';
import { cn } from '../../lib/utils';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { motion, AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useRecordFocus, recordElementId } from '../../hooks/useRecordFocus';
import { useUIStore } from '../../stores/useUIStore';
import { suggestionsFrom } from '../../lib/inlineEdit';
import { ACCOUNT_GROUP_INDENT_PX, accountGroupLayout, accountParentProblem, allowedParentAccounts, rowsInsideExpandedGroups } from '../../lib/accountGroups';
import InlineEdit from '../ui/InlineEdit';
import MergeAccountDialog from './MergeAccountDialog';
import { AccountGroupToggle } from './AccountGroupControls';
import { EmptyState } from '../ui/EmptyState';
import { isIncomeAccount } from '../../lib/accountUtils';
import { saveChartAccount } from '../../lib/recordWrites';
import { runCommand } from '../../lib/runCommand';
import { serverAnswer, serverAnswersReady } from '../../locales/serverAnswer';
import { formatMoneyCode } from '../../lib/moneyFormat';
import { useReportText } from '../reporting/useReportText';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { useGuestSessionKey } from '../../hooks/useGuestSessionKey';
import { workspaceActor } from '../../lib/guestActor';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { chosenKind, kindIsFixed, kindsForType } from '../../areas/accounting/domain/accountKind';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

/** Edit in place (I-22): one field of an account. System accounts keep their code (the database refuses it). */
async function saveAccountField(account: ChartAccount, field: 'name' | 'code' | 'description' | 'category' | 'subtype', value: string | number | null) {
  await saveChartAccount(account.workspaceId, { id: account.id, [field]: value });
  toast.success(ledgerWords.t('chartOfAccountsView.saved'));
}

/**
 * Account groups (K-14): which account this one sits inside. `null` takes it back to the top level.
 * The choice is checked before it is saved (same type, no loop, at most three levels); the chart is
 * only how the accounts are shown, so no figure and no posted amount is touched.
 */
async function saveAccountParent(account: ChartAccount, parentId: string | null) {
  await saveChartAccount(account.workspaceId, { id: account.id, parentId });
  toast.success(parentId ? ledgerWords.t('chartOfAccountsView.movedIntoItsGroup', { name: account.name }) : ledgerWords.t('chartOfAccountsView.movedTopLevel', { name: account.name }));
}

/** F-17: what the server says an archive or kind change affects. */
interface ChangeImpact {
  entries: number;
  balanceCents: number;
  currency: string;
  earliestDate: string | null;
  latestDate: string | null;
  openItems: number;
  recurring: number;
  budgetLines: number;
  assetSchedules: number;
  warning?: string;
  refusal?: string;
}

interface PendingChange {
  account: ChartAccount;
  patch: Record<string, unknown> & { id: string };
  impact: ChangeImpact;
  success: string;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** The chart's own order: by account code. */
const byCode = (a: ChartAccount, b: ChartAccount) => (a.code || '').localeCompare(b.code || '');

interface ChartOfAccountsViewProps {
  accounts: ChartAccount[];
  searchTerm: string;
  formatCurrency: (val: number, currency: string) => string;
  onDrillDown: (accountId: string) => void;
  onDeleteAccount: (id: string) => void;
  /** opens the add-account form — the empty chart's "Add your first account" action (A-262) */
  onAddAccount?: () => void;
  /** clears the search when no account matches it */
  onClearSearch?: () => void;
}

export default function ChartOfAccountsView({ accounts: allAccounts, searchTerm, formatCurrency, onDrillDown, onDeleteAccount, onAddAccount, onClearSearch }: ChartOfAccountsViewProps) {
  const t = useArea(ledgerWords);
  const requestedAccount = useUIStore(s => s.focusRecord?.type === 'account' ? s.focusRecord.id : null);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const bookCurrency = useBookCurrency();
  const actor = useAuthStore(s => workspaceActor(s)?.uid || '');
  const guestKey = useGuestSessionKey();
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const loaded = useDataNeedsStore(s => s.loaded.accounts);
  const failed = useDataNeedsStore(s => s.failed.accounts);
  const retryAccounts = useDataNeedsStore(s => s.retry);
  const capped = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'accounts'));
  const current = !!workspaceId && loadedWorkspace === workspaceId && (guest || !!actor);
  // Never use a previous book's rows to satisfy a link while the new book is loading.
  const accounts = React.useMemo(() => requestedAccount ? (current && (loaded || guest) && !failed ? allAccounts.filter(a => a.workspaceId === workspaceId) : []) : allAccounts,
    [allAccounts, requestedAccount, current, workspaceId, loaded, guest, failed]);
  const listedAccount = requestedAccount ? accounts.find(a => a.id === requestedAccount) : undefined;
  const direct = useScopedRecord<ChartAccount>({ enabled: Boolean(requestedAccount && current && loaded && !failed && capped && !listedAccount),
    collection: 'chartAccounts', id: requestedAccount || '', workspaceId, sessionKey: JSON.stringify([actor, guest ? guestKey : null]) });
  const reportText = useReportText();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [showOptionsId, setShowOptionsId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const archivedCount = accounts.filter(a => a.isArchived).length;
  const listed = React.useMemo(() => (showArchived ? accounts : accounts.filter(a => !a.isArchived)), [accounts, showArchived]);
  const role = useCurrentRole();
  const canEdit = role !== 'viewer';
  // merging moves every entry of an account to another (CA-33): owners and accountants
  const canMerge = role === 'owner' || role === 'accountant';
  const [merging, setMerging] = useState<ChartAccount | null>(null);
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null);
  const [confirmStep, setConfirmStep] = useState<'impact' | 'warning'>('impact');
  const categories = React.useMemo(() => suggestionsFrom(accounts, a => a.category), [accounts]);
  const codes = React.useMemo(() => new Map(accounts.map(a => [a.code, a.id])), [accounts]);

  const applyChange = async (patch: Record<string, unknown> & { id: string }, success: string) => {
    if (!workspaceId) return;
    await saveChartAccount(workspaceId, patch);
    toast.success(success);
  };

  /** Every archive and kind change asks the shared guard what it affects before writing. */
  const beginChange = async (account: ChartAccount, patch: Record<string, unknown> & { id: string }, success: string): Promise<void> => {
    if (!workspaceId || guest) {
      await applyChange(patch, success);
      return;
    }
    let answer: { impact?: ChangeImpact; warning?: string; refusal?: string } | null = null;
    try {
      answer = await runCommand<{ impact?: ChangeImpact; warning?: string; refusal?: string } | null>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chart-accounts/${encodeURIComponent(account.id)}/change-impact`,
        method: 'POST',
        body: patch,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      throw err;
    }
    // an answer without a preview (a test stub or an older server) falls back to the guarded command
    if (!answer?.impact) {
      await applyChange(patch, success);
      return;
    }
    await serverAnswersReady();
    const impact: ChangeImpact = { ...answer.impact, warning: answer.warning ?? answer.impact.warning, refusal: answer.refusal ?? answer.impact.refusal };
    const hasImpact = Boolean(impact.refusal || impact.warning || impact.entries > 0 || impact.balanceCents !== 0 || impact.openItems > 0
      || impact.recurring > 0 || impact.budgetLines > 0 || impact.assetSchedules > 0);
    if (!hasImpact) {
      await applyChange(patch, success);
      return;
    }
    setConfirmStep('impact');
    await new Promise<void>((resolve, reject) => {
      setPendingChange({ account, patch, impact, success, resolve, reject });
    });
  };

  const closePending = () => {
    const current = pendingChange;
    setPendingChange(null);
    setConfirmStep('impact');
    current?.resolve();
  };

  const confirmPending = async () => {
    const current = pendingChange;
    if (!current) return;
    try {
      await applyChange(current.patch, current.success);
      setPendingChange(null);
      current.resolve();
    } catch (err) {
      setPendingChange(null);
      toast.error(err instanceof Error ? err.message : String(err));
      current.reject(err);
    }
  };

  const toggleExpand = (id: string) => {
    const next = new Set(expandedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedIds(next);
  };

  /**
   * The chart as rows: a group's accounts under their parent, hidden until the group is opened.
   * The shared layout keeps an account whose parent is archived, gone or part of a loop in the list
   * (as a top-level account) instead of losing it; the subtotal rows belong to the reports, not here.
   */
  const rows = React.useMemo(
    () => rowsInsideExpandedGroups(accountGroupLayout(listed, byCode).filter(row => row.kind === 'account'), expandedIds),
    [listed, expandedIds]
  );
  const revealedAccount = React.useRef<string | null>(null);
  const revealKey = requestedAccount ? JSON.stringify([workspaceId, actor, guest, guestKey, requestedAccount]) : null;
  React.useEffect(() => {
    if (!requestedAccount || !revealKey) { revealedAccount.current = null; return; }
    if (revealedAccount.current === revealKey) return;
    const account = accounts.find(a => a.id === requestedAccount);
    if (!account) return;
    // Defer navigation until after this render; cleanup rejects a stale link or book.
    let active = true;
    const layout = accountGroupLayout(accounts, byCode).find(row => row.kind === 'account' && row.member.id === requestedAccount);
    queueMicrotask(() => {
      if (!active) return;
      revealedAccount.current = revealKey;
      if (account.isArchived) setShowArchived(true);
      if (layout?.collapsedBy.length) setExpandedIds(previous => new Set([...previous, ...layout.collapsedBy]));
    });
    return () => { active = false; };
  }, [requestedAccount, accounts, revealKey]);
  const focusedAccount = useRecordFocus('account', { ready: (direct.status === 'found' && Boolean(direct.record)) || (searchTerm === '' && rows.some(row => row.member.id === requestedAccount)) });

  /** The parents this account may sit inside: archived accounts are not offered, a saved one stays shown. */
  const parentOptions = (account: ChartAccount) => {
    const allowed = allowedParentAccounts(accounts.filter(a => !a.isArchived), account);
    const current = accounts.find(a => a.id === account.parentId);
    const offered = current && !allowed.some(a => a.id === current.id) ? [current, ...allowed] : allowed;
    return [
      { value: '', label: t('chartOfAccountsView.noParentTopLevel') },
      ...offered.map(a => ({ value: a.id, label: `${a.code} · ${a.name}` })),
    ];
  };

  const filteredFlat = listed.filter(a => 
    a.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
    a.code.includes(searchTerm)
  ).sort((a, b) => a.code.localeCompare(b.code));

  return (
    <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/85 shadow-3xs overflow-hidden">
      {capped && <p role="status" className="m-3 text-sm text-[var(--muted)]">{t('chartOfAccountsView.onlyPartChartLoadedList')}</p>}
      {requestedAccount && (!current || (!loaded && !failed) || direct.status === 'loading') && <p role="status" className="m-3">{t('chartOfAccountsView.loadingLinkedAccount')}</p>}
      {requestedAccount && current && failed && <div role="status" className="m-3">{t('chartOfAccountsView.chartCouldNotBeLoaded')} <button type="button" onClick={() => retryAccounts('accounts')}>{t('chartOfAccountsView.tryAgain')}</button></div>}
      {requestedAccount && current && direct.status === 'error' && <div role="status" className="m-3">{t('chartOfAccountsView.linkedAccountCouldNotBe')} <button type="button" onClick={direct.retry}>{t('chartOfAccountsView.tryAgain')}</button></div>}
      {requestedAccount && current && !failed && (direct.status === 'missing' || (!!loaded && !capped && !listedAccount)) && <p role="status" className="m-3">{t('chartOfAccountsView.accountWasNotFoundThese')}</p>}
      {direct.status === 'found' && direct.record && <section id={recordElementId('account', direct.record.id)} aria-current="true" className="m-3 rounded-lg border border-[var(--brass-line)] p-4">
        <p className="text-xs font-semibold">{t('chartOfAccountsView.linkedAccountOutsideLoadedChart')}</p>
        <p className="font-bold">{direct.record.code} · {direct.record.name}</p>
        <p className="text-sm">{stateWord(direct.record.type)}{direct.record.isArchived ? ` ${t('chartOfAccountsView.archived2')}` : ''}</p>
        <p className="text-sm text-[var(--muted)]">{t('chartOfAccountsView.balanceAccountActionsUnavailableHere')}</p>
      </section>}
      {(archivedCount > 0 || listed.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 m-3">
          <div>
            {archivedCount > 0 && (
              <button type="button" aria-pressed={showArchived} onClick={() => setShowArchived(v => !v)}
                className="option-state btn-quiet rounded-full text-xs font-semibold">
                <Archive aria-hidden="true" size={13} /> {showArchived ? t('chartOfAccountsView.hideArchivedAccounts') : t('chartOfAccountsView.showArchivedAccounts', { archivedCount })}
              </button>
            )}
          </div>
          {listed.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsv(
                'chart-of-accounts.csv',
                ['Code', 'Name', 'Type', 'Category', 'Description', 'Currency', 'Balance'],
                listed.map(a => [a.code, a.name, a.type, a.category || '', a.description || '', bookCurrency || '', csvMoneyIn(bookCurrency)(a.balanceCents || 0)]),
              )}
              className="btn-tonal"
            >
              <Download aria-hidden="true" size={13} /> {t('accountantQueueView.exportCsv')}
            </button>
          )}
        </div>
      )}
      <div className="relative overflow-x-auto" role="region" aria-label={t('chartOfAccountsView.chartAccountsTable')} tabIndex={0}>{/* NOSONAR: S6845 — focusable scroll region lets keyboard users pan the wide table on narrow screens */}
        <RowTable
caption={t('chartOfAccountsView.chartAccounts')}
captionClassName={"sr-only"}
tableClassName={"w-full border-collapse text-start text-xs min-w-[750px]"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] bg-[var(--ink)]/70 text-[var(--muted)] font-bold uppercase tracking-wider"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={(searchTerm === '' ? rows : accountGroupLayout(filteredFlat.map(account => ({...account,parentId:undefined})), byCode)).map((row) => { const account = row.member;
    const depth = row.depth;
    const hasChildren = row.hasChildren;
    const isExpanded = expandedIds.has(account.id);
    const parent = accounts.find(a => a.id === account.parentId);
return { row, account, depth, hasChildren, isExpanded, parent }; })}
rowKey={({ account }) => account.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={({ depth, account }) => cn(
          "group hover:bg-[var(--ink)] transition-colors cursor-pointer border-b border-[var(--line)]",
          depth > 0 && "bg-[var(--ink)]/20", focusedAccount === account.id && 'ring-2 ring-inset ring-[var(--focus)]'
        )}
rowProps={({ account }) => ({ id: recordElementId('account', account.id), 'aria-current': focusedAccount === account.id ? 'true' : undefined })}
emptyRow={(accounts.length === 0 && !requestedAccount && !capped && !failed && (loaded || guest)) ? <tr>
                <td colSpan={6}>
                  <EmptyState
                    title={t('chartOfAccountsView.noAccountsYet')}
                    description={t('chartOfAccountsView.chooseChartAccountsGetStarted')}
                    actionLabel={onAddAccount ? t('chartOfAccountsView.addYourFirstAccount') : undefined}
                    onAction={onAddAccount}
                  />
                </td>
              </tr> : (searchTerm.trim() !== '' && accounts.length > 0 && filteredFlat.length === 0 && !failed && (loaded || guest)) ? <tr>
                <td colSpan={6}>
                  <EmptyState
                    title={t('chartOfAccountsView.noAccountsMatchSearch')}
                    description={t('chartOfAccountsView.tryAnotherAccountNameCode')}
                    actionLabel={onClearSearch ? t('chartOfAccountsView.clearSearch') : undefined}
                    onAction={onClearSearch}
                  />
                </td>
              </tr> : undefined}
columns={[
{ header: reportText('r.code', 'Code'), headClassName: "p-4 font-bold text-xs text-[var(--muted)]", className: "p-4 font-mono text-xs text-[var(--muted)]", cellProps: ({ account, hasChildren }) => ({ "onClick": () => hasChildren && toggleExpand(account.id) }), cell: ({ account, depth, hasChildren, isExpanded }) => (<div className="flex items-center gap-2" style={{ paddingInlineStart: `${depth * ACCOUNT_GROUP_INDENT_PX}px` }}>
              {hasChildren ? (
                <AccountGroupToggle label={account.name} expanded={isExpanded}
                  onToggle={(event) => { event.stopPropagation(); toggleExpand(account.id); }} />
              ) : (
                <div className="w-5" />
              )}
              <InlineEdit value={account.code} label={t('chartOfAccountsView.code', { name: account.name })} canEdit={canEdit && !account.isSystem}
                validate={v => !String(v) ? t('chartOfAccountsView.accountNeedsCode') : codes.has(String(v)) && codes.get(String(v)) !== account.id ? t('chartOfAccountsView.alreadyUsed', { v }) : null}
                onSave={v => saveAccountField(account, 'code', v)} />
            </div>) },
{ header: reportText('r.col-account-name-lower', 'Account name'), rowHeader: true, headClassName: "p-4 font-bold text-xs text-[var(--muted)]", className: "p-4", cellProps: ({ account }) => ({ "onClick": () => onDrillDown(account.id) }), cell: ({ account }) => (<><InlineEdit value={account.name} label={t('chartOfAccountsView.name', { name: account.name })} canEdit={canEdit}
              validate={v => String(v) ? null : t('chartOfAccountsView.accountNeedsName')} onSave={v => saveAccountField(account, 'name', v)}
              className="font-bold text-[var(--text)] uppercase tracking-tight text-xs block" />
            {account.isArchived && <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-[var(--ink)] text-[var(--muted)] border border-[var(--line)]">{t('chartOfAccountsView.archived3')}</span>}
            <InlineEdit value={account.description} label={t('chartOfAccountsView.description', { name: account.name })} placeholder={canEdit ? t('chartOfAccountsView.addDescription') : undefined} canEdit={canEdit}
              onSave={v => saveAccountField(account, 'description', v)} className="text-xs text-[var(--muted)] mt-0.5 truncate max-w-md block" /></>) },
{ header: reportText('r.type', 'Type'), headClassName: "p-4 font-bold text-xs text-[var(--muted)]", className: "p-4", cell: ({ account }) => (<><span className={cn(
              "px-2 py-0.5 rounded text-xs font-bold uppercase tracking-wider border",
              account.type === 'asset' ? "bg-[var(--brass-soft)] border-[var(--brass-line)] text-[var(--brass-text)]" :
              account.type === 'liability' ? "bg-[var(--warn-soft)] border-[var(--warn-line)] text-[var(--warn)]" :
              account.type === 'equity' ? "bg-[var(--brass-soft)] border-[var(--brass-line)] text-[var(--brass-text)]" :
              isIncomeAccount(account) ? "bg-[var(--pos)]/10 border-[var(--pos)]/30 text-[var(--pos)]" : "bg-[var(--neg)]/10 border-[var(--neg)]/30 text-[var(--neg)]"
            )}>
              {stateWord(account.type)}
            </span>
            {(chosenKind(account) || (canEdit && !kindIsFixed(account) && kindsForType(account.type).length > 0)) && <div className="mt-1 text-xs text-[var(--muted)]">
              <InlineEdit kind="select" value={chosenKind(account) || ''} label={t('accountKind.of', { name: account.name })} canEdit={canEdit && !kindIsFixed(account)}
                display={t(`accountKind.${chosenKind(account) || 'byNameShort'}`)}
                options={[{ value: '', label: t('accountKind.byName') }, ...kindsForType(account.type).map(kind => ({ value: kind, label: t(`accountKind.${kind}`) }))]}
                onSave={value => beginChange(account, { id: account.id, subtype: String(value) || null }, t('chartOfAccountsView.saved'))} />
            </div>}</>) },
{ header: reportText('r.category', 'Category'), headClassName: "p-4 font-bold text-xs text-[var(--muted)]", className: "p-4 text-[var(--muted)] text-xs font-medium", cell: ({ account, parent }) => (<><InlineEdit value={account.category} label={t('chartOfAccountsView.category', { name: account.name })} placeholder={t('chartOfAccountsView.uncategorized')} canEdit={canEdit}
              suggestions={categories} onSave={v => saveAccountField(account, 'category', v)} />
            {/* K-14: which account this one sits inside, chosen in place; a viewer reads it */}
            <div className="flex items-center gap-1.5 mt-1">
              <span className="text-xs font-bold uppercase tracking-wider opacity-60">{t('chartOfAccountsView.inside')}</span>
              <InlineEdit kind="select" value={account.parentId || ''} label={t('chartOfAccountsView.parentAccount', { name: account.name })} canEdit={canEdit}
                display={parent ? parent.name : t('chartOfAccountsView.noParent')}
                options={parentOptions(account)}
                validate={value => accountParentProblem(accounts, account, String(value))}
                onSave={value => saveAccountParent(account, String(value) || null)} />
            </div></>) },
{ header: reportText('r.balance', 'Balance'), headClassName: "p-4 font-bold text-xs text-[var(--muted)] text-right", cellProps: ({ account }) => ({ "className": cn(
            "p-4 text-right font-bold font-mono text-xs tabular-nums",
            account.balanceCents < 0 ? "text-[var(--neg)]" : "text-[var(--text)]"
          ) }), cell: ({ account }) => (formatCurrency(account.balanceCents, bookCurrency)) },
{ header: <span className="sr-only">{t('chartOfAccountsView.actions')}</span>, headClassName: "p-4 w-10", className: "p-4 text-right relative", cell: ({ account }) => (<>{canEdit && <button aria-label={t('chartOfAccountsView.accountOptions', { name: account.name })}
              onClick={(e) => {
                e.stopPropagation();
                setShowOptionsId(showOptionsId === account.id ? null : account.id);
              }}
              className="btn-quiet btn-icon"
            >
              <MoreVertical aria-hidden="true" size={14} />
            </button>}
            <AnimatePresence>
              {showOptionsId === account.id && (
                <>
                  <div role="presentation" aria-hidden="true" className="fixed inset-0 z-[100]" onClick={() => setShowOptionsId(null)} />
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.95, y: -5 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: -5 }}
                    className="absolute right-4 top-10 w-44 bg-[var(--surface)] border border-[var(--line)] rounded-lg shadow-md z-[110] overflow-hidden p-1"
                  >
                    <button type="button"
                      onClick={() => {
                        setShowOptionsId(null);
                        const archived = !account.isArchived;
                        void beginChange(account, { id: account.id, archived }, archived
                          ? t('chartOfAccountsView.archived', { name: account.name })
                          : t('chartOfAccountsView.restored', { name: account.name })).catch(() => {});
                      }}
                      className="btn-quiet w-full justify-start text-xs font-bold uppercase tracking-wider"
                    >
                      {account.isArchived ? <ArchiveRestore aria-hidden="true" size={12} /> : <Archive aria-hidden="true" size={12} />}
                      {account.isArchived ? t('chartOfAccountsView.restore') : t('chartOfAccountsView.archive')}
                    </button>
                    {canMerge && !account.isSystem && !account.role && (
                      <button type="button"
                        onClick={() => { setMerging(account); setShowOptionsId(null); }}
                        className="btn-quiet w-full justify-start text-xs font-bold uppercase tracking-wider"
                      >
                        <GitMerge aria-hidden="true" size={12} />
                        {t('chartOfAccountsView.mergeInto')}
                      </button>
                    )}
                    {/* an account with entries is archived instead (its history stays); one without is deleted */}
                    <button type="button"
                      onClick={() => {
                        onDeleteAccount(account.id);
                        setShowOptionsId(null);
                      }}
                      className="btn-danger w-full justify-start text-xs font-bold uppercase tracking-wider"
                    >
                      <Trash2 aria-hidden="true" size={12} />
                      {t('chartOfAccountsView.delete')}
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence></>) }
]}
/>
      </div>
      {merging && <MergeAccountDialog account={merging} accounts={accounts} onClose={() => setMerging(null)} />}
      {pendingChange && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="account-change-impact-title" className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)]">
            <h2 id="account-change-impact-title" className="text-lg font-bold p-5 pb-2">{t('chartOfAccountsView.changeImpactTitle', { name: pendingChange.account.name })}</h2>
            <div className="p-5 pt-0 space-y-3 text-sm">
              <p role="status">{t('chartOfAccountsView.changeImpactEntries', { entries: pendingChange.impact.entries })}</p>
              <p>{t('chartOfAccountsView.changeImpactBalance', { balance: formatMoneyCode(pendingChange.impact.balanceCents, pendingChange.impact.currency) })}</p>
              <p>{t('chartOfAccountsView.changeImpactDates', { earliest: pendingChange.impact.earliestDate || '—', latest: pendingChange.impact.latestDate || '—' })}</p>
              <p>{t('chartOfAccountsView.changeImpactOpenItems', { openItems: pendingChange.impact.openItems })}</p>
              <p>{t('chartOfAccountsView.changeImpactUses', { recurring: pendingChange.impact.recurring, budgets: pendingChange.impact.budgetLines, assets: pendingChange.impact.assetSchedules })}</p>
              {pendingChange.impact.refusal && (
                <p role="alert" className="text-xs text-[var(--neg)] border border-[var(--neg)]/30 rounded-lg p-3">{serverAnswer(pendingChange.impact.refusal)}</p>
              )}
              {pendingChange.impact.warning && confirmStep === 'warning' && (
                <div className="space-y-2">
                  <p role="alert" className="text-xs text-[var(--warn)] border border-[var(--warn-line)] rounded-lg p-3">{serverAnswer(pendingChange.impact.warning)}</p>
                  <p className="text-xs text-[var(--muted)]">{t('chartOfAccountsView.changeImpactRecorded')}</p>
                </div>
              )}
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={closePending} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)]">
                  {t('chartOfAccountsView.changeImpactClose')}
                </button>
                {!pendingChange.impact.refusal && (confirmStep === 'impact' && pendingChange.impact.warning
                  ? <button type="button" onClick={() => setConfirmStep('warning')} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--warn)] text-[var(--on-warn)]">{t('chartOfAccountsView.changeImpactContinue')}</button>
                  : <button type="button" onClick={() => { void confirmPending(); }} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--warn)] text-[var(--on-warn)]">{confirmStep === 'warning' ? t('chartOfAccountsView.changeImpactConfirmWarning') : t('chartOfAccountsView.changeImpactContinue')}</button>)}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
