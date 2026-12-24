/**
 * How a ledger entry came into the books (owner, 23 Dec; docs/PLAN.md §20). The server writes it when the entry is
 * created and nothing changes it afterwards, so a person can find everything that came in one way. Entries from
 * before this was recorded have none, and are shown as not recorded, never as a guess.
 */
export const ENTRY_CHANNELS = ['person', 'bank_line', 'auto_match', 'auto_rule', 'import', 'recurring', 'flo_draft', 'app_draft', 'app_record', 'flo_record', 'api', 'system'] as const;
export type EntryChannel = typeof ENTRY_CHANNELS[number];

export interface EntryOrigin {
  via: EntryChannel;
  /** the command that made the entry, such as `payments.create` */
  command?: string;
  /** the connected app or API key, by the name its owner gave it */
  app?: string;
  /** `app_draft` only: the connection's own id, because two connections may carry one name */
  appId?: string;
  /** the record it came from, such as a bank line or a repeating entry */
  from?: { kind: string; id: string };
  /** `auto_match` only: the one invoice or bill that fitted the bank line. `switchedOnBy`: the owner who had the switch on, also for `auto_rule` */
  pays?: { kind: 'invoice' | 'bill'; id: string };
  /** the owner who turned the switch on (`auto_match`, `app_record` and `flo_record`) */
  switchedOnBy?: string;
  /** `app_record` only: the name of the connection the work was recorded through, never a person's approval */
  through?: string;
  /** `auto_rule` only: the rule that covered the bank line, and the owner who let it record alone */
  rule?: { id: string; name: string; approvedBy: string };
}

/** The filter's value for entries made before the way in was recorded. */
export const ORIGIN_NOT_RECORDED = 'not_recorded';
export type EntryOriginFilter = EntryChannel | typeof ORIGIN_NOT_RECORDED;

/** The stored way in, or null when there is none that can be read. */
export function entryOriginOf(entry: { entryOrigin?: unknown } | null | undefined): EntryOrigin | null {
  const origin = entry?.entryOrigin;
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return null;
  return (ENTRY_CHANNELS as readonly unknown[]).includes((origin as EntryOrigin).via) ? origin as EntryOrigin : null;
}

export const entryOriginFilterOf = (entry: { entryOrigin?: unknown }): EntryOriginFilter => entryOriginOf(entry)?.via ?? ORIGIN_NOT_RECORDED;
