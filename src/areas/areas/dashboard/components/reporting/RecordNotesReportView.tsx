/**
 * A-36: record notes on a screen. Search every note that is kept on a customer, vendor, item,
 * invoice, bill, estimate, entry or project — "why did we…" answered from one place — and open a
 * record to read its notes or add one there. Notes live on the record's own metadata and change
 * no amount. Only the records loaded for this workspace are listed; a capped collection is said
 * so in plain words.
 */
import { RowTable } from '../ui/RowTable';
import { toast } from 'sonner';
import { runNamedCommand } from '../../lib/commandByName';
import { useKeptState } from '../../hooks/useKeptState';
import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { NOTE_COLLECTIONS, noteCountsByType, notePreview, recordNotesFromMetadata, searchRecordNotes, type NoteableType, type NoteCollection, type RecordNote } from '../../lib/recordNotes';
import RecordNotesPanel from '../common/RecordNotesPanel';
import { companyScopeFor, visibleDeals } from '../../areas/crm/domain/companyScope';
import ReportTableScroll from './ReportTableScroll';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { screenLocale } from '../../lib/monthTitle';

interface CatalogRow {
  entityType: NoteableType;
  entityId: string;
  name: string;
  metadata?: Record<string, unknown> | null;
  collection: NoteCollection;
}

const TYPE_LABELS: Record<NoteableType, string> = {
  get customer() { return reportingWords.t('recordNotesReportView.customers'); }, get vendor() { return reportingWords.t('recordNotesReportView.vendors'); }, get item() { return reportingWords.t('recordNotesReportView.items'); }, get invoice() { return reportingWords.t('recordNotesReportView.invoices'); },
  get bill() { return reportingWords.t('recordNotesReportView.bills'); }, get estimate() { return reportingWords.t('recordNotesReportView.estimates'); }, get transaction() { return reportingWords.t('recordNotesReportView.entries'); }, get project() { return reportingWords.t('recordNotesReportView.projects'); },
  get lead() { return reportingWords.t('recordNotesReportView.leads'); }, get deal() { return reportingWords.t('recordNotesReportView.deals'); },
};

type LoadedRecord = {
  id: string; name?: string; title?: string; number?: string; description?: string;
  metadata?: Record<string, unknown>; workspaceId?: string;
};

const recordName = (r: LoadedRecord) => String(r.name || r.title || r.number || r.description || r.id);

