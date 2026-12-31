import React from 'react';
import { systemWords } from '../../locales/areas/system';
import { useArea } from '../../locales/useArea';

/**
 * F-29: what a person sees when the server started without a required setting. Only the setting names (from
 * /api/health), never values; the owner adds them in the hosting settings. Nothing else in the app can work until
 * then, so this replaces the app instead of letting every screen fail its own way.
 */
export default function NotConfiguredPage({ missing }: { missing: readonly string[] }) {
  const t = useArea(systemWords);
  return (
    <main className="min-h-[100dvh] grid place-items-center bg-[var(--ink)] p-6 text-[var(--text)]">
      <section role="alert" aria-labelledby="not-configured-title" className="max-w-lg space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-6">
        <h1 id="not-configured-title" className="text-xl font-bold">{t('notConfiguredPage.siteNotFullySetUp')}</h1>
        <p>{t('notConfiguredPage.nothingYouDidCausedNothing')}</p>
        <ul className="list-disc ps-6 font-mono text-sm">{missing.map(name => <li key={name}>{name}</li>)}</ul>
        <p className="text-sm text-[var(--muted)]">{t('notConfiguredPage.siteOwnerAddThemVercel')}</p>
      </section>
    </main>
  );
}
