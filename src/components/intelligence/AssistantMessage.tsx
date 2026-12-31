import React, { useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BookOpenCheck, Check, Copy, ExternalLink, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import { ASSISTANT_NAME, sourceLabel, type AnswerSource } from '../../config/assistantIdentity';
import type { FloRecordingReport } from '../../lib/floRecording';
import { useArea } from '../../locales/useArea';
import { recordingAloneWords } from '../../locales/areas/recording-alone';
import { useAssistantText, assistantDate, type AssistantString } from './assistantText';
import { answerLinkHash, type AnswerLink } from '../../lib/assistantRecordLinks';
import type { FigureScope } from '../../lib/figureScope';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { figureScopeText } from './figureScopeText';
import { openNewTabsIn, useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { FloFeedbackDialog } from './FloFeedbackDialog';
import type { DailyRoundOffer, DashboardFilterOffer, MemoryOffer } from '../../lib/floTurn';
import type { PageRecipe } from '../../lib/ownPages';
import { FloOwnPageOffer } from '../../areas/reports/ui/FloOwnPageOffer';
import { FloDailyRoundOffer } from '../../areas/assistant/ui/FloDailyRoundOffer';
import { FloDashboardFilterOffer } from '../../areas/dashboard/ui/FloDashboardFilterOffer';

export interface ChatMessage { id: number; role: 'user' | 'assistant'; text: string; source?: AnswerSource; page?: string; pageSub?: string; links?: AnswerLink[]; figures?: FigureScope[]; executionId?: string; recording?: FloRecordingReport; memoryOffer?: MemoryOffer; ownPage?: PageRecipe; dailyRoundOffer?: DailyRoundOffer; dashboardFilter?: DashboardFilterOffer; /** shown only on messages loaded from an old saved chat */ createdAt?: string }

/**
 * A-287: the model's Markdown, rendered safely. Raw HTML in an answer is never rendered (react-markdown drops it
 * without `rehype-raw`), links keep only http and https addresses and open in a new tab, and a table scrolls
 * sideways inside the bubble instead of widening the page (by style: the table is react-markdown's own, not a list
 * drawn here, so the shared-grid rule does not apply).
 */
/** An answer longer than this may not fit the bubble's height; one with a table may be wider than the bubble.
 * Either way its scrolling area can take the keyboard. */
const LONG_ANSWER = 1200;
// The Markdown separator is on a single line. Trim once, then inspect the optional pipe.
const hasTable = (text: string) => text.split(/\r?\n/).some(line => {
  const start = line.trimStart();
  return /^:?-{3,}/.test(start.startsWith('|') ? start.slice(1).trimStart() : start);
});
const answerUrl = (url: string) => /^https?:\/\//i.test(url.trim()) ? url : '';
const answerParts: Components = {
  a: ({ href, children }) => href
    ? <a className="link-affordance" href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
};
export function AnswerMarkdown({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} urlTransform={answerUrl} components={answerParts}>{text}</Markdown>;
}

/** The coloured badge under each answer: green for the books, violet for AI, grey for a shortcut. */
export function AnswerBadge({ source }: { source: AnswerSource }) {
  const t = useAssistantText();
  const label = sourceLabel(source);
  // the English words are the keys of their Hebrew
  const title = t(label.title as AssistantString);
  const detail = t(label.detail as AssistantString);
  const tone = source.kind === 'books'
    ? 'border-[var(--pos)]/30 bg-[var(--pos)]/10 text-[var(--pos)] dark:border-[var(--pos)]/30 dark:text-[var(--pos)]'
    : source.kind === 'ai'
      ? 'border-[var(--brass-line)] bg-[var(--brass-soft)] text-[var(--brass-text)] dark:border-[var(--brass-line)] dark:text-[var(--brass-text)]'
      : 'border-[var(--line)] bg-[var(--elevated)] text-[var(--text)]';
  const Icon = source.kind === 'books' ? BookOpenCheck : source.kind === 'ai' ? Sparkles : ExternalLink;
  return <p className={`mt-3 inline-flex max-w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${tone}`}>
    <Icon aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
    <span><strong>{title}.</strong> {detail}</span>
  </p>;
}

/** One message: the person's on the right, the assistant's on the left with its source badge and a copy button. */
export function AssistantMessage({ message, question, previousMessages, workspaceId }: {
  message: ChatMessage; question?: string; previousMessages?: Array<{ role: 'person' | 'flo'; text: string }>; workspaceId?: string;
}) {
  const uid = useAuthStore(state => state.user?.uid);
  const [copied, setCopied] = useState(false);
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null);
  const t = useAssistantText();
  const language = useUiLanguage();
  const scope = message.figures?.length ? figureScopeText(message.figures, t, language) : null;
  const accountingDetails = message.figures?.length ? {
    books: [...new Set(message.figures.map(figure => figure.books))].join(', '),
    ...(message.figures.some(figure => figure.basis) ? { basis: [...new Set(message.figures.map(figure => figure.basis).filter(Boolean))].join(', ') } : {}),
    ...(message.figures.some(figure => figure.period) ? {
      period: [...new Set(message.figures.filter(figure => figure.period).map(figure => `${figure.period!.startDate ?? '…'}..${figure.period!.endDate ?? '…'}`))].join(', '),
    } : {}),
    ...(message.figures.some(figure => (figure.draftChanges ?? 0) > 0) ? { draftChanges: Math.max(...message.figures.map(figure => figure.draftChanges ?? 0)) } : {}),
    ...(message.figures.some(figure => figure.labelled) ? { labelled: true } : {}),
  } : undefined;
  // C04: this answer's links belong to this chat's books
  const openHere = () => { if (workspaceId) openNewTabsIn(workspaceId); };
  const scrollAnswer = message.text.length > LONG_ANSWER || hasTable(message.text);
  if (message.role === 'user') {
    return <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-ee-sm bg-[var(--brass)] px-4 py-2.5 text-[var(--on-brass)] shadow-sm">
        <p className="sr-only">{t('You:')}</p>
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    </div>;
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(scope ? `${message.text}\n\n${t('Figures:')} ${scope.text}` : message.text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {
      // best-effort: the answer stays on screen to select by hand when the clipboard is unavailable
    }
  };
  return <div className="flex items-start gap-2.5">
    <span aria-hidden="true" className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--brass-soft)] text-sm font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)]">{ASSISTANT_NAME[0]}</span>
    <div className="min-w-0 max-w-[90%] rounded-2xl rounded-es-sm border border-[var(--line)] bg-[var(--surface)] px-4 py-3 shadow-sm">
      <p className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--muted)]">
        <span>{ASSISTANT_NAME}</span>
        {message.createdAt && <time dateTime={message.createdAt} className="font-normal">{assistantDate(message.createdAt, language)}</time>}
      </p>
      <div className="prose prose-sm max-h-[60vh] max-w-none overflow-y-auto break-words text-[var(--text)] [&_table]:my-2 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto" data-testid="answer-body"
        {...(scrollAnswer ? { tabIndex: 0, role: 'region', 'aria-label': t('Answer, scrolls') } : {})}><AnswerMarkdown text={message.text} />
        {message.page && <a className="link-affordance" href={`${window.location.pathname}#${message.page}${message.pageSub ? `/${encodeURIComponent(message.pageSub)}` : ''}`} onClick={openHere} onAuxClick={openHere} target="_blank" rel="noopener noreferrer">{(() => { const [before, after] = t('Open {page} in a new tab').split('{page}'); return <>{before}<bdi>{message.page}</bdi>{after}</>; })()}</a>}
        {message.links?.map(l => <a key={`${l.type}:${l.id}`} href={`${window.location.pathname}${answerLinkHash(l)}`} onClick={openHere} onAuxClick={openHere} target="_blank" rel="noopener noreferrer" className="block">{(() => { const [before, after] = t('Open {record} in a new tab').split('{record}'); return <>{before}<bdi>{l.label}</bdi>{after}</>; })()}</a>)}</div>
      {Boolean(message.recording?.recorded.length) && <FloRecorded recorded={message.recording!.recorded} />}
      {scope && <p data-testid="figure-scope" className={`mt-2 break-words text-xs ${scope.counted === 'draft' ? 'font-semibold text-[var(--text)]' : 'text-[var(--muted)]'}`}>{t('Figures:')} {scope.text}</p>}
      <div className="flex flex-wrap items-end justify-between gap-2">
        {message.source && <AnswerBadge source={message.source} />}
        <div className="flex items-center gap-1">
          {message.executionId && workspaceId && <>
            <button type="button" onClick={() => setFeedback('up')} aria-label={t('Helpful')} title={t('Helpful')} aria-pressed={rating === 'up'}
              className="option-state btn-quiet btn-icon mt-2">
              <ThumbsUp aria-hidden="true" size={16} />
            </button>
            <button type="button" onClick={() => setFeedback('down')} aria-label={t('Not helpful')} title={t('Not helpful')} aria-pressed={rating === 'down'}
              className="option-state btn-quiet btn-icon mt-2">
              <ThumbsDown aria-hidden="true" size={16} />
            </button>
          </>}
          <button type="button" onClick={() => void copy()} aria-label={t('Copy this answer')} title={t('Copy this answer')}
            className="btn-quiet btn-icon mt-2">
            {copied ? <Check aria-hidden="true" size={16} /> : <Copy aria-hidden="true" size={16} />}
            <span className="sr-only" aria-live="polite">{copied ? t('Copied') : ''}</span>
          </button>
        </div>
      </div>
      {message.ownPage && workspaceId && <FloOwnPageOffer recipe={message.ownPage} workspaceId={workspaceId} />}
      {message.dailyRoundOffer && workspaceId && <FloDailyRoundOffer offer={message.dailyRoundOffer} workspaceId={workspaceId} />}
      {message.dashboardFilter && workspaceId && <FloDashboardFilterOffer offer={message.dashboardFilter} workspaceId={workspaceId} uid={uid} />}
      {feedback && message.executionId && workspaceId && <FloFeedbackDialog
        workspaceId={workspaceId} executionId={message.executionId} rating={feedback}
        {...(question ? { question } : {})} {...(previousMessages?.length ? { previousMessages } : {})}
        {...(accountingDetails ? { accountingDetails } : {})} answer={message.text}
        onClose={() => setFeedback(null)} onSubmitted={value => setRating(value)} />}
    </div>
  </div>;
}