export default function RecordNotesReportView() {
  const reportText = useReportText();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const canEdit = useCurrentRole() !== 'viewer';
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const { loading } = useLedgerCollections('customers', 'vendors', 'inventory', 'invoices', 'bills', 'estimates', 'projects', 'leads', 'deals');
  const customers = useLedgerStore(s => s.customers) as LoadedRecord[];
  const vendors = useLedgerStore(s => s.vendors) as LoadedRecord[];
  const items = useLedgerStore(s => s.inventory) as LoadedRecord[];
  const invoices = useLedgerStore(s => s.invoices) as LoadedRecord[];
  const bills = useLedgerStore(s => s.bills) as LoadedRecord[];
  const estimates = useLedgerStore(s => s.estimates) as LoadedRecord[];
  const transactions = useLedgerStore(s => s.transactions) as LoadedRecord[];
  const projects = useLedgerStore(s => s.projects) as LoadedRecord[];
  const leads = useLedgerStore(s => s.leads) as LoadedRecord[];
  const allDeals = useLedgerStore(s => s.deals);
  const workspace = useAuthStore(s => s.getCurrentWorkspace()) as unknown as Record<string, unknown> | undefined;
  const deals = useMemo(() => visibleDeals(allDeals, companyScopeFor(workspace, 'person')) as LoadedRecord[], [allDeals, workspace]);
  const [query, setQuery] = useState('');
  const [type, setType] = useKeptState<NoteableType>('report.record-notes.type', 'customer');
  const [selectedId, setSelectedId] = useState('');

  const catalog = useMemo(() => {
    const rows: CatalogRow[] = [];
    const lists: Array<[NoteableType, LoadedRecord[]]> = [
      ['customer', customers], ['vendor', vendors], ['item', items], ['invoice', invoices],
      ['bill', bills], ['estimate', estimates], ['transaction', transactions], ['project', projects],
      ['lead', leads], ['deal', deals],
    ];
    for (const [entityType, records] of lists) {
      for (const record of records || []) {
        if (workspaceId && record.workspaceId && record.workspaceId !== workspaceId) continue;
        rows.push({
          entityType, entityId: record.id, name: recordName(record),
          metadata: record.metadata, collection: NOTE_COLLECTIONS[entityType],
        });
      }
    }
    return rows;
  }, [workspaceId, customers, vendors, items, invoices, bills, estimates, transactions, projects, leads, deals]);

  const allNotes = useMemo(() => {
    const notes: RecordNote[] = [];
    for (const row of catalog) {
      for (const note of recordNotesFromMetadata(row.metadata)) {
        if (note.workspaceId && workspaceId && note.workspaceId !== workspaceId) continue;
        notes.push(note);
      }
    }
    return notes;
  }, [catalog, workspaceId]);
  const nameOfNote = (note: RecordNote) =>
    catalog.find(r => r.entityType === note.entityType && r.entityId === note.entityId)?.name || note.entityId;

  const matches = query.trim() ? searchRecordNotes(allNotes, query) : [];
  const counts = noteCountsByType(allNotes);
  const ofType = catalog.filter(row => row.entityType === type).sort((a, b) => a.name.localeCompare(b.name));
  const selected = ofType.find(row => row.entityId === selectedId) || ofType[0];
  /** Leads and deals are changed only by their own commands. */
  const saveCrmNotes = async (metadata: Record<string, unknown>) => {
    if (!selected || !workspaceId) return false;
    try { await runNamedCommand(selected.entityType === 'lead' ? 'crm.leadupdate' : 'crm.dealupdate', { id: selected.entityId, data: { metadata } }, { workspaceId }); return true; }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); return false; }
  };
  const partial = Object.keys(NOTE_COLLECTIONS).some((t) => {
    const key = NOTE_COLLECTIONS[t as NoteableType] === 'inventory' ? 'inventory' : NOTE_COLLECTIONS[t as NoteableType];
    return Boolean(isCollectionCapped(truncated, key) || failed[key]);
  });

  return (
    <section aria-label={reportText('r.record-notes', 'Record notes')} className="p-4 space-y-4 min-w-0">
      <h2>{reportText('r.record-notes', 'Record notes')}</h2>
      <p className="text-sm text-[var(--muted)]">
        {reportText('r.every-note-kept-on-a-customer-vendor-item-invoic', 'Every note kept on a customer, vendor, item, invoice, bill, estimate, entry or project, with who wrote it and when. Search finds a note by any word in it, its author or its record. Notes are kept on each record and never change an amount; a change to a document in a locked period is refused by the period lock.')}
      </p>

      {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-records', 'Loading records…')}</p>}
      {partial && <p role="alert" className="text-sm text-[var(--muted)]">
        {reportText('r.some-lists-are-capped-or-failed-at-the-database', 'Some lists are capped or failed at the database. Notes on records outside the loaded part are not shown here.')}
      </p>}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.search-every-note', 'Search every note')}
          <input type="search" aria-label={reportText('r.search-every-note', 'Search every note')} value={query} onChange={e => setQuery(e.target.value)}
            placeholder={reportText('r.a-word-an-author-or-a-record', 'A word, an author or a record')} dir="auto"
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)] w-72" />
        </label>
        <p className="text-sm text-[var(--muted)]">
          {allNotes.length} {reportText('r.note-s-recorded', 'note(s) recorded')}{query.trim() ? ` ${fill(reportText('r.0-match-this-search', '· {0} match this search'), { 0: matches.length })}` : ''}
        </p>
      </div>

      {query.trim() && (
        <ReportTableScroll allowDisplayedExport={false}>
          <RowTable
            caption={reportText('r.notes-matching-the-search', 'Notes matching the search')}
            captionClassName=""
            tableClassName="w-full text-sm"
            headRowClassName=""
            bodyClassName=""
            rowClassName="border-b border-[var(--line)]/50"
            rows={matches.map((note) => {
              const row = catalog.find((r) => r.entityId === note.entityId && r.entityType === note.entityType);
              return { note, row };
            })}
            rowKey={({ note }) => `${note.entityType}:${note.entityId}:${note.id}`}
            columns={[
              {
                header: reportText('r.note', 'Note'),
                headClassName: 'text-left py-1 px-2', className: 'text-left font-normal py-1 px-2',
                cell: ({ note }) => <bdi>{notePreview(note, 120)}</bdi>,
              },
              {
                header: reportText('r.author', 'Author'),
                headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
                cell: ({ note }) => <bdi>{note.authorName || '—'}</bdi>,
              },
              {
                header: reportText('r.record', 'Record'),
                headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
                cell: ({ note, row }) => (
                  <button
                    type="button"
                    className="text-left link-affordance"
                    dir="auto"
                    aria-label={fill(reportText('r.open-notes-on-0', 'Open notes on {0}'), { 0: nameOfNote(note) })}
                    onClick={() => {
                      if (!row) return;
                      setType(row.entityType);
                      setSelectedId(row.entityId);
                    }}
                  >
                    <bdi>{nameOfNote(note)}</bdi>
                  </button>
                ),
              },
              { header: reportText('r.kind', 'Kind'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: ({ note }) => TYPE_LABELS[note.entityType] },
              {
                header: reportText('r.when', 'When'),
                headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
                cell: ({ note }) => new Date(note.createdAt).toLocaleString(screenLocale()),
              },
            ]}
          />
          {matches.length === 0 && <p className="text-sm text-[var(--muted)]">{reportText('r.no-note-matches-this-search', 'No note matches this search.')}</p>}
        </ReportTableScroll>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.record-kind', 'Record kind')}
          <select aria-label={reportText('r.record-kind', 'Record kind')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
            value={type} onChange={e => { setType(e.target.value as NoteableType); setSelectedId(''); }}>
            {(Object.keys(TYPE_LABELS) as NoteableType[]).map(t =>
              <option key={t} value={t}>{TYPE_LABELS[t]} ({counts[t]})</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.record', 'Record')}
          <select aria-label={reportText('r.record', 'Record')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)] max-w-md"
            value={selected?.entityId || ''} onChange={e => setSelectedId(e.target.value)}>
            {ofType.map(row => <option key={row.entityId} value={row.entityId}>{row.name}</option>)}
          </select>
        </label>
      </div>

      {ofType.length === 0 && <p className="text-sm text-[var(--muted)]">{fill(reportText('r.no-records-of-kind-loaded', 'No {0} are loaded for this workspace.'), { 0: TYPE_LABELS[type].toLocaleLowerCase() })}</p>}
      {selected && (
        <div className="border border-[var(--line)] rounded p-3 max-w-3xl">
          <RecordNotesPanel key={`${selected.entityType}:${selected.entityId}`}
            entityType={selected.entityType} entityId={selected.entityId} entityName={selected.name}
            metadata={selected.metadata} canEdit={canEdit}
            onSaveNotes={selected.entityType === 'lead' || selected.entityType === 'deal' ? saveCrmNotes : undefined} />
        </div>
      )}
    </section>
  );
}
