import { supportCopyRows } from '../../locales/both/support-copy';
import React, { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { formatDate } from '../../lib/utils';
import { markWhatsNewSeen, requestWhatsNewHistory, whatsNewFor, whatsNewSeen, type WhatsNewRelease } from '../../lib/whatsNew';

/**
 * Q-4: a short "What's new" card at the top of the Overview, shown once per release to each signed-in
 * person and dismissible. It sits in the page, not over it, so it never covers a control. The list is
 * `src/content/whats-new.json` (English and Hebrew); Help → What's new lists the same releases (src/lib/changelogEntries.ts), and "See all updates" opens it.
 */
export interface WhatsNewPanelProps {
  /** for tests and previews; the app uses the list in src/content/whats-new.json */
  releases?: readonly WhatsNewRelease[];
}

const COPY = {
  en: { heading: supportCopyRows['whatsNewPanel.heading'].en, dismiss: supportCopyRows['whatsNewPanel.dismiss'].en, close: supportCopyRows['whatsNewPanel.close'].en, all: supportCopyRows['whatsNewPanel.all'].en },
  he: { heading: supportCopyRows['whatsNewPanel.heading'].he, dismiss: supportCopyRows['whatsNewPanel.dismiss'].he, close: supportCopyRows['whatsNewPanel.close'].he, all: supportCopyRows['whatsNewPanel.all'].he },
} as const;

export default function WhatsNewPanel({ releases }: WhatsNewPanelProps) {
  const uid = useAuthStore(s => s.user?.uid || null);
  const language = useUIStore(s => s.language) === 'he' ? 'he' : 'en';
  const setActiveTab = useUIStore(s => s.setActiveTab);
  // the release dismissed in this session, so the card goes away at once even when storage is unavailable.
  // It belongs to the person who dismissed it: if someone else signs in without this card remounting, they
  // still see the update once.
  const [dismissedBy, setDismissedBy] = useState<{ uid: string; releaseId: string } | null>(null);
  const dismissed = uid && dismissedBy?.uid === uid ? dismissedBy.releaseId : null;
  const release = uid ? whatsNewFor(uid, dismissed ?? whatsNewSeen(uid), releases) : undefined;
  if (!uid || !release || release.id === dismissed) return null;

  const copy = COPY[language];
  const text = release[language];
  const dismiss = () => {
    markWhatsNewSeen(uid, release.id);
    setDismissedBy({ uid, releaseId: release.id });
  };
  const headingId = `whats-new-${release.id}`;
  return (
    <section aria-labelledby={headingId} data-testid="whats-new-panel" dir={language === 'he' ? 'rtl' : 'ltr'} lang={language}
      className="p-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id={headingId} className="flex items-center gap-1.5 text-sm font-bold">
            <Sparkles aria-hidden="true" size={14} className="text-[var(--brass-text)]" /> {copy.heading}
          </h2>
          <p className="text-xs text-[var(--muted)]"><time dateTime={release.date}>{formatDate(release.date)}</time></p>
        </div>
        <button type="button" onClick={dismiss} aria-label={copy.close}
          className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--elevated)]">
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      <p className="text-sm font-semibold">{text.title}</p>
      <ul className="list-disc ps-5 space-y-1 text-sm leading-relaxed">
        {text.items.map(item => <li key={item}>{item}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2 pt-1">
        <button type="button" onClick={dismiss}
          className="min-h-11 px-4 py-2 rounded-xl bg-[var(--text)] text-[var(--surface)] text-sm font-semibold">
          {copy.dismiss}
        </button>
        <button type="button" onClick={() => { dismiss(); requestWhatsNewHistory(); setActiveTab('help'); }}
          className="min-h-11 px-4 py-2 rounded-xl border border-[var(--line)] text-sm font-semibold hover:bg-[var(--elevated)]">
          {copy.all}
        </button>
      </div>
    </section>
  );
}
