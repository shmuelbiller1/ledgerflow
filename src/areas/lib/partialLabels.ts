const ONE_LABEL = 'dimensions.';
const isMap = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * A record as a partial update leaves it, where the update may name one label ("dimensions.world") instead of the whole map.
 * The check of a company's closed month has to see what will be saved.
 */
export function withPartialLabels(stored: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...stored, ...update };
  for (const [key, value] of Object.entries(update)) {
    if (!key.startsWith(ONE_LABEL)) continue;
    delete merged[key];
    merged.dimensions = { ...(isMap(merged.dimensions) ? merged.dimensions : {}), [key.slice(ONE_LABEL.length)]: value };
  }
  return merged;
}

/** Whether every label a partial update sends holds one name (or nothing): an object there makes the reports fail. */
export function labelsAreText(update: Record<string, unknown>): boolean {
  const sent = [
    ...(update.dimensions === undefined || update.dimensions === null ? [] : isMap(update.dimensions) ? Object.values(update.dimensions) : [{}]),
    ...Object.entries(update).filter(([key]) => key.startsWith(ONE_LABEL)).map(([key, value]) => (key.split('.').length > 2 ? {} : value)),
  ];
  return sent.every(value => value === null || typeof value === 'string');
}
