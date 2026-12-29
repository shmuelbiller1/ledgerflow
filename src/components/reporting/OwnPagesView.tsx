import { useState } from 'react';
import { toast } from 'sonner';
import { Link2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useOwnPages, type OwnPagesProblem } from '../../hooks/useOwnPages';
import { MAX_OWN_PAGES, MAX_PAGE_NAME, checkRecipe, linkedOwnPage, ownPageFromLink, ownPageLink, withoutOwnPage, type OwnPage, type OwnPagePart, type PageRecipe } from '../../lib/ownPages';
import { OwnPageEditor } from './ownPages/OwnPageEditor';
import { OwnPagePartView } from './ownPages/OwnPagePartView';
import { PersonalPageBricks } from '../../areas/reports/ui/PersonalPageBricks';
import { FloOwnPageOffer } from '../../areas/reports/ui/FloOwnPageOffer';
import { useValuesWithProjects } from '../../areas/reports/ui/useLabelValues';
import { useOwnPageWords } from './ownPages/useOwnPageWords';
import { ownPagesWords } from '../../locales/areas/own-pages';
import { useArea } from '../../locales/useArea';
import { fiveShopsPage } from '../../areas/reports/domain/personalPages/fiveShops';
import FirstPageView from '../../areas/reports/ui/FirstPageView';
import { firstPageWords } from '../../locales/areas/first-page';
import { firstPageTrialOpen, setFirstPageTrialOpen } from '../../areas/reports/ui/firstPageTrial';

const quiet = 'btn-tonal inline-flex min-h-11 items-center gap-1 px-3 text-sm';

/** A fixed example offer for guest mode, where Flo's live offer tool is not available. */
function guestOfferRecipe(pageWords: typeof ownPagesWords.t): PageRecipe {
  const sample = fiveShopsPage({
    name: pageWords('fiveShopsPageName'), shop: pageWords('fiveShopsShop'),
    when: pageWords('fiveShopsWhen'), compare: pageWords('fiveShopsCompare'),
  });
  const checked = checkRecipe({ ...sample, id: 'page-guest-offer', layer: 'person' });
  if (!checked) throw new Error('The sample offer recipe is invalid.');
  return checked;
}

/** The same report can stand on a page twice, even with the same dates. */
function withKeys(parts: readonly OwnPagePart[]) {
  const seen = new Map<string, number>();
  return parts.map(part => {
    const text = JSON.stringify(part);
    const nth = (seen.get(text) ?? 0) + 1;
    seen.set(text, nth);
    return { part, key: `${text}:${nth}` };
  });
}

/**
 * OR-11: a person's own pages. Each stands for some reports with their own dates, comparison and labels; a link shows
 * the same page to somebody else in the books, who sees it with their own rights and may keep it.
 */
export default function OwnPagesView() {
  const { pages, recipes, newer, save, remove, scope } = useOwnPages();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  if (!workspaceId) return null;
  return <Pages key={scope} pages={pages} recipes={recipes} newer={newer} save={save} remove={remove} workspaceId={workspaceId} />;
}

