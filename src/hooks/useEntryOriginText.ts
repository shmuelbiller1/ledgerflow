import { entryOriginOf, ORIGIN_NOT_RECORDED, type EntryOriginFilter } from '../lib/entryOrigin';
import { useScreenText } from '../lib/i18n/screenText';
import { JOURNAL_TOOLBAR_TEXT } from '../lib/i18n/screens/journalToolbarText';

/** The words for how an entry came in: the filter, the entry itself, the history page and the downloads use the same ones. */
export function useEntryOriginText() {
  const text = useScreenText(JOURNAL_TOOLBAR_TEXT);
  const ways: Record<EntryOriginFilter, string> = {
    person: text('journal.entered.person', 'By a person'),
    bank_line: text('journal.entered.bank_line', 'From a bank line'),
    import: text('journal.entered.import', 'From an imported file'),
    recurring: text('journal.entered.recurring', 'By a repeating entry'),
    flo_draft: text('journal.entered.flo_draft', 'From an accepted Flo draft'),
    app_draft: text('journal.entered.app_draft', 'From an accepted draft of a connected app'),
    api: text('journal.entered.api', 'By an API key'),
    system: text('journal.entered.system', 'By the system'),
    [ORIGIN_NOT_RECORDED]: text('journal.entered.not_recorded', 'Not recorded'),
  };
  const wayText = (way: EntryOriginFilter): string => ways[way] ?? ways[ORIGIN_NOT_RECORDED];
  return {
    label: text('journal.entered', 'How it was entered'),
    all: text('journal.enteredAll', 'Entered any way'),
    ways: Object.entries(ways) as Array<[EntryOriginFilter, string]>,
    wayText,
    /** one entry's own way in, with the app's or key's name when there is one */
    originText: (entry: { entryOrigin?: unknown }): string => {
      const origin = entryOriginOf(entry);
      const way = wayText(origin?.via ?? ORIGIN_NOT_RECORDED);
      return origin?.app ? text('journal.enteredWith', '{way}: {name}', { way, name: origin.app }) : way;
    },
  };
}
