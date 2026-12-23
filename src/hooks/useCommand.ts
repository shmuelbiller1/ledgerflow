/**
 * Prompt 2, part 3 — **one way to act**: `runCommand` made the request; this is the half a screen uses.
 *
 * A screen names a command from the generated manifest (`src/lib/commands.generated.ts`), says where
 * the record lives, and gets back a run function plus what just happened: whether it is still saving,
 * the plain sentence to show if it was refused, and the next step the command itself offers.
 *
 * What it does *not* do: it does not compute money, decide a posting, or invent a next step. The
 * refusal text and its `next` sentence come from the manifest the server generated, so a screen can
 * never disagree with the server about why something was refused.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../lib/i18n/uiLanguageNow';
import { COMMAND_MANIFEST, type RegisteredCommandName } from '../lib/commands.generated';
import { runCommand, commandErrorMessage, ServerCommandError } from '../lib/runCommand';
import { useAuthStore } from '../stores/useAuthStore';
import { useCurrentRole } from './useCurrentRole';
import { roleMayRun } from '../lib/paletteRoleFilter';
import { actionsWords } from '../locales/areas/actions';

/** The manifest entry for one command, narrowed so a mistyped name is a compile error. */
export type CommandEntry = (typeof COMMAND_MANIFEST)[number];

/** A step the command itself offers after it succeeds. */
export interface OfferedStep {
  /** a registered command name, so the caller can run it with `useCommand` */
  command: string;
  /** already a person's words, e.g. "Record a payment" */
  label: string;
}

export interface CommandRefusal {
  /** The server's code (INVALID_INPUT, CONFLICT, …), when it gave one. */
  code?: string;
  /** What to show the person: the command's own refusal sentence, or the server's words. */
  message: string;
  /** The next step the command offers for this refusal — the thing a dead end never tells you. */
  next?: string;
}

export interface UseCommandResult<T> {
  run: (input: Record<string, unknown>) => Promise<T | null>;
  /** True while the command is in flight; a second press does nothing. */
  saving: boolean;
  /** The last refusal, in the words the command itself offers. */
  refusal: CommandRefusal | null;
  /** The last success's answer, for a screen that wants to redraw from it. */
  result: T | null;
  reset: () => void;
  /** What this command usually leads to, as commands the caller can look up and run. */
  next: OfferedStep[];
}

/** Find the manifest entry, so `runPath` is never typed by hand and a bad name fails loudly. */
function entryFor(name: RegisteredCommandName | string): CommandEntry {
  const found = COMMAND_MANIFEST.find(command => command.name === name);
  if (!found) throw new Error(actionsWords.t('useCommand.notRegisteredCommand', { name }));
  return found as CommandEntry;
}

/**
 * The manifest's own sentence for a refusal code: "what it means, and what to do next". A screen that
 * shows only "That did not work" leaves the person stuck; this is where the alternative comes from.
 */
function refusalSentence(entry: CommandEntry, code: string | undefined): string | undefined {
  if (!code) return undefined;
  // the manifest carries them under `description.refusals`, the same list the server serves
  const refusals = (entry.description as { refusals?: ReadonlyArray<{ code?: string; when?: string; next?: string }> }).refusals;
  if (!Array.isArray(refusals)) return undefined;
  return refusals.find(refusal => refusal?.code === code)?.next;
}

/**
 * What a command usually leads to, as commands — without running it.
 *
 * A record page knows which document it is showing but not what a person does next with one; the manifest
 * does, and names the steps as commands so each one can be looked up and role-checked. Reading them here
 * rather than writing the labels into the page is what keeps an offered step from drifting away from the
 * command that actually exists (`src/tests/record-next-step.test.ts` holds every one of them to the list).
 */
export function offeredSteps(name: RegisteredCommandName | string): OfferedStep[] {
  const entry = entryFor(name);
  const next = (entry.description as { next?: ReadonlyArray<{ command?: string; label?: string }> }).next;
  if (!Array.isArray(next)) return [];
  return next.flatMap(step => (typeof step?.command === 'string' && typeof step?.label === 'string'
    ? [{ command: step.command, label: step.label }]
    : []));
}

