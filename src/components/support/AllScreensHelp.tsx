import React, { useState } from "react";
import { screenHelpIndex, searchScreenHelp } from "../../lib/screenHelpIndex";
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';
export default function AllScreensHelp() {
  const t = useArea(supportWords);
  const [query, setQuery] = useState("");
  const [entries] = useState(screenHelpIndex);
  const rows = searchScreenHelp(entries, query);
  return (
    <section
      aria-label={t('allScreensHelp.allScreens')}
      className="w-full h-full overflow-y-auto p-4 md:p-6 space-y-4"
    >
      <h2 className="text-xl font-semibold">{t('allScreensHelp.allScreens')}</h2>
      <p>
        {t('allScreensHelp.findScreenItsEnglishHebrew')}
      </p>
      <label className="block">
        {t('allScreensHelp.searchScreenHelp')}{" "}
        <input
          className="input-field block min-h-11 w-full border rounded px-3 bg-[var(--panel)]"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('allScreensHelp.nameHelpTextIncludingHebrew')}
        />
      </label>
      <p role="status">
        {t('allScreensHelp.screenDescriptions', { count: rows.length, count2: entries.length })}
      </p>
      <ul className="space-y-4">
        {rows.map((entry) => (
          <li
            key={entry.key}
            className="p-4 border rounded-xl bg-[var(--panel)]"
          >
            <h3 className="font-semibold">
              {entry.group}: {entry.label}
            </h3>
            <p>{entry.help}</p>
            {/* A-201: Hebrew readers see the same description without switching screens */}
            {entry.helpHe && (
              <p dir="rtl" lang="he" className="text-sm text-[var(--muted)]">
                {entry.helpHe}
              </p>
            )}
          </li>
        ))}
      </ul>
      {!rows.length && <p>{t('allScreensHelp.noScreenDescriptionsMatchThese')}</p>}
    </section>
  );
}
