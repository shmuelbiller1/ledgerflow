import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CHANGELOG_TAGS,
  type ChangelogTag,
  filterChangelogReleases,
} from '../../lib/changelogEntries';

import { BRAND_NAME } from '../../config/brand';
import { takeWhatsNewHistoryRequest } from '../../lib/whatsNew';
import ExpandableSection from '../ui/ExpandableSection';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';

/** Help → What's new: every release in src/content/whats-new.json plus the earlier weekly notes, newest first. */
/** An update is filed and filtered under its topic; the row is the topic's name on the screen. */
const TAG_ROWS = {
  All: 'releaseNotes.tag.All', Reports: 'releaseNotes.tag.Reports', Banking: 'releaseNotes.tag.Banking',
  'Tax preview': 'releaseNotes.tag.TaxPreview', Onboarding: 'releaseNotes.tag.Onboarding',
  Accessibility: 'releaseNotes.tag.Accessibility', Controls: 'releaseNotes.tag.Controls',
} as const satisfies Record<ChangelogTag | 'All', string>;

export default function ReleaseNotes() {
  const t = useArea(supportWords);
  const [selectedTag, setSelectedTag] = useState<ChangelogTag | 'All'>('All');
  const releases = useMemo(() => filterChangelogReleases(selectedTag), [selectedTag]);
  // arriving from "See all updates" on the Overview card: open the history and bring it into view
  const [openOnArrival] = useState(takeWhatsNewHistoryRequest);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (openOnArrival) detailsRef.current?.scrollIntoView?.({ block: 'start' });
  }, [openOnArrival]);

  return (
    <ExpandableSection
      title={t('releaseNotes.whatsNew')}
      id="whats-new"
      dataTestId="release-notes"
      detailsRef={detailsRef}
      defaultOpen={openOnArrival}
      className="max-w-7xl mx-auto mt-5"
      bodyClassName="max-h-96 overflow-y-auto p-4 space-y-5"
    >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[var(--text)]">{t('releaseNotes.updates', { product: BRAND_NAME })}</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('releaseNotes.filterUpdatesTopic')}>
            {(['All', ...CHANGELOG_TAGS] as const).map(tag => (
              <button
                key={tag}
                type="button"
                aria-pressed={selectedTag === tag}
                onClick={() => setSelectedTag(tag)}
                className="option-state min-h-11 px-3 rounded-lg text-xs font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
              >
                {t(TAG_ROWS[tag])}
              </button>
            ))}
          </div>
        </div>
        {releases.map(release => (
          <article key={release.id} className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--brass-text)]">{release.weekLabel}</span>
              <time dateTime={release.date} className="text-xs font-medium text-[var(--muted)]">
                {release.displayDate}
              </time>
            </div>
            <h3 className="text-sm font-semibold text-[var(--text)]">{release.title}</h3>
            <ul className="list-disc pl-5 space-y-2 text-sm leading-relaxed text-[var(--text)]">
              {release.items.map(item => (
                <li key={item.text}>
                  <span className="font-semibold text-xs mr-1.5">[{t(TAG_ROWS[item.tag])}]</span>
                  {item.text}
                </li>
              ))}
            </ul>
          </article>
        ))}
    </ExpandableSection>
  );
}