/** What the owner's switch let Flo record in this answer, with the way to look at it or undo it. */
function FloRecorded({ recorded }: Pick<FloRecordingReport, 'recorded'>) {
  const t = useArea(recordingAloneWords);
  return <div role="status" className="mt-3 rounded-lg border border-[var(--pos)]/30 p-2 text-sm text-[var(--text)]">
    <p className="font-semibold">{recorded.length === 1 ? t('recorded.one') : t('recorded.many', { count: recorded.length })}</p>
    <ul className="list-disc ps-5">{recorded.map(row => <li key={row.stepId}><bdi>{row.title}</bdi></li>)}</ul>
    <a className="link-affordance inline-flex min-h-11 items-center" href={`${window.location.pathname}#audit`} target="_blank" rel="noopener noreferrer">{t('recorded.see')}</a>
  </div>;
}

const PAGE_EXAMPLES: Array<{ tabs: string[]; examples: AssistantString[] }> = [
  { tabs: ['sales', 'invoices', 'estimates', 'credit-notes', 'crm', 'payments', 'ar-aging'], examples: [
    'Which invoices are overdue?', 'How many invoices are overdue?', 'Who owes me money?', 'What were my sales this month?',
  ] },
  { tabs: ['purchases', 'bills', 'purchase-orders', 'ap-aging'], examples: [
    'Which bills are due this week?', 'Do I have any overdue bills?', 'How much do I owe my suppliers right now?', 'What were my total expenses this month?',
  ] },
  { tabs: ['banking', 'bank', 'cash', 'reconciliation', 'transactions', 'register', 'ledger', 'assets', 'loans', 'petty-cash'], examples: [
    'What is my cash balance?', 'How much is in the bank account today?', 'Who owes me money?', 'Which bills are due this week?',
  ] },
  { tabs: ['reports', 'charts', 'forecaster', 'budgets', 'intelligence'], examples: [
    'What is my profit so far this year?', 'What were my sales this month?', 'How much do customers owe in total?', 'Why is my profit lower than last month?',
  ] },
  { tabs: ['inventory'], examples: [
    'What is my inventory worth?', 'What were my sales this month?', 'Which bills are due this week?', 'Who owes me money?',
  ] },
  { tabs: ['payroll', 'time', 'projects'], examples: [
    'What were my total expenses this month?', 'What were my sales this month?', 'Who owes me money?', 'What should I do today?',
  ] },
  { tabs: ['dashboard', 'overview', 'inbox', 'tasks', 'practice', 'copilot', 'ask'], examples: [
    'What were my sales this month?', 'What were my total expenses this month?', 'What is my cash balance?', 'Who owes me money?',
  ] },
];

