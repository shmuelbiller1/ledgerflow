import { OWNERS } from './types';
import { signInRequired } from './sharedRefusals';
import { trimmedText, trimmedNonempty, nonempty, z } from '../../lib/validation';
import type { CommandDefinition } from './types';
import type { SetupEmailChoice } from '../../lib/onboardingEmails';
import { LANGUAGES } from '../../locales/config';

/**
 * The settings a person keeps on their own profile: which notices they want, and how each report is laid out.
 *
 * Both were `updateDoc(doc(db, 'users', uid), …)` from the browser. Neither is a ledger row, so the failure is
 * quieter than a bad posting and easier to miss: the tab typed `updatedAt` itself, a save on report A wrote the
 * whole `reportPreferences` map (so saving A in one tab and B in another left only B), nothing was audited, and
 * an `updatedAt` written by a clock that is a few minutes fast could make the next save look older than what is
 * stored.
 *
 * One command, because it is one row and one act: *this is how I want my own profile set*. It is `scope: 'person'`
 * — the row is the caller's, so there is no workspace to name and no role to check — and it merges rather than
 * replaces: a notice that is not mentioned keeps its old value, and a report's layout is written as its own dotted
 * field so the other reports' layouts survive.
 *
 * What it is **not**: a way to change someone else's profile (the row is `ctx.actor`'s), or a place to put a
 * workspace setting (`workspace.settings` owns those) or a role (`workspace.updaterole`).
 */
const text = (max: number) => trimmedText.max(max);

/**
 * #1226: the first-month checklist's self-reported marks, carried on the person's own profile so they
 * survive a new device. Bounded by construction — the five step ids are the only keys allowed, and a
 * value is a boolean — so a profile row cannot be used as a general-purpose store. Keyed by workspace,
 * because "the first invoice in this book" is not "the first invoice anywhere".
 */
export const FIRST_MONTH_STEP_IDS = ['bank', 'opening-balances', 'first-invoice', 'first-reconciliation', 'first-vat-report'] as const;
const isFirstMonthStep = (key: string): boolean => (FIRST_MONTH_STEP_IDS as readonly string[]).includes(key);

/** A notice toggle or a chosen digest hour: the screen's own scalars, kept scalar. */
const prefValue = z.union([z.boolean(), z.number().finite(), trimmedText.max(200)]);

export const userPreferencesInput = z.object({
  /** The notices this person wants; merged per key, so a save that mentions one does not clear the rest. */
  notificationPrefs: z.record(trimmedNonempty.max(80), prefValue).optional(),
  /**
   * One report's layout. `scopeKey` is what the client already computes for the report — the pair of person and
   * workspace — so the command does not guess it and two layouts in the same book cannot collide.
   */
  reportPreferences: z.object({
    scopeKey: text(200).min(1),
    workspaceId: text(200).min(1),
    preferences: z.record(trimmedNonempty.max(80), z.unknown()),
  }).strict().optional(),
  /**
   * The person's whole screen setup (button order, pinned pages, columns, …: src/lib/layoutPreferences.ts),
   * replaced as one value so a reset on one device is a reset everywhere.
   */
  layoutPreferences: z.object({
    values: z.record(nonempty.max(1_000), z.string().max(20_000))
      .refine(v => Object.keys(v).length <= 300, 'At most 300 layout settings'),
  }).strict().optional(),
  /**
   * #1226: one workspace's first-month checklist. Only the named steps are written (a mark or an
   * unmark), so two devices marking two different steps both land; the other steps and the other
   * workspaces' marks are carried over from the row this transaction read.
   */
  firstMonthProgress: z.object({
    workspaceId: text(200).min(1),
    // Only the five steps, each a boolean. (An enum-keyed record would demand all five on every save,
    // which is the opposite of a per-step write: two devices must be able to mark two different steps.)
    steps: z.record(text(60).min(1), z.boolean())
      .refine(v => Object.keys(v).length > 0, 'Name at least one step')
      .refine(v => Object.keys(v).every(isFirstMonthStep), 'Only the five first-month steps exist'),
  }).strict().optional(),
  /** #1223: the setup emails (day 1, 3 and 7) for one set of books: sent only to an owner who asked for them. */
  setupEmails: z.object({
    workspaceId: text(200).min(1),
    on: z.boolean(),
    language: z.enum(LANGUAGES),
  }).strict().optional(),
  /** The Connect your AI reminder hidden by this person for one set of books, so it stays hidden on every device. */
  connectAiDismissed: z.object({
    workspaceId: text(200).min(1),
    dismissed: z.boolean(),
  }).strict().optional(),
}).strict();
type UserPreferencesInput = z.output<typeof userPreferencesInput>;

