import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { runCommand } from '../../lib/runCommand';
import { runNamedCommand } from '../../lib/commandByName';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { formatCurrency } from '../../lib/moneyFormat';
import { ruleFromDecision } from '../../lib/ruleFromDecision';
import { PARTNER_ANSWERS_PER_CALL, type WaitingQuestions } from '../../lib/agentPartnerContract';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { assistantDate, assistantErrorText, useAssistantText } from '../intelligence/assistantText';

type Question = WaitingQuestions['questions'][number];
/** `pick`: which offered answer, or 'skip'. A typed reply can stand on its own or beside an account. */
interface Reply { pick?: number | 'skip'; text?: string; accountId?: string; rule?: boolean }
interface Account { id: string; name?: string; code?: string; isArchived?: boolean }

const accountOf = (question: Question, reply: Reply) => (typeof reply.pick === 'number' ? question.choices?.[reply.pick]?.accountId : undefined) ?? reply.accountId;

/** What is sent for one question, or null while the person has not said anything about it. */
function answerOf(question: Question, reply: Reply, nameOf: (id: string) => string) {
  if (reply.pick === 'skip') return { skip: true as const };
  const accountId = accountOf(question, reply);
  const said = [typeof reply.pick === 'number' ? question.choices?.[reply.pick]?.label : undefined, reply.text?.trim()].filter(Boolean).join('. ');
  const answer = said || (accountId ? nameOf(accountId) : '');
  return answer ? { answer: answer.slice(0, 500), ...(accountId ? { accountId } : {}) } : null;
}

/**
 * #1470 E17 (docs/PLAN.md §22): what connected apps could not find out, on one page and answered with one press. Nothing is
 * shown when nobody asks anything. An answer about a bank line can become a rule, which is the person's own command.
 */
