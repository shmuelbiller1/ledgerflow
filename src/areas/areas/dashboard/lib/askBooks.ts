/**
 * Ask the books, verified (DA-03): a question in words becomes typed filters (which accounts, which
 * label, which dates), shown to the person so they can see and change what was understood. The figure
 * is never produced here: the server calculates it with the same code as "explain this number" (N-12,
 * `GET /api/v1/reports/explain`), on the full history, posted entries only, in the workspace's
 * currency, under the person's own access; and the entries behind it are listed.
 *
 * The reading is plain matching, no AI and no guessing: account names, label values (their code,
 * description or aliases), and a few ways of saying a period ("last year", "this month", "in March
 * 2026", "Q1 2026", "2025"). An account with sub-accounts takes them in. Words like "spend" or
 * "income" without an account mean all expense or all income accounts. Anything it can't place is
 * said, never filled in.
 */
import type { ChartAccount, DimensionDefinition, DimensionNode } from '../types';
import { getFiscalYearBounds } from './fiscalCalendar';
import { formatLabelExpression, type LabelClause } from './labelExpression';
import { descendants } from './labelTree';
import { isExpenseAccount, isRevenueAccount } from './txFilters';
import { appShared } from '../locales/areas/app-shared';

export interface AskFilter {
  accountIds: string[];
  startDate: string;
  endDate: string;
  /** the one label value, when the question names exactly one (and nothing beneath it); `labels` is then absent */
  label?: { dimensionId: string; value: string };
  /**
   * RCC-1: every label the question names, as one filter (labelExpression.ts text form): values of different labels
   * must all hold ("North branch on the Website job"), a value with values beneath it takes them in, and a value after
   * "excluding" is left out. Two values of the same label are never guessed at: the reading asks instead.
   */
  labels?: string;
}