export function useCommand<T = Record<string, unknown>>(
  name: RegisteredCommandName | string,
  options?: { timeoutMs?: number },
): UseCommandResult<T> {
  const entry = useMemo(() => entryFor(name), [name]);
  const timeoutMs = options?.timeoutMs;
  // The route needs the workspace in the envelope (or embedded in the input, or on a developer key).
  // A screen should never have to think about that, so the hook sends the one the session is in; an
  // input that carries its own workspaceId wins, because some commands act on a named workspace.
  const sessionWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const role = useCurrentRole();
  const [saving, setSaving] = useState(false);
  // A ref, not the state value: two presses in the same tick both read `saving === false` from the
  // closure and both send. The ref is set before the first await, so the second press sees it.
  const inFlight = useRef(false);
  // #1316 H3: the key of a press whose answer never came back (a timeout, a dropped connection). The server may still
  // have committed it, so pressing again with the same input re-sends the same key and the server replays the stored
  // answer instead of running the command a second time. Any other input is a new intent with a new key.
  const unanswered = useRef<{ request: string; key: string } | null>(null);
  const [refusal, setRefusal] = useState<CommandRefusal | null>(null);
  const [result, setResult] = useState<T | null>(null);

  const reset = useCallback(() => { setRefusal(null); setResult(null); }, []);

  const run = useCallback(async (input: Record<string, unknown>): Promise<T | null> => {
    // One press at a time: a double click on "Save & Close" must not send the command twice, and the
    // server's idempotency key would only protect the retry, not the second intent.
    if (inFlight.current) return null;
    // The server would refuse this, but only after the person filled in a form. Saying so first is the
    // whole point of the manifest carrying roles: the answer is known before the request is made.
    if (!roleMayRun(entry.roles, role)) {
      setRefusal({
        code: 'ROLE_REQUIRED',
        message: actionsWords.t('useCommand.yourRoleCannotDoAsk'),
        next: actionsWords.t('useCommand.askWorkspaceOwnerGrantAppropriate'),
      });
      return null;
    }
    inFlight.current = true;
    setSaving(true);
    setRefusal(null);
    let request = '';
    let key = '';
    try {
      const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId
        ? input.workspaceId
        : sessionWorkspaceId || undefined;
      // PREV-1: one idempotency key per press, as `commandTransport` sends for the same route, so a request
      // re-sent on the way (a proxy, a reconnect) is recorded once; the next press is a new intent and a new key —
      // except the retry of a press that got no answer (H3 above).
      const body = workspaceId ? { workspaceId, input } : { input };
      request = JSON.stringify([entry.runPath, body]);
      key = unanswered.current?.request === request ? unanswered.current.key : crypto.randomUUID().replaceAll('-', '');
      unanswered.current = null;
      const answer = await runCommand<T>({
        path: entry.runPath,
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body,
        timeoutMs,
      });
      setResult(answer);
      return answer;
    } catch (error) {
      const served = error instanceof ServerCommandError;
      // no answer, or a 2xx whose answer could not be read: the command may have run (a 2xx: it did), so keep the key.
      // Any 2xx counts, not only `accepted`: the transport marks a body that stopped mid-read (`res.text()` rejected)
      // as not accepted, though the server had already answered 2xx (#1328 review).
      const timedOut = served && (error.body as { code?: string } | undefined)?.code === 'REQUEST_TIMEOUT';
      const answered2xx = served && (error.accepted || (error.status >= 200 && error.status < 300));
      if ((!served || timedOut || answered2xx) && request && key) unanswered.current = { request, key };
      // A failure that never reached the route is not the command refusing: the browser's own
      // "Failed to fetch" tells a person nothing about what to do, so it gets its own sentence.
      if (!served) {
        setRefusal({
          message: actionsWords.t('useCommand.appCouldNotReachServer'),
          next: actionsWords.t('useCommand.tryAgainOnceYouBack'),
        });
        return null;
      }
      const code = typeof (error.body as { code?: string } | undefined)?.code === 'string'
        ? (error.body as { code: string }).code
        : undefined;
      const lang = uiLanguageNow();
      setRefusal({
        code,
        message: commandErrorMessage(error, lang),
        // the command's own offered next step for this refusal code, or the retry guidance on a timeout
        next: refusalSentence(entry, code)
          ?? (code === 'REQUEST_TIMEOUT'
            ? (lang === 'he'
              ? 'בדקו את החיבור ונסו שוב: לחיצה חוזרת עם אותם פרטים לא תשמור פעמיים. אם שיניתם משהו, רעננו קודם ובדקו אם זה נשמר.'
              : 'Check your connection and try again: pressing again with the same details will not save it twice. If you change anything, reload first and check whether it was saved.')
            : undefined),
      });
      return null;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [entry, role, sessionWorkspaceId, timeoutMs]);

  // What this command usually leads to, as command names the caller can look up and run. Empty when
  // the command declares none — offering a step nobody declared would be inventing a workflow.
  const next: OfferedStep[] = useMemo(
    () => (((entry.description as { next?: Array<{ command: string; label: string }> }).next) || [])
      .map(step => ({ command: step.command, label: step.label })),
    [entry],
  );

  return { run, saving, refusal, result, reset, next };
}