export function AgentQuestions({ workspaceId, alone = false }: { workspaceId: string; /** the page is only this, so it also says when nothing waits */ alone?: boolean }) {
  const t = useAssistantText();
  const language = useUiLanguage();
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const accounts = useLedgerStore(s => s.accounts) as Account[];
  const [apps, setApps] = useState<WaitingQuestions[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/agent-questions`;
  const shown = useMemo(() => accounts.filter(account => !account.isArchived), [accounts]);
  const nameOf = (id: string) => accounts.find(account => account.id === id)?.name ?? id;

  const [asked, setAsked] = useState(0);
  const load = () => setAsked(n => n + 1);
  useEffect(() => {
    if (!canWrite) return;
    let on = true;
    runCommand<{ apps?: WaitingQuestions[] }>({ path })
      .then(body => { if (on) { setApps(body.apps ?? []); setFailed(false); } })
      .catch(() => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [path, asked, canWrite]);

  const all = (apps ?? []).flatMap(app => app.questions.map(question => ({ app, question, reply: replies[question.id] ?? {} })));
  const ready = all.flatMap(row => { const answer = answerOf(row.question, row.reply, nameOf); return answer ? [{ ...row, answer }] : []; });
  const change = (id: string, next: Reply) => setReplies(now => ({ ...now, [id]: { ...now[id], ...next } }));
  const ruleFor = (question: Question, reply: Reply) => {
    const accountId = accountOf(question, reply);
    return question.line && accountId && reply.pick !== 'skip'
      ? ruleFromDecision({ payee: question.line.payee, description: question.line.description, accountId, accountName: nameOf(accountId) }) : null;
  };

  const said = (error: unknown) => assistantErrorText(error, t, language, 'The answers were not sent. Try again.');
  const send = async () => {
    setBusy(true);
    try {
      for (let from = 0; from < ready.length; from += PARTNER_ANSWERS_PER_CALL) {
        const part = ready.slice(from, from + PARTNER_ANSWERS_PER_CALL);
        const { saved } = await runCommand<{ saved: string[] }>({ path: `${path}/answers`, method: 'POST', body: { answers: part.map(({ app, question, answer }) => ({ grantId: app.grantId, id: question.id, ...answer })) } });
        // the answers are kept whatever happens to a rule, so a rule that could not be made is said on its own
        for (const { question, reply } of part) {
          const rule = reply.rule && saved.includes(question.id) ? ruleFor(question, reply) : null;
          if (rule) await runNamedCommand('autorule.create', { rule }, { workspaceId }).catch(error => toast.error(t('The answer was sent, but the rule was not saved'), { description: said(error) }));
        }
      }
      toast.success(t('Answers sent'));
      setReplies({});
    } catch (error) { toast.error(said(error)); }
    load();
    setBusy(false);
  };

  if (!canWrite) return <p role="status" className="text-sm text-[var(--text)]">{t('Only owners, accountants and bookkeepers can accept or answer prepared work.')}</p>;
  if (failed) return <p role="alert" className="text-sm text-[var(--text)]">{t('Could not load the questions of your connected apps.')} <button type="button" className="btn-tonal" onClick={() => load()}>{t('Try again')}</button></p>;
  if (!all.length) return alone && apps ? <p className="text-sm text-[var(--muted)]">{t('No question waits for you.')}</p> : null;
  return (
    <section aria-label={t('Questions from your connected apps')} className="space-y-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 break-words">
      {!alone && <h2 className="text-base font-semibold text-[var(--text)]">{t('Questions from your connected apps')}</h2>}
      <p className="text-sm text-[var(--muted)]">{t('Answer what you know; the rest can wait. Your answers record nothing: the app prepares the work and you check it.')}</p>
      {(apps ?? []).map(app => (
        <div key={app.grantId} className="space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]"><bdi>{app.app}</bdi></h3>
          {app.questions.map(question => {
            const reply = replies[question.id] ?? {};
            const field = `agent-question-${question.id}`;
            const skipped = reply.pick === 'skip';
            const rule = ruleFor(question, reply);
            const options = [...(question.choices ?? []).map((choice, index) => ({ key: index as number | 'skip', label: choice.label })), { key: 'skip' as const, label: t('I do not know') }];
            return (
              <fieldset key={question.id} disabled={busy} className="space-y-2 border-t border-[var(--line)] pt-3">
                <legend className="float-start w-full text-sm font-medium text-[var(--text)]" dir="auto">{question.question}</legend>
                {question.line && <p className="clear-both text-sm text-[var(--muted)]">{assistantDate(question.line.date, language)} · <bdi>{question.line.description}</bdi> · <bdi className="tabular-nums">{formatCurrency(question.line.amountCents, question.line.currency)}</bdi></p>}
                <div className="clear-both flex flex-col sm:flex-row sm:flex-wrap gap-x-4 gap-y-1">
                  {options.map(option => (
                    <label key={option.key} className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
                      <input type="radio" name={field} className="accent-[var(--brass)]" checked={reply.pick === option.key} onChange={() => change(question.id, { pick: option.key })} /> <bdi>{option.label}</bdi>
                    </label>
                  ))}
                </div>
                {!skipped && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="space-y-1 text-xs text-[var(--muted)]" htmlFor={`${field}-text`}>{t('In your own words')}
                      <input id={`${field}-text`} className="input-field w-full" maxLength={400} value={reply.text ?? ''} onChange={event => change(question.id, { text: event.target.value })} />
                    </label>
                    {question.line && !(typeof reply.pick === 'number' && question.choices?.[reply.pick]?.accountId) && (
                      <label className="space-y-1 text-xs text-[var(--muted)]" htmlFor={`${field}-account`}>{t('Which account it belongs to (optional)')}
                        <select id={`${field}-account`} className="input-field w-full" value={reply.accountId ?? ''} onChange={event => change(question.id, { accountId: event.target.value || undefined })}>
                          <option value="">{t('No account chosen')}</option>
                          {shown.map(account => <option key={account.id} value={account.id}>{[account.code, account.name].filter(Boolean).join(' ')}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                )}
                {rule && (
                  <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
                    <input type="checkbox" className="accent-[var(--brass)]" checked={reply.rule ?? false} onChange={event => change(question.id, { rule: event.target.checked })} />
                    <span>{t('Suggest this account from now on when a bank line says “{words}”', { words: String(rule.condition?.descriptionContains ?? '') })}</span>
                  </label>
                )}
              </fieldset>
            );
          })}
        </div>
      ))}
      <button type="button" className="btn-tonal" disabled={busy || ready.length === 0} aria-busy={busy} onClick={() => void send()}>{busy ? t('Sending…') : ready.length === all.length ? t('Send all answers') : t('Send {count} of {total} answers', { count: ready.length, total: all.length })}</button>
    </section>
  );
}