export type UserPreferencesResult = { changed: string[] };

export const userPreferencesCommand: CommandDefinition<typeof userPreferencesInput, UserPreferencesResult> = {
  name: 'user.preferences', apiKeyScope: 'write:workspaces',
  input: userPreferencesInput,
  roles: OWNERS,
  scope: 'person',
  peopleOnly: true,
  async handler(ctx, tx, input: UserPreferencesInput) {
    if (input.notificationPrefs === undefined && input.reportPreferences === undefined
      && input.layoutPreferences === undefined && input.firstMonthProgress === undefined && input.setupEmails === undefined
      && input.connectAiDismissed === undefined) {
      throw Object.assign(new Error(
        'Nothing was sent to save: name the notices you want, or one report’s layout.',
      ), { code: 'INVALID_INPUT' });
    }
    const ref = ctx.db.collection('users').doc(ctx.actor);
    const snapshot = await tx.get(ref);
    const current = (snapshot.data() || {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { updatedAt: now };
    const changed: string[] = [];

    if (input.notificationPrefs !== undefined) {
      const existing = (current.notificationPrefs || {}) as Record<string, unknown>;
      patch.notificationPrefs = { ...existing, ...input.notificationPrefs };
      changed.push('notificationPrefs');
    }

    if (input.layoutPreferences !== undefined) {
      patch.layoutPreferences = { values: input.layoutPreferences.values, updatedAt: now };
      changed.push('layoutPreferences');
    }

    if (input.reportPreferences !== undefined) {
      const { scopeKey, workspaceId, preferences } = input.reportPreferences;
      // the map is re-written from the row this transaction read: one report's layout is added or replaced and
      // every other book's is carried over untouched. The owner fields come last — a layout may say anything about
      // how it looks, never about whose it is.
      const existing = (current.reportPreferences || {}) as Record<string, unknown>;
      patch.reportPreferences = {
        ...existing,
        [scopeKey]: { ...preferences, uid: ctx.actor, workspaceId, updatedAt: now },
      };
      changed.push(`reportPreferences.${scopeKey}`);
    }

    if (input.firstMonthProgress !== undefined) {
      const { workspaceId, steps } = input.firstMonthProgress;
      const existing = (current.firstMonthProgress || {}) as Record<string, unknown>;
      const forBook = { ...((existing[workspaceId] || {}) as Record<string, unknown>) };
      const before = { ...forBook };
      for (const [step, done] of Object.entries(steps)) {
        if (done) forBook[step] = true;
        else delete forBook[step];
      }
      // Nothing to write when the marks are what is already stored: a double-tap on one device, or two
      // devices marking the same step, must not rewrite the row and move its timestamp for no reason.
      if (JSON.stringify(before) !== JSON.stringify(forBook)) {
        patch.firstMonthProgress = { ...existing, [workspaceId]: forBook };
        changed.push(`firstMonthProgress.${workspaceId}`);
      }
    }

    if (input.setupEmails !== undefined) {
      const { workspaceId, on, language } = input.setupEmails;
      const existing = (current.setupEmails || {}) as Record<string, SetupEmailChoice | undefined>;
      const before = existing[workspaceId];
      if (on !== Boolean(before) || (on && before?.language !== language)) {
        const others = Object.fromEntries(Object.entries(existing).filter(([id]) => id !== workspaceId));
        // the days are counted from the moment the person asked; a change of language does not start them again
        patch.setupEmails = on ? { ...others, [workspaceId]: { since: before?.since || now, language } } : others;
        changed.push(`setupEmails.${workspaceId}`);
      }
    }

    if (input.connectAiDismissed !== undefined) {
      const { workspaceId, dismissed } = input.connectAiDismissed;
      const existing = (current.connectAiDismissed || {}) as Record<string, unknown>;
      if (dismissed) {
        if (existing[workspaceId] !== true) {
          patch.connectAiDismissed = { ...existing, [workspaceId]: true };
          changed.push(`connectAiDismissed.${workspaceId}`);
        }
      } else if (workspaceId in existing) {
        patch.connectAiDismissed = Object.fromEntries(Object.entries(existing).filter(([id]) => id !== workspaceId));
        changed.push(`connectAiDismissed.${workspaceId}`);
      }
    }

    // Nothing to write: a repeat of a mark already stored (a double-tap, or two devices marking the
    // same step) leaves the row and its timestamp alone.
    if (changed.length === 0) return { changed };
    if (snapshot.exists) tx.update(ref, patch);
    // a person whose profile row has never been written (a tab that signed in and went straight to a report) gets
    // the same skeleton `user.provision` writes, with their settings on it, rather than a NOT_FOUND for a row they
    // never asked for
    else tx.set(ref, { uid: ctx.actor, email: ctx.email || '', role: 'client', createdAt: now, ...patch });
    return { changed };
  },
  async preview(ctx, input: UserPreferencesInput) {
    const lines: string[] = [];
    if (input.notificationPrefs) lines.push(`${Object.keys(input.notificationPrefs).length} notice setting(s)`);
    if (input.layoutPreferences) lines.push('your screen layout');
    if (input.reportPreferences) lines.push(`the layout of the report kept as “${input.reportPreferences.scopeKey}”`);
    if (input.firstMonthProgress) {
      const done = Object.entries(input.firstMonthProgress.steps).filter(([, v]) => v).map(([k]) => k);
      lines.push(done.length
        ? `first-month progress in this book: mark ${done.join(', ')} complete`
        : `first-month progress in this book: unmark ${Object.keys(input.firstMonthProgress.steps).join(', ')}`);
    }
    if (input.setupEmails) lines.push(input.setupEmails.on ? `setup emails for this book: on, in ${input.setupEmails.language}` : 'setup emails for this book: off');
    if (input.connectAiDismissed) lines.push(input.connectAiDismissed.dismissed ? 'hide the Connect your AI reminder for this book' : 'show the Connect your AI reminder again for this book');
    const snapshot = await ctx.db.collection('users').doc(ctx.actor).get();
    return {
      title: 'Change your own profile settings',
      lines: snapshot.exists ? lines : [...lines, 'Your profile row will be created with them'],
    };
  },
  audit(_input, result) {
    return {
      action: 'USER_PREFERENCES_CHANGED',
      entityType: 'users',
      entityId: 'self',
      description: `Changed their own profile settings (${result.changed.join(', ')})`,
      details: { changed: result.changed },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save the signed-in person’s own notice settings and report layouts on their profile; do not use it to change a workspace setting or someone else’s profile.',
    example: { notificationPrefs: { emailDigest: true, digestHour: 8 } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'Nothing was named, or a notice is not a scalar, a report layout has no scope, or a checklist step is not one of the five first-month steps.', next: 'Send the notices, one report’s scope key and layout, or one of the five steps.' },
      signInRequired,
    ],
    next: [{ command: 'workspace.settings', label: 'Change a setting the whole workspace shares' }],
  },
};
