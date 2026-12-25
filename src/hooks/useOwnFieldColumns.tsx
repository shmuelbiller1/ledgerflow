import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useAuthStore } from '../stores/useAuthStore';
import { customFieldColumns, customFieldCsvRow, customFieldValues, storedCustomFields as storedValues, type CustomFieldDef, type CustomFieldEntity } from '../lib/customFields';
import type { ListExportConfig } from '../lib/listCsvExports';
import { formatDate } from '../lib/utils';

const NO_FIELDS: CustomFieldDef[] = [];

interface ListParts<T> { columns: ColumnDef<T, unknown>[]; columnNames: string[]; exportConfig: ListExportConfig<T> }

/**
 * A list with the owner's own fields for this kind of record as columns (OR-3): shown, sorted, hidden with the column chooser
 * and written by "Export CSV" like any other. They stand just before the Actions column, so the places of the list's own
 * columns do not move. `actions` is false for a list that shows no Actions column. Without own fields the list is unchanged.
 */
export function useOwnFieldColumns<T extends object>(entityType: CustomFieldEntity, parts: ListParts<T>, actions = true): ListParts<T> & { ownCount: number } {
  const defs = useAuthStore(s => (s.getCurrentWorkspace()?.customFields as CustomFieldDef[] | undefined) ?? NO_FIELDS);
  const own = useMemo(() => defs.filter(def => def.entityType === entityType), [defs, entityType]);
  const after = actions ? 1 : 0;
  const { columns, columnNames, exportConfig } = parts;
  const withOwn = useMemo(() => {
    if (!own.length) return columns;
    const added = own.map((def): ColumnDef<T, unknown> => ({
      id: `own:${def.key}`,
      header: def.label,
      accessorFn: row => customFieldValues([def], entityType, storedValues(row))[0]?.value,
      // records without a value stay at the end, whichever way the list is sorted
      sortUndefined: 'last',
      sortDescFirst: false,
      sortingFn: def.type === 'number' ? 'basic' : 'alphanumeric',
      cell: ({ getValue }) => {
        const value = getValue() as string | number | undefined;
        return <bdi className="text-[var(--text)]">{value === undefined ? '—' : def.type === 'date' ? formatDate(String(value)) : String(value)}</bdi>;
      },
    }));
    return [...columns.slice(0, columns.length - after), ...added, ...columns.slice(columns.length - after)];
  }, [own, columns, entityType, after]);
  if (!own.length) return { ...parts, ownCount: 0 };

  const first = columnNames.length - after;
  // the chooser tells its columns apart by name, so an own field called "Date" gets another one
  const names = customFieldColumns(own, entityType).reduce<string[]>((all, { label }) => {
    let name = label;
    for (let n = 2; all.includes(name) || columnNames.includes(name); n++) name = `${label} (${n})`;
    return [...all, name];
  }, []);
  return {
    ownCount: own.length,
    columns: withOwn,
    columnNames: [...columnNames.slice(0, first), ...names, ...columnNames.slice(first)],
    exportConfig: {
      ...exportConfig,
      headers: [...exportConfig.headers, ...names],
      columns: [...exportConfig.headers.map((_, i) => exportConfig.columns?.[i] ?? null), ...names.map((_, i) => first + i)],
      mapRow: row => [...exportConfig.mapRow(row), ...customFieldCsvRow(own, entityType, storedValues(row))],
    },
  };
}
