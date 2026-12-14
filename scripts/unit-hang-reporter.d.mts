export interface UnitHangEventData {
  file?: string;
  line?: number;
  column?: number;
  nesting?: number;
  name?: string;
}

export interface ActiveUnitHangEntry {
  key: string;
  name: string;
  file: string;
  nesting: number;
  startedAt: number;
}

export function entryKey(data?: UnitHangEventData): string;

export function unitLongRunningAnnotations(
  activeEntries: Iterable<ActiveUnitHangEntry>,
  now?: number,
  limitMs?: number,
  announced?: Set<string>,
  root?: string,
): string[];

export default function unitHangReporter(
  source: AsyncIterable<{ type?: string; data?: UnitHangEventData }>,
): AsyncGenerator<string, void, unknown>;
