import { RowTable } from '../ui/RowTable';
import React, { useMemo, useState } from 'react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { deleteField } from '../../lib/db/firestore';
import { binLocationFieldPath, binLocationProblem, itemBinForLocation, warehouseLocationOptions, NO_LOCATION_VALUE } from '../../lib/warehouseWorkflows';
import type { InventoryItem, ItemBinLocation } from '../../types';
import InlineEdit from '../ui/InlineEdit';
import { suggestionsFrom } from '../../lib/inlineEdit';
import ReportTableScroll from './ReportTableScroll';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: 'SKU' } as const;

const field = 'min-h-11 min-w-0 max-w-full border rounded px-3 bg-[var(--panel)] text-[var(--text)]';

export default function WarehouseBinLocationsPanel() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const inventory = useLedgerStore(state => state.inventory) as InventoryItem[];
  const nodes = useLedgerStore(state => state.dimensionNodes || []);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const failed = useDataNeedsStore(state => state.failed);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const user = useAuthStore(state => state.user);
  const isGuest = useAuthStore(state => state.isGuest);
  const role = useCurrentRole();
  const { loading } = useLedgerCollections('inventory');
  const { updateEntity } = useEntityOperations();
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [query, setQuery] = useState('');

  const items = useMemo(() => inventory.filter(item => Boolean(workspaceId) && item.workspaceId === workspaceId && item.itemType !== 'service')
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })), [inventory, workspaceId]);
  const locations = useMemo(() => warehouseLocationOptions(nodes, items), [nodes, items]);
  const locationId = locations.some(option => option.id === selectedLocationId)
    ? selectedLocationId
    : locations.find(option => option.status !== 'archived')?.id || locations[0]?.id || NO_LOCATION_VALUE;
  const location = locations.find(option => option.id === locationId);
  const locationUnarchived = Boolean(location && location.status !== 'archived');
  const canEdit = Boolean(user && !isGuest && ['owner', 'accountant', 'bookkeeper'].includes(role) && workspaceId && locationUnarchived && !loading);
  const partial = Boolean(truncated.inventory || failed.inventory);

  const visibleItems = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return items;
    return items.filter(item => `${item.name} ${item.sku}`.toLocaleLowerCase().includes(term));
  }, [items, query]);

  // I-23: the bins this location already uses (on every loaded item, not only the filtered ones), most used first
  const binsInLocation = useMemo(() => (location && location.id !== NO_LOCATION_VALUE
    ? suggestionsFrom(items, item => itemBinForLocation(item, location.id)) : []), [items, location]);

  const saveBin = async (item: InventoryItem, next: string | number) => {
    const bin = String(next).trim();
    const problem = binLocationProblem(locationId, bin);
    if (problem) throw new Error(problem);
    if (!workspaceId || !user || isGuest || !['owner', 'accountant', 'bookkeeper'].includes(role)) throw new Error(t('warehouseBinLocationsPanel.yourWorkspaceSessionEditPermission'));
    if (loading) throw new Error(t('warehouseBinLocationsPanel.waitCurrentWorkspaceInventoryFinish'));
    const path = binLocationFieldPath(locationId);
    if (!path) throw new Error(t('warehouseBinLocationsPanel.chooseLocationBeforeAssigningBin'));
    const value: ItemBinLocation = {
      locationId,
      bin,
      updatedAt: new Date().toISOString(),
      updatedByUid: user.uid,
      updatedByName: user.displayName || user.email || 'Workspace user',
    };
    await updateEntity('inventory', item.id, {
      [path]: bin ? value : deleteField(),
    } as Record<string, unknown>, bin ? t('warehouseBinLocationsPanel.binSaved', { bin, name: item.name }) : t('warehouseBinLocationsPanel.binCleared', { name: item.name }));
  };

  return <section aria-label={reportText('r.bin-locations', 'Bin locations')} className="space-y-4 min-w-0">
    <div>
      <h3 className="text-lg font-semibold">{reportText('r.bin-locations', 'Bin locations')}</h3>
      <p className="text-sm text-[var(--muted)]">{reportText('r.assign-a-bin-within-an-existing-location-dimensi', 'Assign a bin within an existing Location dimension. A bin is a label only: it does not allocate, reserve, count, or move stock.')}</p>
    </div>
    {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-inventory', 'Loading inventory…')}</p>}
    {partial && <p role="alert" className="text-sm text-[var(--muted)]">{reportText('r.the-inventory-list-is-capped-or-failed-only-the', 'The inventory list is capped or failed. Only the loaded items are shown; an edit here changes only the selected item.')}</p>}

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">{reportText('r.location', 'Location')}
        <select aria-label={reportText('r.bin-location', 'Bin location')} className={['input-field', field].filter(Boolean).join(' ')} value={locationId} onChange={event => setSelectedLocationId(event.target.value)}>
          {!locations.length && <option value={NO_LOCATION_VALUE}>{reportText('r.no-location-values-are-configured', 'No Location values are configured')}</option>}
          {locations.map(option => <option key={option.id} value={option.id}>{option.description || option.id}{option.status === 'archived' ? ` ${reportText('r.archived', '(archived)')}` : ''}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">{reportText('r.find-item', 'Find item')}
        <input aria-label={reportText('r.find-item-for-bin', 'Find item for bin')} type="search" className={['input-field', field].filter(Boolean).join(' ')} value={query} onChange={event => setQuery(event.target.value)} placeholder={reportText('r.name-or-sku', 'Name or SKU')} />
      </label>
      <span className="text-sm text-[var(--muted)]">{visibleItems.length} {reportText('r.of', 'of')} {items.length} {reportText('r.loaded-stock-item-s', 'loaded stock item(s)')}</span>
    </div>

    {!locations.length && <p className="text-sm text-[var(--muted)]">{reportText('r.create-a-location-value-in-labels-before-assigni', 'Create a Location value in Labels before assigning bins. You can still view the loaded inventory below.')}</p>}
    {location?.status === 'archived' && <p className="text-sm text-[var(--muted)]">{reportText('r.this-location-is-archived-existing-bin-labels-ar', 'This Location is archived. Existing bin labels are shown read-only and cannot be changed.')}</p>}

    <ReportTableScroll allowDisplayedExport={false}>
      <RowTable
        caption={
          <>
            {reportText('r.inventory-bin-assignments', 'Inventory bin assignments')}
            {location ? ` ${fill(reportText('r.at-0', 'at {0}'), { 0: location.description || location.id })}` : ''}
          </>
        }
        captionClassName=""
        tableClassName="w-full text-sm"
        headRowClassName=""
        bodyClassName=""
        rowClassName="border-b border-[var(--line)]/50"
        rows={visibleItems.map((item) => {
          const current = location && location.id !== NO_LOCATION_VALUE ? itemBinForLocation(item, location.id) : '';
          const label = t('warehouseBinLocationsPanel.bin', { name: item.name, description: location?.description || location?.id || t('salesByTerritoryReportView.location') });
          return { item, current, label };
        })}
        rowKey={({ item }) => item.id}
        columns={[
          { header: reportText('r.item', 'Item'), headClassName: 'text-left py-2 px-2', className: 'text-left font-medium py-2 px-2', cell: ({ item }) => item.name },
          { header: CODE_NAMES.c0, headClassName: 'text-left py-2 px-2', className: 'py-2 px-2', cell: ({ item }) => <bdi>{item.sku || '—'}</bdi> },
          {
            header: reportText('r.bin', 'Bin'),
            headClassName: 'text-left py-2 px-2', className: 'py-2 px-2 min-w-48',
            cell: ({ item, current, label }) =>
              location && location.id !== NO_LOCATION_VALUE ? (
                <InlineEdit
                  kind="text"
                  label={label}
                  value={current}
                  placeholder={reportText('r.assign-bin', 'Assign bin')}
                  canEdit={canEdit}
                  suggestions={binsInLocation}
                  onSave={(next) => saveBin(item, next)}
                />
              ) : (
                <span className="text-[var(--muted)]">{current || reportText('r.no-location-assigned', 'No Location assigned')}</span>
              ),
          },
        ]}
      />
      {visibleItems.length === 0 && <p className="p-3 text-sm text-[var(--muted)]">{reportText('r.no-inventory-items-match-this-search', 'No inventory items match this search.')}</p>}
    </ReportTableScroll>
  </section>;
}
