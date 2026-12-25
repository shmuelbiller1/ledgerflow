import { helpHeaderWords } from '../../locales/both/help-header';
import type { ReactNode } from 'react';
import type { HowToArticle, ScreenHelpDoc } from '../../lib/helpCenterArticles';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { localized } from '../../locales/config';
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
  const title = localized({ en: doc.titleEn, he: doc.titleHe }, lang);
  const picture = doc.illustration?.screenId === screenId ? doc.illustration : undefined;
  const src = `/help/${doc.slug}.webp`;
  return (
    <Disclosure title={helpHeaderWords.t('screenManual.guide', { title }, lang)}>
      <p>{localized({ en: doc.summaryEn, he: doc.summaryHe }, lang)}</p>
      <h3 className="font-semibold">{helpHeaderWords.t('screenManual.whatCanIDoHere', undefined, lang)}</h3>
      <Steps items={localized({ en: doc.keyTasksEn, he: doc.keyTasksHe }, lang)} />
      {picture && <figure>
        <img src={src} alt={localized({ en: picture.altEn, he: picture.altHe }, lang)} width="1012" height="530" loading="lazy"
          className="h-auto w-full rounded border border-[var(--line)]" />
        <figcaption className="text-xs text-[var(--muted)]">
          <a href={src} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">
            {helpHeaderWords.t('screenManual.enlargeSampleScreenshotNewTab', undefined, lang)}
          </a>
        </figcaption>
      </figure>}
    </Disclosure>
  );
}

export function RelatedArticle({ article, lang }: { article: HowToArticle; lang: UiLanguage }) {
  const note = localized({ en: article.limitNoteEn, he: article.limitNoteHe }, lang);
  return (
    <Disclosure title={localized({ en: article.titleEn, he: article.titleHe }, lang)}>
      <p>{localized({ en: article.summaryEn, he: article.summaryHe }, lang)}</p>
      <Steps items={localized({ en: article.stepsEn, he: article.stepsHe }, lang)} />
      {note && <p className="text-[var(--muted)]">{note}</p>}
    </Disclosure>
  );
}
