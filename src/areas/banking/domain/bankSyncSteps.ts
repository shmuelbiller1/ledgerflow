/**
 * LB-09: the server reads a long bank history in steps, each small enough for one request, and answers which banks
 * have `more`. The screens ask again until nothing is left, so one press of Sync downloads all of it.
 */
export interface BankSyncAnswer {
  success?: boolean;
  synced?: number;
  storedLines?: number;
  more?: unknown[];
  failed?: unknown[];
  busy?: unknown[];
  needsReconnect?: unknown[];
  message?: string;
  error?: string;
  [key: string]: unknown;
}

/** 200 steps of 2,500 rows; past that the person presses Sync again and it goes on from there. */
const MAX_STEPS = 200;

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** `step` syncs the given connections, or all of them when it is given none (the first step). */
export async function syncAllSteps(step: (bankIds?: string[]) => Promise<BankSyncAnswer>): Promise<BankSyncAnswer> {
  const total = await step();
  let { more } = total;
  for (let steps = 1; listOf(more).length > 0 && steps < MAX_STEPS; steps++) {
    // only the ones that have more: a bank that is done never keeps the next one waiting
    const answer = await step(listOf(more).map(bank => String((bank as { bankId?: unknown }).bankId)));
    total.success = Boolean(total.success || answer.success);
    if (answer.storedLines !== undefined) total.storedLines = (total.storedLines ?? 0) + answer.storedLines;
    for (const list of ['failed', 'busy', 'needsReconnect'] as const) total[list] = [...listOf(total[list]), ...listOf(answer[list])];
    more = answer.more;
    if (!answer.synced) break;
  }
  return { ...total, more };
}
