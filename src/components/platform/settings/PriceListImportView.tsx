
import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveWorkspacePriceLists } from '../../../services/workspacePriceLists';
import { guestReady, guestSession, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import { downloadCsv } from '../../../lib/csvExport';
import ReportTableScroll from '../../reporting/ReportTableScroll';
import {
  readPriceListCsv, planPriceListImport,
  type PriceListImportReadResult, type PriceListImportPlan,
} from '../../../lib/priceListImport';
import type { PriceList } from '../../../lib/priceLists';
import { RowTable } from '../../ui/RowTable';
import { importWords } from '../../../locales/areas/import-words';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

const PROBLEM_CSV_HEADERS = ['Record', 'Problem'];

/**
 * A-80 (screen task A-174): import price lists from a spreadsheet (CSV). The file is read first
 * (bad rows are named by their record number and left out), then a preview shows what changes —
 * never saving before the import is confirmed — and after saving, Undo restores the lists as they
 * were. Saving uses the same server path and the same list rules as Settings → Price lists, so a
 * customer is still on one list per currency. Owners and accountants import; the sample company saves locally.
 */
export default function PriceListImportView() {
  const t = useArea(settingsImportWords);
  useLedgerCollections('inventory');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const isGuest = useAuthStore(s => s.isGuest);
  const localSample = isGuest && workspace?.id === SAMPLE_WORKSPACE_ID && guestReady();
  const inventory = useLedgerStore(s => s.inventory);
  const items = useMemo(() => inventory || [], [inventory]);
  const failed = useDataNeedsStore(s => s.failed);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [text, setText] = useState('');
  // what was asked to be read; its answer is worked out again when the words of its problems arrive in the person's language
  const [asked, setAsked] = useState<string | null>(null);
  const problemWords = useArea(importWords);
  const [undoPlan, setUndoPlan] = useState<PriceListImportPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const savePending = useRef(false);

  const lists = useMemo(() => workspace?.priceLists || [], [workspace?.priceLists]);
  const home = workspace?.currency || openBooksCurrency();
  const itemName = (id: string) => items.find(i => i.id === id)?.name || id;

  const read = useMemo<PriceListImportReadResult | null>(() => {
    void problemWords; // the problems are sentences, written while reading
    return asked === null ? null : readPriceListCsv(asked, items.filter(i => i.sku).map(i => ({ id: i.id, sku: i.sku })), home);
  }, [asked, items, home, problemWords]);

  const plan = useMemo(() => {
    if (!read || !read.rows.length) return null;
    // New list ids follow the price-list id pattern (pl_…), are deterministic per plan and never
    // collide with a saved list.
    const taken = new Set(lists.map(l => l.id));
    const stamp = (index: number) => {
      const base = `pl_csv${String(index).padStart(3, '0')}`;
      let id = base;
      let n = 1;
      while (taken.has(id)) { n += 1; id = `${base}q${n}`; }
      taken.add(id);
      return id;
    };
    return planPriceListImport(lists, read.rows, stamp, home);
  }, [read, lists, home]);

  if (!workspace) return null;

  const runRead = () => {
    setUndoPlan(null);
    setAsked(text);
  };

  const save = async (next: PriceList[], done: string, undo?: PriceListImportPlan) => {
    if (savePending.current) return;
    savePending.current = true;
    const workspaceWroteTo = workspace.id;
    setBusy(true);
    try {
      const sampleSession = guestSession();
      const saved = await saveWorkspacePriceLists(workspaceWroteTo, next, lists);
      if (guestSession() !== sampleSession) return;
      // A workspace change while the save was in flight never gets the old answer applied to it.
      if (useAuthStore.getState().currentWorkspaceId !== workspaceWroteTo) return;
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspaceWroteTo ? { ...w, priceLists: saved } : w)));
      toast.success(done);
      if (undo) setUndoPlan(undo);
      if (undo) setAsked(null); else setUndoPlan(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      savePending.current = false;
      setBusy(false);
    }
  };

  const example = 'Item,List,Price\nSKU-001,Wholesale,12.50\nSKU-002,Wholesale,8\nSKU-003,Export EUR,10.25';

  return <section aria-label={t('priceListImportView.importPriceLists')} className="p-4 space-y-4 min-w-0">
    <h2>{t('priceListImportView.importPriceLists')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {fillNodes(t('priceListImportView.bringPricesPerItemList'), { item: <b>{t('priceListImportView.item')}</b>, list: <b>{t('priceListImportView.list')}</b>, price: <b>{t('priceListImportView.price')}</b>, discount: <b>{t('priceListImportView.discount')}</b>, currency: <b>{t('priceListImportView.currency')}</b> })}
    </p>

    {!canChange && <p className="text-sm text-[var(--muted)]">{t('priceListImportView.importingPriceListsTakesOwner')}</p>}
    {isGuest && <p className="text-sm text-[var(--muted)]">{localSample ? t('priceListImportView.importsSaveOnlyBrowserTabs') : t('priceListImportView.guestWorkspaceHasNoServer')}</p>}
    {failed.inventory && <p role="alert" className="text-sm text-[var(--muted)]">{t('priceListImportView.itemsFailedLoadSoSkus')}</p>}

    <div className="space-y-2">
      <label className="flex flex-col gap-1 text-sm">{t('priceListImportView.csvTextChooseFileBelow')}
        <textarea aria-label={t('priceListImportView.csvImport')} rows={7} className="input-field border rounded p-2 bg-[var(--panel)] text-[var(--text)] font-mono text-xs"
          placeholder={example} value={text} onChange={event => { setText(event.target.value); setAsked(null); setUndoPlan(null); }} />
      </label>
      <input type="file" accept=".csv,text/csv,text/plain" aria-label={t('priceListImportView.chooseCsvFile')}
        className="text-sm" data-print-hide
        onChange={async event => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          input.value = '';
          if (!file) return;
          const text = await file.text();
          if (!input.isConnected) return;
          setText(text);
          setAsked(null);
          setUndoPlan(null);
        }} />
      <div className="flex flex-wrap gap-3" data-print-hide>
        <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={!text.trim() || busy} aria-busy={busy || undefined}
          onClick={runRead}>{t('priceListImportView.readFile')}</button>
        {read?.problems.length ? <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]"
          onClick={() => downloadCsv('price-list-import-problems', PROBLEM_CSV_HEADERS, read.problems.map(p => [p.line, p.message]))}>
          {t('priceListImportView.exportProblemsCsv')}</button> : null}
      </div>
    </div>

    {read?.headerProblem && <p role="alert" className="text-sm">{read.headerProblem}</p>}

    {read && !read.headerProblem && <div className="space-y-2">
      <p className="text-sm">
        {read.rows.length ? t('priceListImportView.rowSReadRowS', { count: read.rows.length, count2: read.problems.length }) : t('priceListImportView.rowSReadRowS2', { count: read.rows.length, count2: read.problems.length })}
      </p>
      {read.problems.length > 0 && <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
        <RowTable
          caption={t('priceListImportView.rowsLeftOutImport')}
          captionClassName=""
          tableClassName="w-full text-sm"
          headRowClassName=""
          bodyClassName=""
          rowClassName="border-b border-[var(--line)]/50"
          rows={read.problems}
          rowKey={(p) => p.line}
          columns={[
            { header: t('priceListImportView.record'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (p) => p.line },
            { header: t('importSettings.problem'), headClassName: 'text-left py-1 px-2', rowHeader: true, className: 'text-left font-normal py-1 px-2', cell: (p) => <bdi>{p.message}</bdi> },
          ]}
        />
      </ReportTableScroll>}
    </div>}

    {plan && <div className="space-y-2 border rounded p-3 border-[var(--line)]">
      <h3 className="text-base font-semibold">{t(plan.createdLists ? 'priceListImportView.previewPriceSSetList' : 'priceListImportView.previewPriceSSetList2', { pricesSet: plan.pricesSet, count: new Set(read?.rows.map(r => r.list.normalize('NFC').toLocaleLowerCase())).size, createdLists: plan.createdLists })}</h3>
      {plan.problem
        ? <p role="alert" className="text-sm">{t('priceListImportView.importCannotBeSavedLike', { problem: plan.problem })}</p>
        : <>
          <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
            <RowTable
              rowClassName="border-b border-[var(--line)]/50"
              caption={(<>{t('priceListImportView.listsAfterImport')}</>)}
              rows={plan.lists}
              rowKey={l => l.id}
              captionClassName=""
              tableClassName="w-full text-sm"
              headRowClassName=""
              bodyClassName=""
              columns={[
                { header: t('priceListImportView.list'), className: "text-left font-normal py-1 px-2", headClassName: "text-left py-1 px-2", cell: (l) => (<><bdi>{l.name}</bdi>{plan.previous.every(p => p.id !== l.id) ? ` ${t('priceListImportView.new')}` : ''}</>) },
                { header: t('priceListImportView.currency'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (l) => l.currency || home },
                { header: t('priceListImportView.prices'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (l) => Object.keys(l.prices || {}).length },
                { header: t('priceListImportView.discount2'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (l) => l.discountPercent ? `${l.discountPercent}%` : '—' },
              ]}
            />
          </ReportTableScroll>
          <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={busy || !canChange || (isGuest && !localSample)} aria-busy={busy || undefined}
            onClick={() => plan && save(plan.lists, plan.createdLists ? t('priceListImportView.priceListsImportedPriceS', { pricesSet: plan.pricesSet, createdLists: plan.createdLists }) : t('priceListImportView.priceListsImportedPriceS2', { pricesSet: plan.pricesSet }), plan)}>
            {busy ? t('priceListImportView.saving') : t('priceListImportView.saveImport')}</button>
        </>}
    </div>}

    {undoPlan && <div className="border rounded p-3 border-[var(--line)] space-y-2">
      <p className="text-sm">{undoPlan.createdLists ? t('priceListImportView.importSavedPriceSCreated', { pricesSet: undoPlan.pricesSet, createdLists: undoPlan.createdLists }) : t('priceListImportView.importSavedPriceSUndo', { pricesSet: undoPlan.pricesSet })}</p>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={busy || !canChange || (isGuest && !localSample)} aria-busy={busy || undefined}
        onClick={() => save(undoPlan.previous, t('priceListImportView.importWasUndonePriceLists'))}>
        {busy ? t('priceListImportView.saving') : t('priceListImportView.undoImport')}</button>
    </div>}

    {read && read.rows.length > 0 && <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
      <RowTable
        caption={t('priceListImportView.rowsImport')}
        captionClassName=""
        tableClassName="w-full text-sm"
        headRowClassName=""
        bodyClassName=""
        rowClassName="border-b border-[var(--line)]/50"
        rows={read.rows}
        rowKey={(row) => row.line}
        columns={[
          { header: t('priceListImportView.record'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => row.line },
          {
            header: t('priceListImportView.item'),
            headClassName: 'text-left py-1 px-2',
            rowHeader: true,
            className: 'text-left font-normal py-1 px-2',
            cell: (row) => <bdi>{itemName(row.itemId)}</bdi>,
          },
          { header: t('priceListImportView.list'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => <bdi>{row.list}</bdi> },
          { header: t('priceListImportView.priceMinorUnits'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => row.priceCents ?? '' },
          {
            header: t('priceListImportView.discount2'),
            headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
            cell: (row) => (row.discountPercent !== undefined ? `${row.discountPercent}%` : ''),
          },
          { header: t('priceListImportView.currency'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => row.currency || home },
        ]}
      />
    </ReportTableScroll>}
  </section>;
}