export interface AskReading {
  filter: AskFilter | null;
  /** what was understood, in words, for each part */
  understood: { accounts: string[]; label: string | null; period: string };
  /** whether the answer reads as money out (expenses), money in (income) or the books' sign */
  sense: 'spent' | 'earned' | 'net';
  /** what could not be placed (the filter is null when it stops the answer) */
  problem: string | null;
  /** HARD-1: words next to a named account that were not used ("Payroll and marketing": marketing). Absent when every word was read. */
  unread?: string[];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SHORT = MONTHS.map(m => m.slice(0, 3));

const norm = (s: string) => s.normalize('NFC').toLocaleLowerCase().replace(/[֑-ׇ]/g, '').replace(/[^\p{L}\p{N}%&' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** whole words of `needle` inside `hay` (both normalized) */
const has = (hay: string, needle: string) => needle.length > 0 && ` ${hay} `.includes(` ${needle} `);

const pad = (n: number) => String(n).padStart(2, '0');
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const lastDay = (y: number, m: number) => (m === 2 ? (leap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
const month = (y: number, m: number) => ({ startDate: `${y}-${pad(m)}-01`, endDate: `${y}-${pad(m)}-${pad(lastDay(y, m))}` });

/** The period a question names, or this fiscal year so far (said as such). */
export function readPeriod(text: string, today: string, fiscalYearStartMonth = 1): { startDate: string; endDate: string; said: string } {
  const q = norm(text);
  const [y, m] = today.split('-').map(Number);
  const fy = (date: string) => getFiscalYearBounds(date, fiscalYearStartMonth);
  const calendar = fiscalYearStartMonth === 1;
  if (/\blast (fiscal )?year\b/.test(q)) {
    // the fiscal year holding the day before this one starts
    const [sy, sm] = fy(today).startDate.split('-').map(Number);
    const b = fy(sm === 1 ? `${sy - 1}-12-31` : `${sy}-${pad(sm - 1)}-${pad(lastDay(sy, sm - 1))}`);
    return { ...b, said: calendar ? appShared.t('askBooks.lastYear', { startDate: b.startDate, endDate: b.endDate }) : appShared.t('askBooks.lastFiscalYear', { startDate: b.startDate, endDate: b.endDate }) };
  }
  if (/\bthis (fiscal )?year\b|\byear to date\b|\bytd\b/.test(q)) {
    const b = fy(today);
    return { startDate: b.startDate, endDate: today, said: calendar ? appShared.t('askBooks.yearSoFar', { startDate: b.startDate, today }) : appShared.t('askBooks.fiscalYearSoFar', { startDate: b.startDate, today }) };
  }
  if (/\blast month\b/.test(q)) {
    const r = m === 1 ? month(y - 1, 12) : month(y, m - 1);
    return { ...r, said: appShared.t('askBooks.lastMonth', { startDate: r.startDate, endDate: r.endDate }) };
  }
  if (/\bthis month\b/.test(q)) {
    const r = month(y, m);
    return { startDate: r.startDate, endDate: today, said: appShared.t('askBooks.monthSoFar', { startDate: r.startDate, today }) };
  }
  const quarter = q.match(/\bq([1-4]) (\d{4})\b/);
  if (quarter) {
    const [qn, qy] = [Number(quarter[1]), Number(quarter[2])];
    const r = { startDate: month(qy, qn * 3 - 2).startDate, endDate: month(qy, qn * 3).endDate };
    return { ...r, said: appShared.t('askBooks.q', { qn, qy, startDate: r.startDate, endDate: r.endDate }) };
  }
  const named = q.match(new RegExp(`\\b(${[...MONTHS, ...SHORT].join('|')}) (\\d{4})\\b`));
  if (named) {
    const mi = (MONTHS.indexOf(named[1]) >= 0 ? MONTHS.indexOf(named[1]) : SHORT.indexOf(named[1])) + 1;
    const r = month(Number(named[2]), mi);
    return { ...r, said: appShared.t('askBooks.to', { months: MONTHS[mi - 1][0].toUpperCase(), months2: MONTHS[mi - 1].slice(1), named: named[2], startDate: r.startDate, endDate: r.endDate }) };
  }
  const year = q.match(/\b(19|20)(\d{2})\b/);
  if (year) {
    const yy = Number(year[1] + year[2]);
    const r = { startDate: `${yy}-01-01`, endDate: `${yy}-12-31` };
    return { ...r, said: appShared.t('askBooks.to2', { yy, startDate: r.startDate, endDate: r.endDate }) };
  }
  const b = fy(today);
  return { startDate: b.startDate, endDate: today, said: calendar ? appShared.t('askBooks.yearSoFarAsNo', { startDate: b.startDate, today }) : appShared.t('askBooks.fiscalYearSoFarAs', { startDate: b.startDate, today }) };
}

/** The words `readPeriod` read, in the order it looks for them. Only one period is read, so only its words are placed. */
const PERIOD_WORDS = [
  /\blast (fiscal )?year\b/, /\bthis (fiscal )?year\b|\byear to date\b|\bytd\b/, /\blast month\b/, /\bthis month\b/, /\bq[1-4] \d{4}\b/,
  new RegExp(`\\b(${[...MONTHS, ...SHORT].join('|')}) \\d{4}\\b`), /\b(19|20)\d{2}\b/,
];
/**
 * HARD-1: words that carry no meaning of their own in a question about a figure. Every other word must be placed (an
 * account, a label, a period, spending or income) or the reading says it was not. A word that changes the figure
 * ("average", "highest", "today", "net") is left off this list on purpose.
 */
const FILLER = new Set((
  'how much many what what\'s whats which is are was were did do does have has had been be i we us me my our the a an and of on in at for to '
  + 'from with during through it that they total totals totally altogether all overall so far please tell show give you your business company shop firm books '
  + 'amount money account accounts balance balances bank everything together up out come came go went get got '
  + 'כמה מה היה היו היתה הייתה של שלי שלנו לנו לי על את סך הכל הכול השנה אני אנחנו העסק החברה בסך הסכום סניף').split(' '));
/** What a label is called in passing ("the Haifa branch"): placed only next to a value that was found. */
const LABEL_NOUNS = new Set('branch branches location site property building project job department class region store office'.split(' '));

/** Words that may join the values an exclusion lists ("excluding South and East"); anything else ends the list. */
/** "or" between two labels' values (English and Hebrew): either one, which a label filter cannot say. */
const OR_WORDS = new Set(['or', 'either', 'או']);
const EXCLUSION_LIST_WORDS = new Set(['and', 'or', 'nor', 'the', 'both', 'either', 'או', 'ו']);
const EXCLUDING = /\s(?:excluding|exclude|except(?: for)?|other than|without|apart from|but not|not counting|minus|ללא|בלי|למעט)\s/;
// Hebrew words are whole words between spaces (\b only knows Latin letters)
const HE_SPEND = ['הוצאה', 'הוצאות', 'הוצאנו', 'שילמנו', 'עלות', 'עלויות'];
const HE_EARN = ['הכנסה', 'הכנסות', 'הרווחנו', 'מכירות', 'מכרנו'];
const SPEND = /\b(spend|spent|spending|cost|costs|expense|expenses|paid|pay for)\b/;
const EARN = /\b(earn|earned|income|revenue|revenues|sales|sold|made)\b/;

export function readQuestion(text: string, ctx: { accounts: ChartAccount[]; dimensions?: DimensionDefinition[]; nodes?: DimensionNode[]; today: string; fiscalYearStartMonth?: number }): AskReading {
  const q = norm(text);
  const period = readPeriod(text, ctx.today, ctx.fiscalYearStartMonth);
  const live = ctx.accounts.filter(a => !a.isArchived);

  // the labels first, so their words are not read as an account (a property called "Ocean" vs an account)
  let label: AskFilter['label'];
  let labelSaid: string | null = null;
  let labels: string | undefined;
  let labelProblem: string | null = null;
  let rest = q;
  const dims = new Map((ctx.dimensions || []).map(d => [d.id, d]));
  const liveNodes = (ctx.nodes || []).filter(n => n.status !== 'archived' && dims.has(n.dimensionId));
  const candidates = liveNodes
    .flatMap(n => [n.description, n.id, ...(n.aliases || [])].filter(Boolean).map(say => ({ node: n, say: norm(String(say)) })))
    .filter(c => c.say.length >= 2)
    .sort((a, b) => b.say.length - a.say.length);
  // RCC-1: every value named (longest first, each words used once), and whether it comes after "excluding"
  const cutAt = (() => {
    // an account or a label value named with "excluding" in it ("Sales excluding VAT", "House without garage") is not
    // a cut (Codex P2 on #1349: the value's own "without" negated the Roof job named after it)
    let maskedQ = ` ${q} `;
    const named = [...live.map(a => norm(a.name)), ...candidates.map(c => c.say)].filter(n => n.length >= 3 && EXCLUDING.test(` ${n} `)).sort((a, b) => b.length - a.length);
    for (const n of named) maskedQ = maskedQ.split(` ${n} `).join(` ${'#'.repeat(n.length)} `);
    const m = EXCLUDING.exec(maskedQ);
    return m ? { at: m.index, end: m.index + m[0].length, word: m[0].trim() } : null;
  })();
  const hits: Array<{ node: DimensionNode; exclude: boolean; at: number; len: number }> = [];
  let left = ` ${q} `;
  for (const c of candidates) {
    const at = left.indexOf(` ${c.say} `);
    if (at < 0 || hits.some(h => h.node === c.node)) continue;
    hits.push({ node: c.node, exclude: cutAt !== null && at >= cutAt.at, at, len: c.say.length });
    left = `${left.slice(0, at)} ${' '.repeat(c.say.length)} ${left.slice(at + c.say.length + 2)}`;
  }
  // in the order the question names them, so the same question always gives the same filter
  hits.sort((a, b) => a.at - b.at);
  // Codex P2 on #1349: "excluding" leaves out what it names — the values right after it ("excluding South and
  // East"). A value further on, past other words ("Utilities excluding Water at North"), may be where the
  // question is asked or part of what is left out (North's water), so it is asked, never read as an exclusion.
  const strayAfterCut = cutAt === null ? undefined : hits.find(h => h.exclude
    && left.slice(cutAt.end, h.at).split(/[\s,&]+/).some(w => w && !EXCLUSION_LIST_WORDS.has(w)));
  if (hits.length) {
    rest = left.replace(/\s+/g, ' ').trim();
    const dimName = (id: string) => dims.get(id)?.name || id;
    const say = (n: DimensionNode) => n.description || n.id;
    const byDim = new Map<string, { include: DimensionNode[]; exclude: DimensionNode[] }>();
    for (const h of hits) {
      const g = byDim.get(h.node.dimensionId) || { include: [], exclude: [] };
      (h.exclude ? g.exclude : g.include).push(h.node);
      byDim.set(h.node.dimensionId, g);
    }
    const clash = [...byDim.entries()].find(([, g]) => g.include.length > 1);
    // Codex P2 on #1349: "North or Website job" joins two labels with "or": either one. A filter can only say both
    // (an entry carrying each), so it is asked, never answered as "and" (that gave 2,000 for 12,000)
    const includedHits = hits.filter(h => !h.exclude);
    const eitherOr = includedHits.findIndex((h, i) => i > 0 && h.node.dimensionId !== includedHits[i - 1].node.dimensionId
      && ` ${q} `.slice(includedHits[i - 1].at + includedHits[i - 1].len + 2, h.at).split(/[\s,]+/).some(w => OR_WORDS.has(w)));
    if (eitherOr > 0) {
      const [a, b] = [includedHits[eitherOr - 1].node, includedHits[eitherOr].node];
      labelProblem = appShared.t('askBooks.youAskedAboutWhichDifferent', { say: say(a), say2: say(b), dimName: dimName(a.dimensionId), dimName2: dimName(b.dimensionId) });
    } else if (strayAfterCut && cutAt) {
      const v = say(strayAfterCut.node);
      labelProblem = appShared.t('askBooks.comesAfterOtherWordsShould', { v, word: cutAt.word });
    } else if (clash) {
      // two values of one label: "together" and "each on its own" are different totals — ask, never pick one
      labelProblem = appShared.t('askBooks.youNamedAllShouldAnswer', { include: clash[1].include.map(say).join(' and '), dimName: dimName(clash[0]) });
    } else {
      const beneath = (n: DimensionNode) => descendants(ctx.nodes || [], n.dimensionId, n.id).filter(c => c.status !== 'archived');
      const clauses: LabelClause[] = [];
      const said: string[] = [];
      for (const [dimensionId, g] of byDim) {
        for (const [nodes, exclude] of [[g.include, false], [g.exclude, true]] as const) {
          if (!nodes.length) continue;
          // a value with values beneath it means all of them ("North" region = its properties); said so
          const deep = nodes.some(n => beneath(n).length > 0);
          clauses.push({ dimensionId, values: nodes.map(n => n.id), ...(exclude ? { exclude: true } : {}), ...(deep ? { beneath: true } : {}) });
          said.push(`${dimName(dimensionId)} ${exclude ? '≠' : '='} ${nodes.map(n => `${say(n)}${beneath(n).length ? ` (with the ${beneath(n).length} value${beneath(n).length === 1 ? '' : 's'} beneath it)` : ''}`).join(' or ')}`);
        }
      }
      labelSaid = said.join(' and ');
      // one plain value stays the one-label form the screen's selector shows; anything more is the full filter
      const only = clauses.length === 1 && clauses[0].values.length === 1 && !clauses[0].exclude && !clauses[0].beneath ? clauses[0] : null;
      if (only) label = { dimensionId: only.dimensionId, value: only.values[0] };
      else labels = formatLabelExpression({ clauses });
    }
  }

  // accounts named in the question, the longest names first; one inside a longer one is not counted twice.
  // Words after "excluding / except / other than / without / apart from / but not" name accounts to leave out.
  const nameAccounts = (words: string) => {
    const found: ChartAccount[] = [];
    let left = ` ${words} `;
    for (const a of [...live].sort((x, y) => norm(y.name).length - norm(x.name).length)) {
      const n = norm(a.name);
      if (n.length >= 3 && left.includes(` ${n} `)) { found.push(a); left = left.replace(` ${n} `, ' '); }
    }
    return found;
  };
  // an account whose own name holds "excluding" ("Sales excluding VAT") is one name, not a cut: masked (by "#", which norm never leaves) before cutting
  const whole = live.map(a => norm(a.name)).filter(n => n.length >= 3 && EXCLUDING.test(` ${n} `) && ` ${rest} `.includes(` ${n} `))
    .sort((x, y) => y.length - x.length);
  let masked = ` ${rest} `;
  whole.forEach((n, i) => { masked = masked.split(` ${n} `).join(` #${i}# `); });
  const unmask = (s: string) => s.replace(/#(\d+)#/g, (_, i: string) => whole[Number(i)]);
  const cut = EXCLUDING.exec(masked);
  const leftOut = cut ? nameAccounts(unmask(masked.slice(cut.index + cut[0].length))) : [];
  const named = nameAccounts(unmask(leftOut.length && cut ? masked.slice(0, cut.index) : masked));
  // the sense is read from what is asked for, not from the accounts left out ("revenue excluding shipping costs")
  const asked = leftOut.length && cut ? unmask(masked.slice(0, cut.index)) : q;
  const sense: AskReading['sense'] = SPEND.test(asked) || HE_SPEND.some(w => has(asked, w)) ? 'spent' : EARN.test(asked) || HE_EARN.some(w => has(asked, w)) ? 'earned' : 'net';
  let chosen = named;
  if (chosen.length === 0 && sense !== 'net') {
    // RCC-1: the P&L's own reading of an account (txFilters): "revenue" is income too, "cogs" a cost, so a chart typed
    // either way answers (it read only "income" and "expense"/"cost_of_goods", and found nothing in a revenue chart)
    chosen = live.filter(a => (sense === 'spent' ? isExpenseAccount(a) : isRevenueAccount(a)));
  }
  // an account takes in its sub-accounts; one left out takes its own sub-accounts out with it
  const withSubs = (start: ChartAccount[]) => {
    const set = new Set(start.map(a => a.id));
    for (let grew = true; grew;) {
      grew = false;
      for (const a of live) if (a.parentId && set.has(a.parentId) && !set.has(a.id)) { set.add(a.id); grew = true; }
    }
    return set;
  };
  const out = withSubs(leftOut);
  const ids = new Set([...withSubs(chosen)].filter(id => !out.has(id)));
  const accounts = [
    ...(named.length > 0 ? named.map(a => a.name) : chosen.length > 0 ? [sense === 'spent' ? 'all expense accounts' : 'all income accounts'] : []),
    ...leftOut.map(a => appShared.t('askBooks.not', { name: a.name })),
  ];
  const understood = { accounts, label: labelSaid, period: period.said };
  if (labelProblem) return { filter: null, understood, sense, problem: labelProblem };
  // HARD-1: what is left once everything that was read is taken out. "Rent" when no account is called exactly that used
  // to vanish here, and the answer was every expense account.
  let unread = ` ${rest} `;
  for (const a of [...named, ...leftOut].sort((x, y) => norm(y.name).length - norm(x.name).length)) unread = unread.replace(` ${norm(a.name)} `, ' ');
  const periodWords = PERIOD_WORDS.find(p => p.test(unread));
  if (periodWords) unread = unread.replace(periodWords, ' ');
  for (const words of [new RegExp(SPEND, 'g'), new RegExp(EARN, 'g')]) unread = unread.replace(words, ' ');
  // the period and the words left out are placed; a label's own name is answered for below ("rent per property")
  const placed = new Set([...HE_SPEND, ...HE_EARN, ...(leftOut.length && cut ? cut[0].trim().split(' ') : []), ...(cutAt && hits.some(h => h.exclude) ? cutAt.word.split(' ') : []), ...(ctx.dimensions || []).flatMap(d => norm(d.name).split(' '))]);
  const strange = [...new Set(unread.split(' '))].filter(w => w && !FILLER.has(w) && !placed.has(w) && !(hits.length && LABEL_NOUNS.has(w)));
  const said = strange.map(w => `"${w}"`).join(', ');
  const near = live.filter(a => (sense === 'spent' ? isExpenseAccount(a) : sense === 'earned' ? isRevenueAccount(a) : true)
    && norm(a.name).split(' ').some(w => strange.includes(w))).slice(0, 5).map(a => a.name);
  if (ids.size === 0 || (named.length === 0 && strange.length)) {
    const ask = appShared.t('askBooks.nameAccountAsCalledChart');
    return {
      filter: null, understood: ids.size === 0 ? understood : { ...understood, accounts: [] }, sense,
      problem: strange.length ? (near.length ? appShared.t('askBooks.noAccountCalledDidYou', { said, near: near.slice(1).reduce((first, last) => appShared.t('askBooks.or', { first, last }), near[0]), ask }) : appShared.t('askBooks.noAccountCalled', { said, ask })) : ask,
    };
  }
  const hasLabelWords = (ctx.dimensions || []).some(d => has(q, norm(d.name)));
  return {
    filter: { accountIds: [...ids], startDate: period.startDate, endDate: period.endDate, ...(label ? { label } : {}), ...(labels ? { labels } : {}) },
    understood, sense,
    problem: !labels && !label && hasLabelWords ? appShared.t('askBooks.labelWasNamedButNone') : null,
    ...(strange.length ? { unread: strange } : {}),
  };
}

/** The answer in the sense of the question: money out positive for spending, money in positive for income. */
export const answerCents = (totalCents: number, sense: AskReading['sense']) => (sense === 'earned' ? -totalCents : totalCents);
