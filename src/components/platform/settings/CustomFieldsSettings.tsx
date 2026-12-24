import { RowTable } from '../../ui/RowTable';
/**
 * A-37 (tracker CG-01): owner-defined extra fields on customers, vendors and items. The
 * definitions (text, number, date or a choice) live on the workspace (`customFields`); each
 * record's value lives in its own `metadata.customFields`, so a value is durable with the record
 * and appears in the list and CSV below. Nothing here touches money, stock or posting. The
 * database checks the saved shape (migration 20261014020000_workspace_custom_fields.sql).
 */
import React, { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import InlineEdit from '../../ui/InlineEdit';
import { suggestionsFrom } from '../../../lib/inlineEdit';
import { downloadCsv } from '../../../lib/csvExport';
import { secureId } from '../../../lib/secureId';
import ReportTableScroll from '../../reporting/ReportTableScroll';
import {
  coerceCustomField, customFieldColumns, customFieldCsvRow, customFieldProblem, customFieldValues,
  CUSTOM_FIELD_CSV_HEADERS, fieldValueProblem,
  type CustomFieldDef, type CustomFieldEntity, type CustomFieldType } from '../../../lib/customFields';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

const ENTITY_LABELS: Record<CustomFieldEntity, string> = { get customer() { return settingsRulesWords.t('customFieldsSettings.customers'); }, get vendor() { return settingsRulesWords.t('customFieldsSettings.vendors'); }, get item() { return settingsRulesWords.t('customFieldsSettings.items'); }, get invoice() { return settingsRulesWords.t('customFieldsSettings.invoices'); }, get bill() { return settingsRulesWords.t('customFieldsSettings.bills'); }, get journal() { return settingsRulesWords.t('customFieldsSettings.journalEntries'); } };
const TYPE_LABELS: Record<CustomFieldType, string> = {
  get text() { return settingsRulesWords.t('customFieldsSettings.text'); }, get number() { return settingsRulesWords.t('customFieldsSettings.number'); }, get date() { return settingsRulesWords.t('customFieldsSettings.dateYyyyMmDd'); }, get choice() { return settingsRulesWords.t('customFieldsSettings.choice'); } };
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

interface RecordLike {
  id: string; name?: string; metadata?: Record<string, unknown>; workspaceId?: string;
}

/**
 * Settings → Custom fields: the definitions, then each record's values. Owners and accountants
 * change the definitions and the values; everyone else reads them. Export always includes the
 * custom-field columns.
 */
export default function CustomFieldsSettings() {
  const words = useArea(settingsRulesWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const customers = useLedgerStore(s => s.customers) as RecordLike[];
  const vendors = useLedgerStore(s => s.vendors) as RecordLike[];
  const items = useLedgerStore(s => s.inventory) as RecordLike[];
  const { updateEntity } = useEntityOperations();
  useLedgerCollections('customers', 'vendors', 'inventory');

  const [draft, setDraft] = useState<CustomFieldDef[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [valuesType, setValuesType] = useState<CustomFieldEntity>('customer');

  const saved = (workspace?.customFields || []) as CustomFieldDef[];
  const defs = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);

  const records = useMemo(() => {
    const lists: Record<CustomFieldEntity, RecordLike[]> = { customer: customers || [], vendor: vendors || [], item: items || [], invoice: [], bill: [], journal: [] };
    return lists[valuesType].filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId)
      .map(r => ({ ...r, name: String(r.name || r.id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [customers, vendors, items, valuesType, workspaceId]);
  const columns = customFieldColumns(defs, valuesType);
  // I-23: per field, what the records of this kind already hold, most used first (worked out once, not per cell)
  const usedValues = useMemo(() => new Map(customFieldColumns(defs, valuesType).map(c =>
    [c.key, suggestionsFrom(records, r => ((r.metadata?.customFields || {}) as Record<string, unknown>)[c.key])]
  )), [defs, valuesType, records]);

  const change = (next: CustomFieldDef[]) => setDraft(next);

  const save = async () => {
    const problem = customFieldProblem(defs);
    if (problem) { toast.error(problem); return; }
    if (!workspace?.id) return;
    setBusy(true);
    try {
      await saveWorkspaceSettings(workspace.id, { customFields: defs });
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, customFields: defs } : w)));
      setDraft(null);
      toast.success(words('customFieldsSettings.customFieldsSaved'));
    } catch {
      toast.error(words('customFieldsSettings.couldNotSaveCustomFields'));
    } finally {
      setBusy(false);
    }
  };

  const saveValue = async (record: RecordLike, key: string, raw: string | number) => {
    const def = defs.find(d => d.entityType === valuesType && d.key === key);
    if (!def) return;
    const coerced = coerceCustomField(def, raw);
    if (!coerced.ok) { toast.error(coerced.reason); return; }
    const current = (record.metadata?.customFields || {}) as Record<string, unknown>;
    const nextValues: Record<string, unknown> = { ...current };
    if (coerced.value === undefined) delete nextValues[key];
    else nextValues[key] = coerced.value;
    await updateEntity(
      valuesType === 'customer' ? 'customers' : valuesType === 'vendor' ? 'vendors' : 'inventory',
      record.id,
      { metadata: { ...(record.metadata || {}), customFields: nextValues } },
      words('customFieldsSettings.saved', { label: def.label, name: String(record.name) }),
    );
  };

  return (
    <section aria-label={words('customFieldsSettings.customFields')} className="p-4 space-y-4 min-w-0">
      <h2>{words('customFieldsSettings.customFields')}</h2>
      <p className="text-sm text-[var(--muted)]">
        {words('customFieldsSettings.extraFieldsYourBusinessNeeds')}
      </p>

      <h3 className="text-sm font-semibold text-[var(--text)]">{words('customFieldsSettings.definitions')}</h3>
      <ReportTableScroll nameFromCaption>
        <RowTable
caption={words('customFieldsSettings.customFieldDefinitions')}
captionClassName={''}
tableClassName={"w-full text-sm"}
headRowClassName={''}
bodyClassName={''}
rows={defs.map((def, index) => ({ def, index }))}
rowKey={({ def }) => def.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"border-b border-[var(--line)]/50"}
columns={[
{ header: words('allocationRulesSettings.name'), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<input aria-label={words('customFieldsSettings.nameField', { index: index + 1 })} className={`input-field ${field} w-40`} dir="auto" disabled={!canChange}
                    value={def.label} onChange={e => change(defs.map(d => (d.id === def.id ? { ...d, label: e.target.value } : d)))} />) },
{ header: words('customFieldsSettings.key'), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<input aria-label={words('customFieldsSettings.keyField', { index: index + 1 })} className={`input-field ${field} w-32`} disabled={!canChange}
                    value={def.key} onChange={e => change(defs.map(d => (d.id === def.id ? { ...d, key: e.target.value } : d)))} />) },
{ header: words('customFieldsSettings.kind'), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<select aria-label={words('customFieldsSettings.kindField', { index: index + 1 })} className={['input-field', field].filter(Boolean).join(' ')} disabled={!canChange} value={def.type}
                    onChange={e => change(defs.map(d => (d.id === def.id ? { ...d, type: e.target.value as CustomFieldType } : d)))}>
                    {(Object.keys(TYPE_LABELS) as CustomFieldType[]).map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                  </select>) },
{ header: words('customFieldsSettings.optionsChoiceField'), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<input aria-label={words('customFieldsSettings.optionsField', { index: index + 1 })} className={`input-field ${field} w-48`} dir="auto" disabled={!canChange || def.type !== 'choice'}
                    placeholder={def.type === 'choice' ? 'A, B, C' : words('customFieldsSettings.onlyChoiceField')}
                    value={(def.choices || []).join(', ')}
                    onChange={e => change(defs.map(d => (d.id === def.id
                      ? { ...d, choices: e.target.value.split(',').map(c => c.trim()).filter(Boolean) } : d)))} />) },
{ header: words('customFieldsSettings.required'), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<input type="checkbox" aria-label={words('customFieldsSettings.requiredField', { index: index + 1 })} disabled={!canChange}
                    checked={Boolean(def.required)}
                    onChange={e => change(defs.map(d => (d.id === def.id ? { ...d, required: e.target.checked } : d)))} />) },
{ header: <span className="sr-only">{words('customFieldsSettings.actions')}</span>, headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: ({ def, index }) => (<button type="button" aria-label={words('customFieldsSettings.removeField', { index: index + 1 })} disabled={!canChange}
                    onClick={() => change(defs.filter(d => d.id !== def.id))} className="text-[var(--neg)] hover:underline">
                    <Trash2 size={16} aria-hidden="true" /> {words('allocationRulesSettings.remove')}
                  </button>) }
]}
/>
        {defs.length === 0 && <p className="text-sm text-[var(--muted)]">{words('customFieldsSettings.noCustomFieldsYet')}</p>}
      </ReportTableScroll>

      {canChange && (
        <div className="flex flex-wrap gap-2" data-print-hide>
          {(Object.keys(ENTITY_LABELS) as CustomFieldEntity[]).map(entityType => (
            <button key={entityType} type="button" disabled={busy}
              onClick={() => {
                const id = secureId('cf_');
                if (!id) { toast.error(words('customFieldsSettings.couldNotCreateSecureIdentifier')); return; }
                change([...defs, {
                  id, entityType, key: `field${defs.length + 1}`,
                  label: words('customFieldsSettings.field', { count: defs.length + 1 }), type: 'text' }]);
              }}
              className="min-h-11 px-4 rounded border border-[var(--line)] inline-flex items-center gap-1">
              <Plus size={16} aria-hidden="true" /> {words('customFieldsSettings.add', { localeLowerCase: ENTITY_LABELS[entityType].toLocaleLowerCase() })}
            </button>
          ))}
          <button type="button" disabled={!dirty || busy} onClick={save}
            className="min-h-11 px-4 rounded border border-[var(--line)] disabled:opacity-50">
            {busy ? words('customFieldsSettings.saving') : words('customFieldsSettings.saveDefinitions')}
          </button>
          {dirty && <button type="button" disabled={busy} onClick={() => setDraft(null)}
            className="min-h-11 px-4 rounded border border-[var(--line)]">{words('customFieldsSettings.discardChanges')}</button>}
        </div>
      )}
      {!canChange && <p className="text-sm text-[var(--muted)]">{words('customFieldsSettings.ownersAccountantsCanChangeThese')}</p>}

      <h3 className="text-sm font-semibold text-[var(--text)]">{words('customFieldsSettings.values')}</h3>
      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">{words('customFieldsSettings.records')}
          <select aria-label={words('customFieldsSettings.whichRecords')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
            value={valuesType} onChange={e => setValuesType(e.target.value as CustomFieldEntity)}>
            {(Object.keys(ENTITY_LABELS) as CustomFieldEntity[]).map(t =>
              <option key={t} value={t}>{ENTITY_LABELS[t]}</option>)}
          </select>
        </label>
        <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={!records.length}
          onClick={() => downloadCsv(`custom-fields-${valuesType}`,
            ['Name', ...CUSTOM_FIELD_CSV_HEADERS(defs, valuesType)],
            records.map(r => [r.name, ...customFieldCsvRow(defs, valuesType, (r.metadata?.customFields || {}) as Record<string, unknown>)]))}>
          {words('customFieldsSettings.exportCsv')}
        </button>
      </div>

      {columns.length === 0 && <p className="text-sm text-[var(--muted)]">
        {words('customFieldsSettings.noCustomFieldsDefinedYet', { localeLowerCase: ENTITY_LABELS[valuesType].toLocaleLowerCase() })}
      </p>}
      {columns.length > 0 && (
        <ReportTableScroll nameFromCaption>
          <RowTable
caption={<>{words('customFieldsSettings.customFieldValues', { localeLowerCase: ENTITY_LABELS[valuesType].toLocaleLowerCase() })}</>}
captionClassName={''}
tableClassName={"w-full text-sm"}
headRowClassName={''}
bodyClassName={''}
rows={records}
rowKey={record => record.id}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]/50"}
columns={[
{ header: words('allocationRulesSettings.name'), headClassName: "text-left py-1 px-2", className: "text-left font-normal py-1 px-2", cell: record => (<bdi>{record.name}</bdi>) },
{ over: columns, head: column => (column.label), headClassName: "text-left py-1 px-2", className: "py-1 px-2", cell: (record, column) => { const def = defs.find(d => d.entityType === valuesType && d.key === column.key);
                    const values = (record.metadata?.customFields || {}) as Record<string, unknown>;
                    const entry = def ? customFieldValues([def], valuesType, values)[0] : undefined;
return (def ? (
                          <InlineEdit
                            kind={def.type === 'choice' ? 'select' : def.type}
                            options={def.type === 'choice' ? (def.choices || []).map(c => ({ value: c, label: c })) : undefined}
                            value={entry?.value}
                            label={words('customFieldsSettings.of', { label: def.label, name: record.name })}
                            canEdit={canChange}
                            placeholder="—"
                            // I-23: a text field suggests what the records of this kind already hold for it
                            suggestions={def.type === 'text' ? usedValues.get(column.key) : undefined}
                            validate={next => fieldValueProblem(def, next)}
                            onSave={next => saveValue(record, column.key, next)}
                          />
                        ) : '—'); } }
]}
/>
          {records.length === 0 && <p className="text-sm text-[var(--muted)]">{words('customFieldsSettings.noRecordsLoadedWorkspace')}</p>}
        </ReportTableScroll>
      )}

      <p className="text-xs text-[var(--muted)]">
        {words('customFieldsSettings.requiredFieldMustCarryValue')}
      </p>
    </section>
  );
}
