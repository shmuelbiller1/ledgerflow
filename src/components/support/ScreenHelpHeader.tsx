import { shellWords } from '../../locales/areas/shell-words';
import { helpHeaderWords } from '../../locales/both/help-header';
import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useUIStore } from "../../stores/useUIStore";
import { useDialog } from "../../hooks/useDialog";
import {
  currentScreenHelp,
  type ScreenHelpEntry,
} from "../../lib/screenHelpIndex";
import {
  articlesForScreen,
  findScreenHelpDoc,
} from "../../lib/helpCenterArticles";
import HelpLanguagePicker from "./HelpLanguagePicker";
import { ScreenManual, RelatedArticle } from "./ScreenManual";
import { useArea } from '../../locales/useArea';

export function ScreenHelpDialog({
  entry,
  activeTab = "dashboard",
  onClose,
}: {
  entry: ScreenHelpEntry;
  activeTab?: string;
  onClose: () => void;
}) {
  const { dialogProps, titleId } = useDialog(onClose);
  const [lang, setLang] = useState(() => useUIStore.getState().language);
  // Reports have individual guides; Settings and the Ledger lenses share their screen’s Help button.
  const screenId = activeTab === "reports" ? entry.id : activeTab;
  const screenDoc = findScreenHelpDoc(screenId);
  const specific = articlesForScreen(screenId);
  const specificIds = new Set(specific.map(article => article.id));
  const related = [
    ...specific,
    ...(activeTab === "reports" && screenId !== "reports"
      ? articlesForScreen("reports").filter(article => !specificIds.has(article.id)) : []),
  ];

  return createPortal(
    <div {...dialogProps} className="fixed inset-0 z-[180] bg-black/50 p-3 flex items-center justify-center">
      <div
        lang={lang} dir={lang === "he" ? "rtl" : "ltr"}
        className="w-full max-w-xl max-h-[85dvh] overflow-y-auto p-5 space-y-4 rounded-xl border bg-[var(--panel)] text-[var(--text)]"
      >
        <h2 id={titleId} className="text-xl font-semibold">
          {helpHeaderWords.t('screenHelpHeader.helpFor', { label: lang === "he" ? entry.labelHe : entry.label }, lang)}
        </h2>
        {/* A-201: the screen's own description in Hebrew; the general page summary only when it has none */}
        <p>
          {lang === "he" ? entry.helpHe || screenDoc.summaryHe : entry.help}
        </p>
        <p className="text-sm text-[var(--muted)]">
          {helpHeaderWords.t('screenHelpHeader.relatedMetadataCanBeEdited', undefined, lang)}
        </p>

        {/* Close help MUST stay first interactive element and Open Help & Guide MUST stay last for focus wrap */}
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="min-h-11 px-4 border rounded"
              onClick={onClose}
            >
              {helpHeaderWords.t('screenHelpHeader.closeHelp', undefined, lang)}
            </button>
            <HelpLanguagePicker language={lang} onChange={setLang} />
          </div>

          <ScreenManual doc={screenDoc} screenId={screenId} lang={lang} />
          {/* Trial Balance is a Ledger lens, not a Reports route. Keep the parent Ledger guide too. */}
          {activeTab === "ledger" && <ScreenManual doc={findScreenHelpDoc("trial-balance")} screenId="trial-balance" lang={lang} />}
          {related.length > 0 && <div className="space-y-2 border-t border-[var(--line)] pt-3">
            <h3 className="text-sm font-semibold">{helpHeaderWords.t('screenHelpHeader.relatedHowGuides', undefined, lang)}</h3>
            {related.map(article => <RelatedArticle key={article.id} article={article} lang={lang} />)}
          </div>}

          <div className="pt-1">
            <button
              type="button"
              className="min-h-11 px-4 border rounded"
              onClick={() => {
                onClose();
                useUIStore.getState().goToPage({ tab: "help" });
              }}
            >
              {helpHeaderWords.t('screenHelpHeader.openHelpGuide', undefined, lang)}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function HelpControl({
  entry,
  activeTab,
}: {
  entry: ScreenHelpEntry;
  activeTab: string;
}) {
  const t = useArea(shellWords);
  const label = useUIStore((state) => state.language) === "he" ? entry.labelHe : entry.label;
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="shrink-0 min-h-11 min-w-11 px-3 border rounded-lg text-xs"
        aria-label={t('screenHelpHeader.help', { label })}
        title={t('screenHelpHeader.help', { label })}
        onClick={() => setOpen(true)}
      >
        {t('screenHelpHeader.help2')}
      </button>
      {open && (
        <ScreenHelpDialog
          entry={entry}
          activeTab={activeTab}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export default function ScreenHelpHeader({ activeTab }: { activeTab: string }) {
  const report = useUIStore((state) => state.activeReportTab),
    setting = useUIStore((state) => state.activeSettingsTab),
    intelligence = useUIStore((state) => state.activeIntelChannel);
  const entry = currentScreenHelp(activeTab, report, setting, intelligence);
  return entry ? (
    <HelpControl key={entry.key} entry={entry} activeTab={activeTab} />
  ) : null;
}
