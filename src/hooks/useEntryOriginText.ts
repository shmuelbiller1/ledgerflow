import { entryOriginOf, ORIGIN_NOT_RECORDED, type EntryOriginFilter } from '../lib/entryOrigin';
import { entryOriginWords } from '../locales/areas/entry-origin';
import { useArea } from '../locales/useArea';

/** The words for how an entry came in: the filter, the entry itself, the history page and the downloads use the same ones. */
export function useEntryOriginText() {
  const text = useArea(entryOriginWords);
  const ways: Record<EntryOriginFilter, string> = {
    person: text('way.person'),
    bank_line: text('way.bank_line'),
    auto_match: text('way.auto_match'),
    auto_rule: text('way.auto_rule'),
    import: text('way.import'),
    recurring: text('way.recurring'),
    flo_draft: text('way.flo_draft'),
    app_draft: text('way.app_draft'),
    app_record: text('way.app_record'),
    flo_record: text('way.flo_record'),
    api: text('way.api'),
    system: text('way.system'),
    [ORIGIN_NOT_RECORDED]: text('way.not_recorded'),
  };
  const wayText = (way: EntryOriginFilter): string => ways[way] ?? ways[ORIGIN_NOT_RECORDED];
  return {
    label: text('label'),
    all: text('all'),
    ways: Object.entries(ways) as Array<[EntryOriginFilter, string]>,
    wayText,
    /** one entry's own way in, with the app's or key's name when there is one */
    originText: (entry: { entryOrigin?: unknown }): string => {
      const origin = entryOriginOf(entry);
      if (origin?.via === 'app_record') {
        const name = origin.through || origin.app;
        return name ? text('through', { name }) : wayText('app_record');
      }
      const way = wayText(origin?.via ?? ORIGIN_NOT_RECORDED);
      return origin?.app ? text('with', { way, name: origin.app }) : way;
    },
  };
}
