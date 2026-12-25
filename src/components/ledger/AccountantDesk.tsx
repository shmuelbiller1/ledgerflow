import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { runCommand } from '../../lib/runCommand';
import { formatCurrency } from '../../lib/moneyFormat';
import { formatDate } from '../../lib/utils';
import { shortMoment } from '../../lib/monthTitle';
import { requestDraft } from '../../lib/draftToReview';
import type { HandoffBill, HandoffDesk } from '../../lib/agentPartnerContract';
import { useArea } from '../../locales/useArea';
import { accountantDeskWords } from '../../locales/areas/accountant-desk';
import ExpandableSection from '../ui/ExpandableSection';

/** The server hands over at most this many at once. */
const AT_ONCE = 25;
const DAYS = [1, 2, 3];

function Bill({ bill, note }: { bill: HandoffBill; note?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
      <span className="min-w-0"><bdi className="font-medium text-[var(--text)]">{bill.vendorName}</bdi> <span className="text-[var(--muted)]">{bill.number && <><bdi>{bill.number}</bdi> · </>}{formatDate(bill.date)}{bill.app && <> · <bdi>{bill.app}</bdi></>}</span></span>
      <span className="text-[var(--text)]"><bdi className="tabular-nums">{formatCurrency(bill.amountCents, bill.currency)}</bdi>{note && <> · {note}</>}</span>
    </span>
  );
}

/**
 * P2-7: an owner hands bills of a connected app to an accountant, sees what became of them and can take them back; the
 * accountant sees who asks and until when. Nothing is drawn when there is nothing to hand over and nothing was.
 */
export function AccountantDesk({ workspaceId, uid }: { workspaceId: string; uid: string }) {
  const t = useArea(accountantDeskWords);
  const [desk, setDesk] = useState<HandoffDesk | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [reviewer, setReviewer] = useState('');
  const [days, setDays] = useState(3);
  const [tick, setTick] = useState(0);
  const books = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;

  useEffect(() => {
    let on = true;
    runCommand<Partial<HandoffDesk>>({ path: `${books}/accountant-desk` })
      .then(({ handoffs = [], waiting = [], reviewers = [] }) => { if (on) { setDesk({ handoffs, waiting, reviewers }); setFailed(false); } })
      .catch(() => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [books, tick]);

  if (failed) return <p role="alert" className="text-sm text-[var(--text)]">{t('failed')} <button type="button" className="btn-tonal" onClick={() => setTick(n => n + 1)}>{t('again')}</button></p>;
  if (!desk || (!desk.handoffs.length && !desk.waiting.length)) return null;

  const change = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      setChosen(new Set());
      requestDraft(workspaceId, uid, ''); // no draft in particular: the page reads its drafts again, and keeps an unsaved edit
    } catch (error) { toast.error(error instanceof Error ? error.message : t('notDone')); }
    setTick(n => n + 1);
    setBusy(false);
  };
  const picked = desk.waiting.filter(bill => chosen.has(bill.evidenceId)).map(bill => bill.evidenceId);
  const decides = desk.reviewers.some(person => person.uid === reviewer) ? reviewer : desk.reviewers[0]?.uid ?? '';
  const handOver = () => change(() => runCommand({ path: `${books}/accountant-handoffs`, method: 'POST', body: { accountantId: decides, evidenceIds: picked, expiresInHours: days * 24 } }), t('sent'));
  const takeBack = (id: string) => change(() => runCommand({ path: `${books}/accountant-handoffs/${encodeURIComponent(id)}`, method: 'DELETE' }), t('takenBack'));
  const toggle = (id: string) => setChosen(now => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  const every = desk.waiting.slice(0, AT_ONCE).map(bill => bill.evidenceId);

  return (
    <section aria-label={t('title')} className="space-y-3 break-words">
      {desk.handoffs.map(handoff => {
        const open = handoff.bills.some(bill => bill.decision === 'pending');
        const values = { person: handoff.otherPerson || t('someone'), when: shortMoment(new Date(handoff.expiresAt)) };
        const [now, after] = handoff.forMe ? ['withYou', 'decidedYou'] as const : ['withThem', 'decidedBy'] as const;
        return (
          <div key={handoff.id} className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text)]">{t(open ? now : after, values)}</h2>
              {open && (handoff.forMe
                ? <button type="button" className="btn-tonal" disabled={busy} onClick={() => requestDraft(workspaceId, uid, handoff.sandboxId)}>{t('open')}</button>
                : <button type="button" className="btn-tonal" disabled={busy} onClick={() => void takeBack(handoff.id)}>{t('takeBack')}</button>)}
            </div>
            <ul className="space-y-1">{handoff.bills.map(bill => <li key={bill.evidenceId} className="flex"><Bill bill={bill} note={t(`state.${bill.decision}`)} /></li>)}</ul>
          </div>
        );
      })}
      {desk.waiting.length > 0 && (
        <ExpandableSection title={<>{t('offer')} · <span className="font-normal text-[var(--muted)]">{t(desk.waiting.length === 1 ? 'waiting.one' : 'waiting.other', { count: desk.waiting.length })}</span></>}>
          {desk.reviewers.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('noOne')}</p> : (
            <div className="space-y-3 text-sm">
              <p className="text-[var(--muted)]">{t('how')}</p>
              <ul>
                {desk.waiting.map(bill => (
                  <li key={bill.evidenceId}>
                    <label className="flex min-h-11 items-center gap-3">
                      <input type="checkbox" className="h-5 w-5 shrink-0" checked={chosen.has(bill.evidenceId)} onChange={() => toggle(bill.evidenceId)}
                        disabled={busy || (picked.length >= AT_ONCE && !chosen.has(bill.evidenceId))} />
                      <Bill bill={bill} />
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1 text-xs text-[var(--muted)]" htmlFor="desk-who">{t('who')}
                  <select id="desk-who" className="input-field block" value={decides} disabled={busy} onChange={event => setReviewer(event.target.value)}>
                    {desk.reviewers.map(person => <option key={person.uid} value={person.uid}>{person.email || t('someone')}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs text-[var(--muted)]" htmlFor="desk-days">{t('days')}
                  <select id="desk-days" className="input-field block" value={days} disabled={busy} onChange={event => setDays(Number(event.target.value))}>
                    {DAYS.map(count => <option key={count} value={count}>{t(count === 1 ? 'days.one' : 'days.other', { count })}</option>)}
                  </select>
                </label>
                {picked.length < every.length && <button type="button" className="btn-tonal" disabled={busy} onClick={() => setChosen(new Set(every))}>{t('all')}</button>}
                <button type="button" className="btn-tonal" disabled={busy || picked.length === 0} onClick={() => void handOver()}>{t(picked.length === 1 ? 'send.one' : 'send.other', { count: picked.length })}</button>
              </div>
            </div>
          )}
        </ExpandableSection>
      )}
    </section>
  );
}
