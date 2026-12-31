import { PLAIN_RECORD_SERVER_KEYS, isPlainRecordCollection } from './plainRecords';

type Row = Record<string, unknown>;

/**
 * What a screen showed when somebody changed a record: sent with the save (`opened`), so that the server can refuse a save that
 * would put a colleague's later change back unseen (`changedSinceOpened` on the server says when that is).
 */

/** What this tab saved itself, until the list brings the record back: the second quick change of one person is no conflict. */
const own = new Map<string, { shown: string; fields: Row }>();
const key = (path: string, id: string) => `${path}/${id}`;
const when = (row: Row) => JSON.stringify(row.updatedAt ?? null);

/** A field, or one inside it (`binLocations.store-1`). */
function valueAt(row: Row, field: string): unknown {
  if (Object.hasOwn(row, field)) return row[field];
  return field.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' && Object.hasOwn(at, part) ? (at as Row)[part] : undefined), row);
}

/** The fields `data` sends as `shown` had them, with its `updatedAt`; nothing for a record that never had one. */
export function openedRecord(path: string, id: string, shown: object | undefined, data: Row): { opened?: Row } {
  const row = (shown || {}) as Row;
  if (!row.updatedAt) return {};
  const mine = own.get(key(path, id));
  const now = mine?.shown === when(row) ? { ...row, ...mine.fields } : row;
  const fields = Object.keys(data).filter(field => !(PLAIN_RECORD_SERVER_KEYS as readonly string[]).includes(field));
  return { opened: { ...Object.fromEntries(fields.map(field => [field, valueAt(now, field) ?? null])), updatedAt: row.updatedAt } };
}

/** After a save that went through: what `shown` now says as far as this tab knows. */
export function rememberSaved(path: string, id: string, shown: object | undefined, data: Row): void {
  const row = (shown || {}) as Row;
  if (!row.updatedAt) return;
  const before = own.get(key(path, id));
  const fields: Row = { ...(before?.shown === when(row) ? before.fields : {}) };
  for (const [field, value] of Object.entries(data)) {
    // the parts of a customer's or a document's metadata are merged on the server, an ordinary record's is written whole
    const merged = field === 'metadata' && !isPlainRecordCollection(path) && value && typeof value === 'object';
    fields[field] = merged ? { ...((fields.metadata ?? row.metadata) as Row | undefined), ...(value as Row) } : value;
  }
  own.set(key(path, id), { shown: when(row), fields });
}
