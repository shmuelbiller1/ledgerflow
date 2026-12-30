/**
 * SBX-2 Part 2: answer without the model when code can. A question the books can answer exactly goes
 * straight to an existing read tool and is worded from a fixed template that cites its source; the
 * model is called only when the router cannot decide.
 *
 * The router says "not sure" (→ model) far more often than it guesses. A wrong answer from code is
 * worse than a slow answer from the model, so:
 * - anything that asks to change the books, asks why, asks for advice, or is vague goes to the model;
 * - a code route is taken only on an exact pattern, and the tool's own answer must be complete (e.g.
 *   `ask_books` placed every word and returned a figure); otherwise the turn falls back to the model.
 */
import { tidyFigures } from '../../lib/tidyFigures';
import { checkFigures } from '../../lib/figureCheck';
import { currencyDigits, minorToMajor } from '../../lib/currencyMinorUnits';
import { formatMoney } from '../../lib/moneyFormat';
import { figureScopeOf } from '../../lib/figureScope';
import { answerCents } from '../../lib/askBooks';
import { cachedToolCall, mergeModelCostCoverage, runAssistantTurn, turnMetric, type AssistantTurnInput, type AssistantTurnInteraction, type AssistantTurnMetric } from './assistantTurn';
import { BUSY_WAIT_MS, type AiCallTrace } from './aiGateway';
import type { ModelChoice } from './assistantModels';

export type CodeRoute =
  | { tool: 'ask_books'; args: { question: string }; template: 'figure' }
  | { tool: 'ask_books'; args: { question: string }; template: 'balance' }
  | { tool: 'run_report'; args: { report: 'aging'; params: { type: 'ar' | 'ap' } }; template: 'aging' }
  | { tool: 'search_records'; args: { text: string; collections: ReadonlyArray<'invoices' | 'customers' | 'vendors'> }; template: 'records'; asksPaid?: true }
  | { tool: 'list_records'; args: { collection: 'payments'; limit: number; orderBy: { field: 'date'; direction: 'desc' } }; template: 'records' }
  | { tool: 'calculate'; args: { expression: string }; template: 'calculation' };

export type RouteDecision = { path: 'code'; route: CodeRoute } | { path: 'model'; reason: string };

/** Words that mean the person wants something done, judged, explained or advised: always the model. */
const MODEL_ONLY = /\b(create|record|make|add|set ?up|move|write ?off|fix|delete|remove|send|pay|post|change|update|edit|cancel|void|refund|approve|reconcile|draft|should|why|could|would|afford|summari[sz]e|advise|recommend|suggest|check|forecast|predict|plan|hire|compare|best|worse|better|help)\b/i;
const VAGUE = /\b(something|anything|stuff|things?|looks? off|weird|wrong)\b/i;
/**
 * Words that narrow, exclude, split or compare a figure. ask_books matches accounts and a period but
 * does not reject words it does not use, so "sales excluding refunds" would read as plain sales; any
 * of these sends the question to the model.
 */
const QUALIFIER = /\b(exclud\w*|includ\w*|except|without|minus|less|net|profit|gross|only|just|but|not|no|per|each|every|by|average|avg|mean|median|total of|compared?|versus|vs|than|growth|change|increase|decrease|trend|share|ratio|margin|from|to|in|at|between|since|until|before|after|for|of)\b|%|percent/i;

