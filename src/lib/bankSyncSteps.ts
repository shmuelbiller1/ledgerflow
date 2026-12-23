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

const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

export async function syncAllSteps(step: () => Promise<BankSyncAnswer>): Promise<BankSyncAnswer> {
  let answer = await step();
  let stored = answer.storedLines ?? 0;
  let success = Boolean(answer.success);
  for (let steps = 1; count(answer.more) > 0 && steps < MAX_STEPS; steps++) {
    // only banks that failed, are busy or need a login are left over: asking again would not move them on
    if (!answer.synced) break;
    answer = await step();
    stored += answer.storedLines ?? 0;
    success = success || Boolean(answer.success);
  }
  return { ...answer, success, ...(answer.storedLines === undefined ? {} : { storedLines: stored }) };
}