/** The empty chat: one calm box, with questions that fit the page the person is on. */
export function AssistantWelcome({ onPick, compact = false }: { onPick: (question: string) => void; compact?: boolean }) {
  const t = useAssistantText();
  const activeTab = useUIStore(s => s.activeTab);
  const activeReportTab = useUIStore(s => s.activeReportTab);
  const activeSettingsTab = useUIStore(s => s.activeSettingsTab);
  const sub = activeTab === 'reports' ? activeReportTab : activeTab === 'settings' ? activeSettingsTab : '';
  const pageExamples = PAGE_EXAMPLES.find(group => group.tabs.includes(activeTab) || group.tabs.includes(sub))?.examples
    ?? ['What should I do today?', 'Who owes me money?', 'What is my cash balance?', 'Why is my profit lower than last month?'] as AssistantString[];
  const examples = [...new Set(pageExamples)].map(example => t(example));
  return <div className={`rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-sm ${compact ? 'p-4' : 'p-5 text-sm'}`}>
    <h2 className={`font-semibold leading-tight text-[var(--text)] ${compact ? 'text-xl sm:text-2xl' : 'text-2xl'}`}>{t('Ask anything about your books')}</h2>
    {!compact && <p className="mt-2 text-[var(--muted)]">{t('Every answer shows where it came from:')} <strong>{t('From your books')}</strong> {t('means calculated exactly with no AI;')} <strong>{t('AI answer')}</strong> {t('means an AI model wrote it, so check important figures.')}</p>}
    <p className={`${compact ? 'mt-3' : 'mt-4'} text-xs font-semibold uppercase tracking-wide text-[var(--muted)]`}>{t('Try asking')}</p>
    <ul className={compact ? 'mt-1.5 grid grid-cols-2 gap-2' : 'mt-2 flex flex-wrap gap-2'}>
      {examples.map(example => <li key={example}><button type="button" onClick={() => onPick(example)}
        className={`btn-tonal min-h-11 rounded-lg text-start text-sm whitespace-normal ${compact ? 'w-full px-3 py-1.5' : 'px-4'}`}>{example}</button></li>)}
    </ul>
  </div>;
}

/** While an answer is coming. */
export function AssistantThinking() {
  const t = useAssistantText();
  return <div role="status" className="flex items-center gap-2.5 text-sm text-[var(--muted)]">
    <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--brass-soft)] text-sm font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)]">{ASSISTANT_NAME[0]}</span>
    <span>{t('Flo is thinking')}<span aria-hidden="true" className="inline-flex w-5 animate-pulse">…</span></span>
  </div>;
}
