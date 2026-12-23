import { supportCopyWords } from '../../locales/both/support-copy';
import type { ReactNode } from 'react';
import type { HowToArticle, ScreenHelpDoc } from '../../lib/helpCenterArticles';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import ExpandableSection from '../ui/ExpandableSection';

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ExpandableSection title={title} className="rounded-lg bg-[var(--surface)] text-start">
      <div className="space-y-3 text-sm">{children}</div>
    </ExpandableSection>
  );
}

function Steps({ items }: { items: readonly string[] }) {
  return <ol className="list-decimal space-y-1 ps-6">{items.map(step => <li key={step}>{step}</li>)}</ol>;
}

export function ScreenManual({ doc, screenId, lang }: { doc: ScreenHelpDoc; screenId: string; lang: UiLanguage }) {
  const he = lang === 'he';
  const title = he ? doc.titleHe : doc.titleEn;
  const picture = doc.illustration?.screenId === screenId ? doc.illustration : undefined;
  const src = `/help/${doc.slug}.webp`;
  return (
    <Disclosure title={supportCopyWords.t('screenManual.guide', { title }, he ? 'he' : 'en')}>
      <p>{he ? doc.summaryHe : doc.summaryEn}</p>
      <h3 className="font-semibold">{supportCopyWords.t('screenManual.whatCanIDoHere', undefined, he ? 'he' : 'en')}</h3>
      <Steps items={he ? doc.keyTasksHe : doc.keyTasksEn} />
      {picture && <figure>
        <img src={src} alt={he ? picture.altHe : picture.altEn} width="1012" height="530" loading="lazy"
          className="h-auto w-full rounded border border-[var(--line)]" />
        <figcaption className="text-xs text-[var(--muted)]">
          <a href={src} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">
            {supportCopyWords.t('screenManual.enlargeSampleScreenshotNewTab', undefined, he ? 'he' : 'en')}
          </a>
        </figcaption>
      </figure>}
    </Disclosure>
  );
}

export function RelatedArticle({ article, lang }: { article: HowToArticle; lang: UiLanguage }) {
  const he = lang === 'he';
  const note = he ? article.limitNoteHe : article.limitNoteEn;
  return (
    <Disclosure title={he ? article.titleHe : article.titleEn}>
      <p>{he ? article.summaryHe : article.summaryEn}</p>
      <Steps items={he ? article.stepsHe : article.stepsEn} />
      {note && <p className="text-[var(--muted)]">{note}</p>}
    </Disclosure>
  );
}
