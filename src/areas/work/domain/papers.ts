/**
 * The table `documents` holds more than files. Hourly rates, everybody's hours and what a person follows are kept there
 * too, and the screens show those only to the people they are for. A reading tool that is asked for `documents` leaves
 * them out; `timeEntries` and `recordStages` are lists of their own for a connected app, without rates or people.
 */
import { RATES_KIND, TIME_KIND } from '../../../lib/timeEntries';
import { WATCH_KIND } from '../../../lib/watches';

export const PRIVATE_PAPER_KINDS: readonly string[] = [RATES_KIND, TIME_KIND, WATCH_KIND];

/** Lists an app can ask for by name that are one kind of row in `documents`. */
export const PAPER_LISTS: Readonly<Record<string, string>> = { timeEntries: TIME_KIND, recordStages: 'recordStage' };
