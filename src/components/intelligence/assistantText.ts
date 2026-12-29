import { assistant } from '../../locales/areas/assistant';
import { useArea } from '../../locales/useArea';
import assistantEnglish from '../../locales/en/assistant.json';
import assistantHebrew from '../../locales/he/assistant.json';
import { registerAreaText } from '../../locales/table';
import { ServerCommandError } from '../../lib/runCommand';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { BASE_LANGUAGE, isRtl } from '../../locales/config';
import { formatDate } from '../../lib/utils';
import { serverAnswer } from '../../locales/serverAnswer';

/**
 * A-286: every string on the assistant screens (the chat panel, the drafts it lists, the drafts review screen,
 * memory settings) in English and Hebrew, chosen by the reader's language (Accessibility & language).
 * Words follow the app's glossary: הספרים for the books, טיוטה for a draft, חשבון ספק for a bill, סביבת עבודה
 * for a workspace, and the plural address the rest of the app uses. The name "Flo" and "AI" are not translated.
 * What the server or the model writes (an answer, a step's preview, a record's name) is shown as written.
 */

export type AssistantString = keyof typeof assistantEnglish;
export type AssistantText = (en: AssistantString, values?: Record<string, string | number>) => string;

/** The text in one language, for code that runs outside a component. */
export const assistantTextIn = (language: UiLanguage): AssistantText =>
  (en, values = {}) => assistant.t(en, values, language);

/** A date in the reader's chosen format; in Hebrew, a format that spells an English month is shown as day/month/year. */
export function assistantDate(iso: string, language: UiLanguage): string {
  const shown = formatDate(iso);
  return isRtl(language) && /[A-Za-z]/.test(shown) ? formatDate(iso, 'DD/MM/YYYY') : shown;
}

/** The text in the reader's language. Loads the assistant column lazily, including Spanish. */
export function useAssistantText(): AssistantText {
  return useArea(assistant);
}

/** The refusals the assistant's server sends, by code; their own wording is English only. */
// The Hebrew column lived inline in this module before the assistant area existed; registering it
// here keeps synchronous `assistantTextIn('he')` callers (errors built outside render) working.
registerAreaText('he', assistant.name, assistantHebrew);

const REFUSALS: Record<string, AssistantString> = {
  TURN_UNCERTAIN: 'The answer could not be confirmed. Start a new turn to get a fresh answer.',
  TURN_IN_PROGRESS: 'This turn is in progress or was interrupted. Start a new turn.',
  TURN_EXPIRED: 'This answer has expired. Start a new turn to get a fresh answer.',
  TURN_MISMATCH: 'This turn ID was already used for a different request or draft.',
  TURN_ID_REQUIRED: 'This draft needs a turn ID. Refresh and try again.',
  TURN_LIMIT: 'This draft has reached its turn limit. Open a new draft.',
  ASSISTANT_BUSY: 'The assistant is busy for this workspace. Try again in a moment.',
  ASSISTANT_MODEL_UNAVAILABLE: 'The assistant model is not configured. Questions the books answer directly still work.',
  ASSISTANT_LIMIT_REACHED: 'This workspace has used its assistant allowance for this month. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.',
  ASSISTANT_FAILED_TODAY: 'The assistant failed too often today in this workspace, so it rests until tomorrow. Nothing was charged for those. Questions the books answer directly (balances, totals, an invoice by number) still work.',
  // Codex on #1163: an expired or closed draft is refused as SANDBOX_NOT_FOUND (src/server/commands/sandboxReview.ts,
  // src/server/routes/sandboxRoutes.ts); there is no separate "expired" code
  SANDBOX_NOT_FOUND: 'This draft is closed or has expired. Open it again from Assistant drafts, or start a new draft.',
  CHAT_NOT_FOUND: 'This chat was deleted. Start a new chat.',
};

/** Refusals whose server wording says nothing the reader can act on: our next step is shown in English too. */
const OWN_WORDS_IN_ENGLISH = new Set(['SANDBOX_NOT_FOUND', 'CHAT_NOT_FOUND']);

/**
 * What to say for a failure: a known refusal in the reader's language; in English, the server's own words
 * (they carry details such as the month); anything else as the error says it, or `fallback`.
 */
export function assistantErrorText(err: unknown, t: AssistantText, language: UiLanguage, fallback: AssistantString): string {
  const body = err instanceof ServerCommandError
    ? err.body as { code?: unknown; scope?: unknown; message?: unknown; error?: unknown } | undefined
    : undefined;
  const code = body?.code;
  if (code === 'TURN_UNCERTAIN') {
    const scope = body?.scope === 'sandbox' || body?.scope === 'live'
      ? body.scope
      : typeof body?.message === 'string' && /drafted changes|review the draft/i.test(body.message)
        ? 'sandbox'
        : undefined;
    if (scope === 'sandbox') {
      const fallbackSandbox = 'The turn may have drafted changes. Review the draft before starting another turn.';
      if (language !== BASE_LANGUAGE) return t(fallbackSandbox);
      return serverAnswer(body?.message) || t(fallbackSandbox);
    }
    if (scope === 'live') {
      const fallbackLive = 'The answer could not be confirmed. Start a new turn to get a fresh answer.';
      if (language !== BASE_LANGUAGE) return t(fallbackLive);
      return serverAnswer(body?.message) || t(fallbackLive);
    }
  }
  const known = typeof code === 'string' ? REFUSALS[code] : undefined;
  if (known && (language !== BASE_LANGUAGE || OWN_WORDS_IN_ENGLISH.has(String(code)))) return t(known);
  if (err instanceof ServerCommandError) {
    return serverAnswer(body?.message) || serverAnswer(body?.error) || err.message || t(fallback);
  }
  // errors raised on this screen already carry translated words
  return err instanceof Error && err.message ? err.message : t(fallback);
}