function Pages({ pages, recipes, newer, save, remove: removeKept, workspaceId }: { pages: OwnPage[]; recipes: PageRecipe[]; newer: string[]; save: ReturnType<typeof useOwnPages>['save']; remove: ReturnType<typeof useOwnPages>['remove']; workspaceId: string }) {
  const { t } = useOwnPageWords();
  const pageWords = useArea(ownPagesWords);
  const firstWords = useArea(firstPageWords);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const [showFirst, setShowFirst] = useState(firstPageTrialOpen);
  const openFirst = (on: boolean) => {
    setShowFirst(on);
    setFirstPageTrialOpen(on);
  };
  const [showOffer, setShowOffer] = useState(false);
  useLedgerCollections('vendors', 'accounts');
  const nodes = useValuesWithProjects(true);
  const [offered, setOffered] = useState(() => ownPageFromLink(window.location.search));
  const [chosen, setChosen] = useState('');
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ page: OwnPage; replaces?: string } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const others = useAuthStore(s => s.workspaces);
  const openBooks = useAuthStore(s => s.setCurrentWorkspaceId);
  // a link names its books: the same page over other books would show other figures under the same name
  const elsewhere = offered && offered !== 'invalid' && offered.books !== workspaceId ? offered.books : '';
  const linked = offered && offered !== 'invalid' && !elsewhere ? offered.page : null;
  const theirs = others.find(w => w.id === elsewhere);
  const page = linked ?? pages.find(p => p.name === chosen) ?? pages[0];
  const recipe = !linked && page ? recipes.find(r => r.name === page.name) : undefined;

  const why = (problem: OwnPagesProblem | 'not-stored') => ({
    name: t('ownPages.needsName'), duplicate: t('ownPages.nameTaken'), empty: t('ownPages.cannotRead'),
    full: t('ownPages.tooMany'), invalid: t('ownPages.cannotRead'), 'not-stored': t('ownPages.notStored'),
  })[problem];
  const leaveLink = () => {
    setOffered(null);
    window.history.replaceState(window.history.state, '', withoutOwnPage(window.location.href));
  };
  /** true when it is kept */
  const keep = (next: OwnPage, replaces?: string): boolean => {
    const name = next.name.trim();
    const problem: OwnPagesProblem | null = !name || name.length > MAX_PAGE_NAME ? 'name' : !next.parts.length ? 'empty'
      : pages.some(p => p.name !== replaces && p.name.toLowerCase() === name.toLowerCase()) || newer.some(n => n.toLowerCase() === name.toLowerCase()) ? 'duplicate'
        : pages.length >= MAX_OWN_PAGES && !replaces ? 'full' : null;
    if (problem) { setError(why(problem)); return false; }
    const result = save(next, replaces);
    if (!result.ok) { setError(result.problem === 'full' ? pageWords('tooLarge') : why(result.problem)); return false; }
    setError(''); setEditing(null); setChosen(name); leaveLink();
    return true;
  };
  const remove = (gone: OwnPage) => {
    const result = removeKept(gone.name);
    if (!result.ok) { setError(result.problem === 'full' ? pageWords('tooLarge') : why(result.problem)); return; }
    toast(t('ownPages.removed', { name: gone.name }), { action: { label: t('ownPages.undo'), onClick: () => { if (!result.undo()) setError(t('ownPages.notStored')); } } });
  };
  const copy = async (shown: OwnPage) => {
    // a link carries the choices as they are on screen: the chosen shop goes into the labels of every part that listens
    const linked = recipe ? linkedOwnPage(recipe, picks, nodes) : shown;
    // a part that cannot show this choice would be missing from the link, and the other person would not know
    if (recipe && linked.parts.length < recipe.bricks.filter(brick => brick.kind === 'report').length) { setNotice(`${t('ownPages.linkNotCopied')} ${pageWords('choiceConflict')}`); return; }
    try { await navigator.clipboard.writeText(ownPageLink(linked, workspaceId, window.location.href)); setNotice(t('ownPages.linkCopied')); }
    catch { setNotice(t('ownPages.linkNotCopied')); }
  };
  const start = () => { setError(''); setEditing({ page: { name: '', parts: [{ report: 'profit-and-loss', period: 'this-month', compare: 'lastYear', labels: '' }] } }); };

  if (showFirst) return <FirstPageView onBack={() => openFirst(false)} />;
  if (editing) return <OwnPageEditor page={editing.page} error={error} onSave={next => { keep(next, editing.replaces); }} onCancel={() => { setEditing(null); setError(''); }} />;
  return (
    <section aria-labelledby="own-pages-title" className="space-y-4">
      <div data-print-hide className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3" data-testid="first-page-try">
        <div className="min-w-0 space-y-1">
          <button type="button" onClick={() => window.dispatchEvent(new window.Event('ledgerflow:feedback'))} className="min-h-11 text-sm underline">{pageWords('newFeedback')}</button>
          <p className="font-semibold">{firstWords('tryTitle')}</p>
          <p className="text-sm text-[var(--muted)]">{firstWords('tryHelp')}</p>
        </div>
        <button type="button" onClick={() => openFirst(true)} className="btn-tonal min-h-11 shrink-0 px-4 text-sm">{firstWords('tryIt')}</button>
      </div>
      <div data-print-hide className="flex flex-wrap items-center gap-2">
        {!linked && pages.length > 1 && <label className="text-sm font-semibold">{t('ownPages.page')}{' '}
          <select className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" value={page?.name ?? ''} onChange={e => { setChosen(e.target.value); setPicks({}); setNotice(''); }}>
            {pages.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
        </label>}
        <button type="button" onClick={start} className={quiet}><Plus aria-hidden="true" size={16} />{t('ownPages.newPage')}</button>
        {page && !linked && <>
          <button type="button" onClick={() => { setError(''); setEditing({ page, replaces: page.name }); }} className={quiet}><Pencil aria-hidden="true" size={16} />{t('ownPages.changePage')}</button>
          <button type="button" onClick={() => { void copy(page); }} className={quiet}><Link2 aria-hidden="true" size={16} />{t('ownPages.copyLink')}</button>
          <button type="button" onClick={() => remove(page)} className={quiet}><Trash2 aria-hidden="true" size={16} />{t('ownPages.removePage')}</button>
        </>}
      </div>
      {offered === 'invalid' && <p role="alert" className="text-sm text-[var(--neg)]">{t('ownPages.cannotRead')}</p>}
      {elsewhere && <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm">
        <p className="flex-1">{theirs ? t('ownPages.otherBooks', { name: theirs.name }) : t('ownPages.noAccess')}</p>
        {theirs && <button type="button" onClick={() => openBooks(elsewhere)} className="btn-tonal min-h-11 px-4 text-sm">{t('ownPages.openBooks')}</button>}
        <button type="button" onClick={leaveLink} className={quiet}>{t('ownPages.notNow')}</button>
      </div>}
      {linked && <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm">
        <p className="flex-1">{t('ownPages.cameWithLink')}</p>
        <button type="button" onClick={() => { if (!keep(linked)) setEditing({ page: linked }); }} className="btn-primary min-h-11 px-4 text-sm">{t('ownPages.keepPage')}</button>
        <button type="button" onClick={leaveLink} className={quiet}>{t('ownPages.notNow')}</button>
      </div>}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      <p role="status" className="text-sm text-[var(--muted)]">{notice}</p>
      {isGuest && <div className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm" data-testid="guest-sample-offer">
        <p className="text-[var(--muted)]">{pageWords('guestOfferHelp')}</p>
        <button type="button" className="btn-tonal" onClick={() => setShowOffer(true)}>{pageWords('guestOfferTry')}</button>
        {showOffer && <FloOwnPageOffer recipe={guestOfferRecipe(pageWords)} workspaceId={workspaceId} />}
      </div>}
      {newer.length > 0 && <div role="note" className="space-y-1 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm">
        <p>{pageWords('newerReadOnly')}</p>
        <ul className="list-disc ps-5">{(() => { const seen = new Map<string, number>(); return newer.map(name => {
          const n = (seen.get(name) ?? 0) + 1; seen.set(name, n);
          return <li key={`${name}:${n}`}><bdi>{name || '—'}</bdi></li>;
        }); })()}</ul>
      </div>}
      {page ? <>
        <h2 id="own-pages-title" className="text-xl font-bold"><bdi>{page.name}</bdi></h2>
        {recipe ? <PersonalPageBricks recipe={recipe} workspaceId={workspaceId} picks={picks} onPick={(choiceId, value) => setPicks(previous => ({ ...previous, [choiceId]: value }))} />
          : withKeys(page.parts).map(({ part, key }) => <OwnPagePartView key={key} part={part} workspaceId={workspaceId} />)}
      </> : <div className="space-y-2">
        <h2 id="own-pages-title" className="text-xl font-bold">{t('ownPages.title')}</h2>
        <p className="max-w-prose text-sm text-[var(--muted)]">{t('ownPages.explain')}</p>
      </div>}
    </section>
  );
}