const MAX_ROUTED_LENGTH = 120;
/** The periods ask_books' readPeriod understands; removed before looking for any other time word. */
const READ_PERIOD = new RegExp(String.raw`\b(this|last) (fiscal )?(year|month)\b|\byear to date\b|\bytd\b|\bq[1-4] (19|20)\d{2}\b|\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec) (19|20)\d{2}\b|\b(19|20)\d{2}\b`, 'g');
/** A readable period, with the "in" that often comes before it ("sales in March 2026"). */
const READ_PERIOD_WITH_IN = new RegExp(String.raw`\b(in )?(?:${READ_PERIOD.source})`, 'g');
const UNREAD_PERIOD = /\b(today|yesterday|tomorrow|tonight|now|day|days|daily|week|weeks|weekly|weekend|weekends|fortnight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|on|as of|since|until|till|before|after|eod|eom|end of|month|months|monthly|quarter|quarters|quarterly|q[1-4]|year|years|yearly|annual|next|previous|recent|recently|ago|so far|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/;
/** search_records' default match limit (sandboxTools.ts): a full page may have been cut short */
const SEARCH_RESULT_CAP = 20;
const INVOICE_NO = /\binvoice\s+(?:no\.?\s*|number\s*|#\s*)?([A-Za-z]{1,6}-?\d{1,10})\b/i;
const PURE_ARITHMETIC = /^[\d\s.,+\-*/()]+$/;

export function routeQuestion(raw: string): RouteDecision {
  const question = raw.trim().replace(/\s+/g, ' ');
  if (!question) return { path: 'model', reason: 'empty' };
  if (question.length > MAX_ROUTED_LENGTH) return { path: 'model', reason: 'long' };
  if (MODEL_ONLY.test(question)) return { path: 'model', reason: 'action-or-judgement' };
  if (VAGUE.test(question)) return { path: 'model', reason: 'vague' };
  // two questions in one ("what is X and who owes Y") — not one exact answer
  if ((question.match(/\?/g) ?? []).length > 1 || /\band (who|what|how|which)\b/i.test(question)) return { path: 'model', reason: 'several-questions' };

  const q = question.toLowerCase();

  // arithmetic the person typed out: only digits and operators after "what is"
  const sum = q.replace(/^(what('s| is)|calculate|compute)\s+/, '').replace(/\?$/, '').trim();
  if (sum && PURE_ARITHMETIC.test(sum) && /\d\s*[+\-*/]\s*\d/.test(sum)) {
    return { path: 'code', route: { tool: 'calculate', args: { expression: sum.replace(/,(?=\d{3}\b)/g, '') }, template: 'calculation' } };
  }

  const invoice = INVOICE_NO.exec(question);
  // The invoice template states number, status and due date only: amounts and other fields go to the model.
  if (invoice && /^(show|find|open|is|was|what('s| is)|status of)\b/i.test(q)
    && !/\b(amount|outstanding|owed?|owing|balance|total|left|remaining|paid how much|how much|tax|vat|lines?|items?|who|when was|sent|email)\b/.test(q)) {
    // "is/was invoice X paid?" is a yes/no question: the answer leads with yes or no, not just the status
    // Only the plain form gets a verdict; "partially paid", "not paid", "paid on time", "paid or overdue" go to the model.
    const plainPaid = /^(is|was) (the )?invoice (no\.?\s*|number\s*|#\s*)?[a-z]{1,6}-?\d{1,10} (fully )?paid\??$/.test(q);
    if (!plainPaid && /\bpaid\b/.test(q)) return { path: 'model', reason: 'no-exact-route' };
    const asksPaid = plainPaid ? { asksPaid: true as const } : {};
    return { path: 'code', route: { tool: 'search_records', args: { text: invoice[1].toUpperCase(), collections: ['invoices'] }, template: 'records', ...asksPaid } };
  }

  // the aging report gives totals by how overdue, not names or due dates: only "how much in total" is exact
  if (/^how much do (customers|clients) owe( me| us)?( in total)?\??$/.test(q) || /^how much (am i|are we) owed( in total)?\??$/.test(q)) {
    return { path: 'code', route: { tool: 'run_report', args: { report: 'aging', params: { type: 'ar' } }, template: 'aging' } };
  }
  if (/^how much do (i|we) owe( suppliers| vendors)?( in total)?\??$/.test(q)) {
    return { path: 'code', route: { tool: 'run_report', args: { report: 'aging', params: { type: 'ap' } }, template: 'aging' } };
  }

  const find = /^find (the )?(customer|vendor|supplier) (.{2,60}?)\.?$/i.exec(question);
  if (find) {
    const collection = find[2].toLowerCase() === 'customer' ? 'customers' : 'vendors';
    return { path: 'code', route: { tool: 'search_records', args: { text: find[3], collections: [collection] }, template: 'records' } };
  }

  const payments = /^(list|show) (my )?(last|latest) (\d{1,2}|five|ten) payments\.?$/.exec(q);
  if (payments) {
    const words: Record<string, number> = { five: 5, ten: 10 };
    const limit = Math.min(20, words[payments[4]] ?? Number(payments[4]));
    return { path: 'code', route: { tool: 'list_records', args: { collection: 'payments', limit, orderBy: { field: 'date', direction: 'desc' } }, template: 'records' } };
  }

  // the Hebrew example question on the empty chat ("what is my cash balance?") is answered as its English original:
  // ask_books reads English account words, and the example must not need the model (Codex on #1143)
  if (/^מה יתרת המזומנים( שלי| שלנו)?(?: \?|\?)?$/.test(question)) {
    return { path: 'code', route: { tool: 'ask_books', args: { question: 'What is my cash balance?' }, template: 'balance' } };
  }
  // a balance ("what is my cash balance", "how much is in the bank"): the accounts come from ask_books,
  // the figure from the explain report with no start date, so opening balances and earlier years count
  if (/^(what('s| is)|how much)\b/.test(q) && /\b(balance|in the bank)\b/.test(q) && /\b(cash|bank)\b/.test(q)
      && !QUALIFIER.test(q.replace(/\btoday\b|\bnow\b|\bat the moment\b|\bin the bank( account)?\b/g, ''))
      // today/now or a period ask_books reads (the balance at its end); any other date goes to the model
      && !UNREAD_PERIOD.test(q.replace(/\btoday\b|\bnow\b|\bat the moment\b/g, ' ').replace(READ_PERIOD, ' '))
      && !/\d/.test(q.replace(READ_PERIOD, ' '))) {
    return { path: 'code', route: { tool: 'ask_books', args: { question }, template: 'balance' } };
  }
  // a figure from accounts and a period ("what were my sales this month"): only the periods ask_books
  // reads (readPeriod in askBooks.ts). Any other time word ("today", "this quarter", "last week", "March"
  // without a year) would silently become this year to date, so the model answers those.
  // ask_books reads it with plain matching and refuses what it cannot place, so its answer decides.
  if (/^(what('s| is| was| were| did)|how much)\b/.test(q) && /\b(sales|revenue|income|spen[dt]|expenses?|costs?)\b/.test(q)
      && !/\b(balance|cash|bank)\b/.test(q)
      && !UNREAD_PERIOD.test(q.replace(READ_PERIOD, ' '))
      // a leftover day or ISO/slash date would be read as the whole month or year
      && !/\d/.test(q.replace(READ_PERIOD, ' '))
      && !QUALIFIER.test(q.replace(READ_PERIOD_WITH_IN, ' ').replace(/\bin the bank( account)?\b/g, ' '))) {
    return { path: 'code', route: { tool: 'ask_books', args: { question }, template: 'figure' } };
  }

  return { path: 'model', reason: 'no-exact-route' };
}

/**
 * Formats an amount given in the currency's minor units (yen has none, KWD has three). Without a
 * workspace currency the digits are unknown, so the answer is not stated.
 */
function money(minor: number, currency: string | null): string | null {
  if (!currency) return null;
  let digits: number;
  try { digits = currencyDigits(currency); } catch { return null; }
  const value = minorToMajor(minor, currency).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value} ${currency}`;
}

/** One record in words, with the fields a lookup asks about; null when a payment's amount cannot be stated. */
function describeRecord(x: Record<string, unknown>, collection: string, currency?: string | null): string | null {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);
  if (collection === 'invoices') {
    // F-12: a written-off invoice says so, on its date, and never plain "paid"
    const writtenOff = str(x.status)?.toLowerCase() === 'written_off' || Number(x.writtenOffCents) > 0;
    const status = writtenOff ? 'written off' : str(x.status);
    const parts = [status && `status ${status}`, writtenOff && str(x.writtenOffAt) && `written off ${str(x.writtenOffAt)}`, str(x.dueDate) && `due ${str(x.dueDate)}`].filter(Boolean);
    return `Invoice ${str(x.number) ?? str(x.invoiceNumber) ?? str(x.id) ?? '?'}${parts.length ? ` (${parts.join(', ')})` : ''}`;
  }
  if (collection === 'payments') {
    // the same formatter the payment screens use for amountCents
    const cur = str(x.currency) ?? currency ?? undefined;
    if (typeof x.amountCents !== 'number' || !cur) return null;
    return [str(x.date), formatMoney(x.amountCents, cur), str(x.reference)].filter(Boolean).join(' ');
  }
  return str(x.name) ?? str(x.number) ?? str(x.id) ?? '?';
}

/**
 * Words the tool's answer from a fixed template, or returns null when the answer is not complete
 * enough to state — the caller then asks the model instead. Nothing here calculates money: figures
 * come straight from the tool.
 */
export function wordCodeAnswer(route: CodeRoute, result: unknown, currency: string | null): string | null {
  const answer = wordSavedAnswer(route, result, currency);
  // C04: in a draft the figure also counts changes nobody has accepted: never call that "posted entries"
  return answer && figureScopeOf(result)?.books === 'with-draft' ? answer.replace(/Source: ([a-zA-Z, ]+?)( \(explain this number\))?\.$/, 'Source: $1 and your draft$2.') : answer;
}

/** "What is my cash balance today / right now?": a balance is already the one of today, so these words change nothing. */
const NOW_WORDS = new Set(['today', 'now', 'right', 'current', 'currently', 'moment']);

function wordSavedAnswer(route: CodeRoute, result: unknown, currency: string | null): string | null {
  if (!result || typeof result !== 'object' || 'error' in (result as object)) return null;
  const r = result as Record<string, unknown>;
  switch (route.template) {
    case 'figure': {
      const answer = r.answer as { answerCents?: number } | null | undefined;
      const reading = r.reading as { problem?: string | null; unread?: string[]; understood?: { accounts?: string[]; period?: string; label?: string | null } } | undefined;
      // a word the reader did not use may change the figure (HARD-1): the model answers
      if (!answer || typeof answer.answerCents !== 'number' || reading?.problem || reading?.unread?.length) return null;
      const amount = money(answer.answerCents, currency);
      if (!amount) return null;
      const accounts = reading?.understood?.accounts?.join(', ') || 'the matching accounts';
      const period = reading?.understood?.period || 'the period asked';
      // RCC-1: the scope is said with the figure — which labels, and that it is the period's activity
      const label = reading?.understood?.label ? `, only where ${reading.understood.label}` : '';
      return `${amount} — ${accounts}${label}, ${period} (activity in the period). Source: posted entries (explain this number).`;
    }
    case 'balance': {
      // the result here is the explain report's (no start date), with the reading attached by answerTurn
      const reading = r.reading as { problem?: string | null; unread?: string[]; sense?: 'spent' | 'earned' | 'net'; understood?: { accounts?: string[]; label?: string | null }; filter?: { endDate?: string; label?: unknown; labels?: string } | null } | undefined;
      if (typeof r.totalCents !== 'number' || !reading || reading.problem || reading.unread?.some(w => !NOW_WORDS.has(w))) return null;
      const labelled = Boolean(reading.filter?.labels || reading.filter?.label);
      // RCC-1: the explanation says what kind of balance it is; a labelled one must say it leaves the opening balances out
      const completeness = r.completeness as string | undefined;
      if (labelled && completeness !== 'labelled-balance') return null;
      if (!labelled && completeness !== undefined && completeness !== 'balance') return null;
      const amount = money(answerCents(r.totalCents, reading.sense ?? 'net'), currency);
      if (!amount) return null;
      const accounts = reading.understood?.accounts?.join(', ') || 'the matching accounts';
      // name the day the balance is at: "last year" means the end of last year, not today
      const asOf = reading.filter?.endDate;
      if (labelled) {
        return `${amount} — ${accounts}, only where ${reading.understood?.label || 'the labels asked'}, ${asOf ? `at ${asOf}` : 'to date'}: the labelled entries since the beginning only. Opening balances typed on the accounts carry no label, so they are not included — this is not the accounts' complete balance. Source: posted entries (explain this number).`;
      }
      return `${amount} — ${accounts}, balance ${asOf ? `at ${asOf}` : 'to date'} including opening balances. Source: posted entries (explain this number).`;
    }
    case 'aging': {
      // the aging route returns minor units per bucket and a total (reportRoutes.ts /aging)
      const buckets = ['current', '1-30', '31-60', '61-90', '90+'] as const;
      if (typeof r.total !== 'number' || buckets.some(b => typeof r[b] !== 'number')) return null;
      const total = money(r.total, currency);
      if (!total) return null;
      const parts = buckets.map(b => `${b === 'current' ? 'not yet due' : `${b} days overdue`} ${money(r[b] as number, currency)}`);
      const who = route.args.params.type === 'ar' ? 'Customers owe you' : 'You owe suppliers';
      return `${who} ${total} (${parts.join('; ')}). Source: aging report.`;
    }
    case 'records': {
      // list_records returns `records`; search_records returns `matches[].record` (sandboxTools.ts).
      // search_records matches substrings inside text fields and reads a capped number of records,
      // so its result is never stated as exact: an invoice must match its number exactly, and an
      // empty or full (possibly truncated) search goes to the model.
      let records = Array.isArray(r.records) ? r.records as Array<Record<string, unknown>>
        : Array.isArray(r.matches) ? (r.matches as Array<{ record?: Record<string, unknown> }>).map(m => m.record ?? {}) : undefined;
      if (!records) return null;
      if (route.tool === 'search_records') {
        if (records.length >= SEARCH_RESULT_CAP) return null;
        if (route.args.collections.length === 1 && route.args.collections[0] === 'invoices') {
          records = records.filter(x => String(x.number ?? x.invoiceNumber ?? '').toUpperCase() === route.args.text);
        }
        if (!records.length) return null;
        if (route.asksPaid) {
          // one exact invoice with a known status, or the model answers
          const status = records.length === 1 && typeof records[0].status === 'string' ? records[0].status.trim().toLowerCase() : '';
          if (!status) return null;
          // a bad-debt write-off also sets status 'paid' (badDebtService.writeOffInvoice): say nothing, the model explains it
          if (Number(records[0].writtenOffCents) > 0 || status === 'written_off') return null;
          const verdict = status === 'paid' ? 'Yes' : status === 'void' ? 'No — it was voided' : 'No';
          return `${verdict}. ${describeRecord(records[0], 'invoices')}. Source: invoices records.`;
        }
        return records.slice(0, 10).map(x => describeRecord(x, route.args.collections[0])).join('; ') + `. Source: ${route.args.collections.join(', ')} records.`;
      }
      if (!records.length) return 'No payments recorded yet. Source: payments records.';
      const lines = records.map(x => describeRecord(x, 'payments', currency));
      if (lines.some(l => l === null)) return null;
      return `Last ${records.length} payments: ${lines.join('; ')}. Source: payments records.`;
    }
    case 'calculation': {
      // calculate returns { expression, cents, amount } (exact decimal arithmetic, sandboxTools.ts); in books with a
      // third digit { expression, amount } alone
      if (typeof r.cents !== 'number') {
        const digits = currency ? currencyDigits(currency) : 2;
        if (typeof r.amount !== 'number' || digits <= 2) return null;
        return `${route.args.expression} = ${r.amount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}. Source: calculate.`;
      }
      const sign = r.cents < 0 ? '-' : '';
      const abs = Math.abs(r.cents);
      return `${route.args.expression} = ${sign}${Math.trunc(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}. Source: calculate.`;
    }
  }
}

/** SBX-2 Part 6: which model answers a turn the router sent to the model, and the strong model to retry on. */
export interface ModelRule { choose: (routerReason: string) => ModelChoice; strong: string }

/**
 * A model turn as the person sees it: float noise rounded out of its amounts (tidyFigures), and its
 * amounts checked against the tool results (figureCheck). Without a rule, `input.model` answers.
 */
async function modelTurn(input: AssistantTurnInput & { currency?: string | null }, routerReason: string, rule?: ModelRule, fallbackReasons: readonly string[] = []): Promise<{ answer: string; metric: AssistantTurnMetric; traces: AiCallTrace[]; interaction: AssistantTurnInteraction }> {
  const turn = await modelTurnRaw(input, routerReason, rule);
  const answer = tidyFigures(turn.answer, input.currency);
  if (!turn.metric.ok) return { answer, metric: { ...turn.metric, ...(fallbackReasons.length ? { fallbackCount: fallbackReasons.length, fallbackReasons: [...fallbackReasons] } : {}) }, traces: turn.traces, interaction: turn.interaction };
  const check = checkFigures(answer, turn.toolResults, input.question, input.currency);
  const metric = { ...turn.metric, figuresChecked: check.checked, figuresUntraced: check.untraced.length,
    ...(fallbackReasons.length ? { fallbackCount: fallbackReasons.length, fallbackReasons: [...fallbackReasons] } : {}) };
  // Still unexplained after the strong model had its turn (or with no strong model to ask): the answer is
  // shown, with the amounts the books did not give named, so nobody acts on a figure nothing backs.
  return { answer: check.untraced.length ? `${answer}\n\n${untracedNote(check.untraced)}` : answer, metric, traces: turn.traces, interaction: turn.interaction };
}

const untracedNote = (amounts: string[]) =>
  `Please check: I could not match ${amounts.slice(0, 3).join(', ')}${amounts.length > 3 ? ' and others' : ''} to a figure in your books.`;

type RawTurn = { answer: string; metric: AssistantTurnMetric; toolResults: unknown[]; traces: AiCallTrace[]; interaction: AssistantTurnInteraction };

/** Combine two passes' content-free interaction facts (retry, fallback) for the quality record. */
export function mergeInteractions(a: AssistantTurnInteraction, b: AssistantTurnInteraction): AssistantTurnInteraction {
  return {
    toolStats: [...a.toolStats, ...b.toolStats],
    repeatedCalls: a.repeatedCalls + b.repeatedCalls,
    emptyToolResults: a.emptyToolResults + b.emptyToolResults,
    calculationFailed: a.calculationFailed || b.calculationFailed,
    calculationInvalidInput: a.calculationInvalidInput || b.calculationInvalidInput,
    findCommandEmpty: a.findCommandEmpty || b.findCommandEmpty,
    modelError: a.modelError || b.modelError,
    stepLimitReached: a.stepLimitReached || b.stepLimitReached,
  };
}

const emptyInteraction = (): AssistantTurnInteraction => ({
  toolStats: [], repeatedCalls: 0, emptyToolResults: 0, calculationFailed: false, calculationInvalidInput: false,
  findCommandEmpty: false, modelError: false, stepLimitReached: false,
});

/**
 * The model loop with the written model rule. The chosen model answers; the strong model answers again
 * (reason `simple-model-failed`) when the simple model failed, or (reason `figure-check-failed`) when its
 * answer states an amount no tool result explains (figureCheck). Both calls count in the metric. No retry
 * once the simple model has drafted a step (it would draft it twice), nor when the provider was too busy: the strong
 * model is at the same provider. Both share one budget of waiting time.
 */
async function modelTurnRaw(turnInput: AssistantTurnInput & { currency?: string | null }, routerReason: string, rule?: ModelRule): Promise<RawTurn> {
  if (!rule) return runAssistantTurn(turnInput);
  const input = { ...turnInput, busyRetry: { waitBudget: { leftMs: BUSY_WAIT_MS }, ...turnInput.busyRetry } };
  const choice = rule.choose(routerReason);
  const first = await runAssistantTurn({ ...input, model: choice.model });
  // A step the simple model already drafted stays drafted; a fresh retry would not know of it and could
  // draft the same invoice again, so after any propose_ call the turn is returned as it is.
  const drafted = first.metric.toolsCalled.some(name => name.startsWith('propose_'));
  const untraced = first.metric.ok && checkFigures(tidyFigures(first.answer, input.currency), first.toolResults, input.question, input.currency).untraced.length > 0;
  if ((first.metric.ok && !untraced) || choice.tier === 'strong' || drafted || first.busy) return { ...first, metric: { ...first.metric, modelTier: choice.tier, modelReason: choice.reason } };
  const retry = await runAssistantTurn({ ...input, model: rule.strong, stepsWithinMs: Math.max(5_000, 35_000 - first.metric.totalMs), retryReasons: [untraced ? 'figure-check-failed' : 'simple-model-failed'] });
  const a = first.metric;
  const b = retry.metric;
  // the strong model failed outright: the simple model's answer, with its warning, beats no answer, unless
  // the failed retry already drafted a step, so the person must be told to check before asking again
  const retryDrafted = b.toolsCalled.some(name => name.startsWith('propose_'));
  const keepFirst = !b.ok && a.ok && !retryDrafted;
  const chosen = keepFirst ? first : retry;
  return { answer: chosen.answer, toolResults: chosen.toolResults, traces: [...first.traces, ...retry.traces],
    interaction: mergeInteractions(first.interaction, retry.interaction),
    metric: { ...(keepFirst ? a : b), ok: keepFirst || b.ok, modelTier: keepFirst ? choice.tier : 'strong',
    modelReason: untraced ? 'figure-check-failed' : 'simple-model-failed',
    modelCalls: a.modelCalls + b.modelCalls, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens, toolsCalled: [...a.toolsCalled, ...b.toolsCalled],
    ...((a.unreportedTokenCalls || b.unreportedTokenCalls) ? { unreportedTokenCalls: (a.unreportedTokenCalls ?? 0) + (b.unreportedTokenCalls ?? 0) } : {}),
    toolCacheHits: a.toolCacheHits + b.toolCacheHits, answerMs: a.totalMs + b.answerMs, totalMs: a.totalMs + b.totalMs,
    costCents: a.costCents === null || b.costCents === null ? null : a.costCents + b.costCents,
    billableCostCents: a.billableCostCents! + b.billableCostCents!,
    // a failed part charges nothing, so only a part that answered must know its cost
    billableComplete: [a, b].every(m => !m.ok || m.costCents !== null || m.billableComplete === true),
    ...((a.costCents === null || b.costCents === null) ? { knownCostCents: (a.ok ? (a.costCents ?? a.knownCostCents ?? 0) : 0) + (b.ok ? (b.costCents ?? b.knownCostCents ?? 0) : 0) } : {}),
    ...((a.providerCostByModel || b.providerCostByModel) ? { providerCostByModel: mergeModelCostCoverage([...(a.providerCostByModel ?? []), ...(b.providerCostByModel ?? [])]) } : {}),
    ...((a.providerCostCalls || b.providerCostCalls) ? { providerCostCents: (a.providerCostCents ?? 0) + (b.providerCostCents ?? 0), providerCostCalls: (a.providerCostCalls ?? 0) + (b.providerCostCalls ?? 0) } : {}) } };
}

/**
 * One assistant turn with the router in front: an exact question is answered by its read tool and a
 * fixed template (path `code`, no model call; path `cache` when every tool result came from the read
 * cache); otherwise — or when the tool's answer is not complete enough to state — the model loop
 * answers (path `model`), on the model the rule chooses.
 */
export async function answerTurn(input: AssistantTurnInput & { currency: string | null; modelRule?: ModelRule }): Promise<{ answer: string; metric: AssistantTurnMetric; traces: AiCallTrace[]; interaction: AssistantTurnInteraction }> {
  const now = input.now ?? (() => performance.now());
  const started = now();
  const decision = routeQuestion(input.question);
  if (decision.path === 'code') {
    let result: unknown;
    const toolsUsed: string[] = [decision.route.tool];
    let hits = 0;
    const call = async (name: string, args: Record<string, unknown>) => {
      const { value, hit } = await cachedToolCall(input, name, args);
      if (hit) hits++;
      return value;
    };
    try {
      result = await call(decision.route.tool, decision.route.args as unknown as Record<string, unknown>);
      if (decision.route.template === 'balance') {
        const reading = (result as { reading?: { filter?: { accountIds?: string[]; endDate?: string; label?: { dimensionId: string; value: string }; labels?: string } | null; problem?: string | null } })?.reading;
        const filter = reading?.filter;
        // RCC-1: a labelled balance is answered too, with the same labels, and worded as labelled entries only
        // (the explanation says `labelled-balance`: the accounts' own opening balances carry no label)
        if (!filter?.accountIds?.length || reading?.problem) result = undefined;
        else {
          toolsUsed.push('explain_number');
          const explained = await call('explain_number', { accountIds: filter.accountIds, ...(filter.endDate ? { endDate: filter.endDate } : {}), ...(filter.labels ? { labels: filter.labels } : filter.label ? { labelDimension: filter.label.dimensionId, labelValue: filter.label.value } : {}) });
          result = explained && typeof explained === 'object' ? { ...(explained as object), reading } : undefined;
        }
      }
    } catch { result = undefined; }
    const answer = wordCodeAnswer(decision.route, result, input.currency);
    if (answer) {
      const ended = now();
      return { answer, traces: [], interaction: emptyInteraction(), metric: turnMetric({ path: hits === toolsUsed.length ? 'cache' : 'code', traces: [], toolsOffered: 0, toolsCalled: toolsUsed,
        toolCacheHits: hits, answerMs: ended - started, totalMs: ended - started, ok: true }) };
    }
    // fell back: the person also waited for the code tool, so its time and name count in this turn
    const spent = now() - started;
    // No synthesized rule when the caller gave none: a made-up rule would let the model turn retry the
    // same model a second time, doubling the cost of a fallback the caller wanted to keep single-pass.
    const fallback = await modelTurn(input, 'code-answer-incomplete', input.modelRule, ['code-answer-incomplete']);
    return { answer: fallback.answer, traces: fallback.traces, interaction: fallback.interaction, metric: { ...fallback.metric,
      toolsCalled: [...toolsUsed, ...fallback.metric.toolsCalled], toolCacheHits: fallback.metric.toolCacheHits + hits,
      fallbackReasons: ['code-answer-incomplete'], fallbackCount: 1,
      answerMs: Math.round(fallback.metric.answerMs + spent), totalMs: Math.round(fallback.metric.totalMs + spent) } };
  }
  return modelTurn(input, decision.reason, input.modelRule);
}
