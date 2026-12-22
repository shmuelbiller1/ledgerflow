import type { ItemDetails } from './stockMoves';
import { byCodeUnit } from './codeUnitOrder';

export interface InventoryAsOfRow {
  itemId: string;
  name: string;
  quantity: number | null;
  valueCents: number | null;
  unitCostCents: number | null;
  unknownReason?: string;
}

export interface InventoryAsOf {
  asOf: string;
  rows: InventoryAsOfRow[];
  knownValueCents: number;
  unknownItems: number;
  complete: boolean;
  negativeStockItems: number;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function inventoryAsOf(input: {
  asOf: string;
  items: Array<{ id: string; name?: string; quantityAtHand?: number; itemType?: string; createdAt?: string }>;
  toToday: ItemDetails[];
  itemsPartial?: boolean;
}): InventoryAsOf {
  const now = new Map(input.toToday.map(d => [d.itemId, d]));
  const items = new Map(input.items.map(i => [i.id, i]));
  const ids = [...new Set([...input.items.map(i => i.id), ...input.toToday.map(d => d.itemId)])];
  const historyStart = input.toToday.flatMap(d => d.moves.map(m => m.writtenOn || '')).filter(Boolean).sort(byCodeUnit)[0];

  const rows = ids.map((itemId): InventoryAsOfRow => {
    const item = items.get(itemId);
    const today = now.get(itemId);
    const name = item?.name || today?.itemName || itemId;
    const onHand = round6(Number(item?.quantityAtHand) || 0);
    const unknown = (unknownReason: string): InventoryAsOfRow => ({ itemId, name, quantity: null, valueCents: null, unitCostCents: null, unknownReason });
    if (!today) {
      if (onHand !== 0) return unknown(`${onHand} on hand today with no stock history, so its stock on ${input.asOf} is not known`);
      const created = String(item?.createdAt || '').slice(0, 10);
      const provenZero = item?.itemType === 'service' || (created && created > input.asOf) || (created && historyStart && created >= historyStart);
      if (!provenZero) return unknown(`no stock history, and it may have held stock before the history was kept`);
      return { itemId, name, quantity: 0, valueCents: 0, unitCostCents: 0 };
    }
    const startsAt = round6(today.closing.quantity - (today.received - today.issued));
    if (startsAt !== 0) return unknown(`its stock history starts at ${startsAt} units (stock from before the history was kept)`);
    const dated = today.moves.filter(m => m.date <= input.asOf);
    if (!item && round6(today.closing.quantity) !== 0) {
      if (input.itemsPartial) return unknown(`it is not in the loaded item list (the list is capped), so its stock on ${input.asOf} is not checked`);
      if (dated.length > 0) return unknown(`it was deleted with ${today.closing.quantity} still in its stock history, which does not say when that stock went`);
      return { itemId, name, quantity: 0, valueCents: 0, unitCostCents: 0 };
    }
    if (item && round6(today.closing.quantity) !== onHand) return unknown(`its stock history ends at ${today.closing.quantity}, but ${onHand} are on hand`);
    const quantity = round6(dated.reduce((sum, m) => sum + (Number(m.quantity) || 0), 0));
    const valueCents = Math.round(dated.reduce((sum, m) => sum + (Number(m.valueCents) || 0), 0));
    return {
      itemId, name, quantity,
      valueCents: quantity > 0 ? valueCents : 0,
      unitCostCents: quantity > 0 ? Math.round(valueCents / quantity) : 0,
    };
  }).filter(r => r.quantity !== 0 || r.unknownReason || (r.valueCents ?? 0) !== 0);

  const known = rows.filter(r => r.quantity !== null);
  return {
    asOf: input.asOf,
    rows: rows.sort((a, b) => (b.valueCents ?? -1) - (a.valueCents ?? -1) || a.name.localeCompare(b.name)),
    knownValueCents: known.reduce((s, r) => s + (r.valueCents || 0), 0),
    unknownItems: rows.length - known.length,
    complete: known.length === rows.length,
    negativeStockItems: known.filter(r => (r.quantity || 0) < 0).length,
  };
}
