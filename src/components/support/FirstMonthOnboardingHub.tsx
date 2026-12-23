import React, { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Circle, Mail } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import {
  evaluateFirstMonthChecklist,
  type FirstMonthStepId,
  firstMonthManualState,
  saveFirstMonthStep,
} from '../../lib/firstMonthChecklist';
import { runNamedCommand } from '../../lib/commandByName';
import { buildOnboardingEmails, type OnboardingEmailDay } from '../../lib/onboardingEmails';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';

export default function FirstMonthOnboardingHub() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <FirstMonthOnboardingContent key={JSON.stringify([uid, workspaceId])} />;
}

function FirstMonthOnboardingContent() {
  const t = useArea(supportWords);
  const user = useAuthStore(s => s.user);
  const userProfile = useAuthStore(s => s.userProfile);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const goToPage = useUIStore(s => s.goToPage);

  const [language, setLanguage] = useState<'en' | 'he'>('en');
  // #1226: the marks live on the person's own profile, so they come back on a new device; the browser
  // copy is written too, as the offline fallback when the profile has none for this book yet.
  const [manual, setManual] = useState(() => firstMonthManualState(userProfile, user?.uid, currentWorkspaceId));
  const [storageError, setStorageError] = useState(false);
  const [syncError, setSyncError] = useState(false);
  const [selectedDay, setSelectedDay] = useState<OnboardingEmailDay>(1);

  // A generic transaction, tax rate, or reconciliation record does not prove the corresponding
  // milestone was completed. The person marks each step; the loaded browser cache is not evidence.
  const evaluation = useMemo(() => evaluateFirstMonthChecklist({
    hasBankActivity: false, hasOpeningBalance: false, hasIssuedInvoice: false,
    hasReconciledStatement: false, hasTaxSetupOrReturn: false,
  }, manual), [manual]);

  const emails = useMemo(
    () =>
      buildOnboardingEmails({
        ownerName: user?.email?.split('@')[0] || 'Owner',
        workspaceName: currentWorkspace?.name || t('firstMonthOnboardingHub.yourWorkspace'),
        appOrigin: typeof window !== 'undefined' ? window.location.origin : 'https://app.ledgerflow.example',
      }),
    [user?.email, currentWorkspace?.name, t],
  );

  const activeEmail = emails.find(template => template.day === selectedDay) ?? emails[0];

  const handleToggleManual = (stepId: FirstMonthStepId, currentlyManual: boolean) => handleToggleMark(stepId, !currentlyManual);

  /**
   * Returns whether the mark was kept anywhere, so a caller can tell a saved mark from a refused one.
   * Both failures are reported to the person as well: the tick is only honest where a store took it.
   */
  const handleToggleMark = async (stepId: FirstMonthStepId, done: boolean): Promise<boolean> => {
    // The screen shows the mark at once; it is the same self-reported mark either way, never a
    // detection of work in the books.
    setManual(current => ({ ...current, [stepId]: done }));
    let inBrowser = false;
    try {
      saveFirstMonthStep(user?.uid, currentWorkspaceId, stepId, done);
      inBrowser = true;
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
    let onProfile = false;
    if (user?.uid && currentWorkspaceId) {
      try {
        // A guest or a signed-out tab keeps the browser copy only; the command needs a signed-in person.
        await runNamedCommand('user.preferences', { firstMonthProgress: { workspaceId: currentWorkspaceId, steps: { [stepId]: done } } });
        onProfile = true;
        setSyncError(false);
      } catch {
        setSyncError(true);
      }
    }
    // The mark shows only where it was actually kept. Nothing was saved anywhere → take it back, rather
    // than leaving a tick that says a milestone is done when neither store has it.
    if (!inBrowser && !onProfile) setManual(current => { const reverted = { ...current }; if (!done) reverted[stepId] = true; else delete reverted[stepId]; return reverted; });
    return inBrowser || onProfile;
  };

  return (
    <div dir={language === 'he' ? 'rtl' : 'ltr'} className="space-y-6">
      <section
        aria-labelledby="first-month-checklist-heading"
        className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 id="first-month-checklist-heading" className="text-base font-bold text-[var(--text)]">
              {language === 'he' ? 'רשימת 30 הימים הראשונים בעסק' : 'First-Month Checklist'}
            </h3>
            <p className="text-sm text-[var(--muted)] mt-0.5">
              {language === 'he'
                ? `${evaluation.completedCount} מתוך ${evaluation.totalCount} שלבים סומנו כהושלמו`
                : `${evaluation.completedCount} of ${evaluation.totalCount} first-month milestones marked complete`}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden" role="group" aria-label={t('firstMonthOnboardingHub.firstMonthChecklistLanguage')}>
            <button
              type="button"
              onClick={() => setLanguage('en')}
              aria-pressed={language === 'en'}
              className="option-state min-h-11 px-3 text-xs font-medium border border-transparent bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
            >
              {t('accessibilityAndLanguagePanel.english')}
            </button>
            <button
              type="button"
              onClick={() => setLanguage('he')}
              aria-pressed={language === 'he'}
              className="option-state min-h-11 px-3 text-xs font-medium border border-transparent bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
            >
              עברית
            </button>
          </div>
        </div>

        <p className="text-sm text-[var(--muted)]">{language === 'he'
          ? 'סמנו את השלבים בעצמכם לאחר השלמתם. ההתקדמות נשמרת בפרופיל שלכם עבור המשתמש והספרים האלה ומלווה אתכם למכשיר אחר; היא אינה מאומתת אוטומטית.'
          : 'Mark steps yourself after completing them. Progress is saved on your profile for this user and workspace, so it follows you to another device; it is not verified automatically.'}</p>
        {storageError && <p role="alert">{language === 'he' ? 'לא ניתן לשמור את ההתקדמות בדפדפן זה.' : 'Progress could not be saved in this browser.'}</p>}
        {syncError && <p role="alert">{language === 'he' ? 'ההתקדמות לא נשמרה בפרופיל שלכם, ולכן לא תופיע במכשיר אחר. היא נשמרה בדפדפן הזה.' : 'Progress was saved in this browser but not on your profile, so it will not appear on another device.'}</p>}
        <ol className="divide-y divide-[var(--line)]">
          {evaluation.steps.map(step => (
            <li key={step.id} className="py-3.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3 max-w-xl">
                <button
                  type="button"
                  onClick={() => handleToggleManual(step.id, step.manualDone)}
                  aria-label={language === 'he' ? `סימון ${step.titleHe} כהושלם` : `Mark ${step.titleEn} complete`}
                  aria-pressed={step.manualDone}
                  className="option-state min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] shrink-0"
                >
                  {step.done ? (
                    <CheckCircle2 className="w-5 h-5 text-[var(--pos)]" aria-hidden="true" />
                  ) : (
                    <Circle className="w-5 h-5 text-[var(--muted)]" aria-hidden="true" />
                  )}
                </button>
                <div>
                  <div className="font-semibold text-sm text-[var(--text)]">
                    {language === 'he' ? step.titleHe : step.titleEn}
                  </div>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    {language === 'he' ? step.summaryHe : step.summaryEn}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => goToPage({ tab: step.target.tab, ...(step.target.sub ? { sub: step.target.sub } : {}) })}
                className="btn-tonal min-h-11 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
              >
                {language === 'he' ? step.actionLabelHe : step.actionLabelEn}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      </section>

      <section
        aria-labelledby="onboarding-emails-heading"
        className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="onboarding-emails-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Mail className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
              {language === 'he'
                ? 'תצוגה מקדימה: הודעות היכרות ליום 1, יום 3 ויום 7'
                : 'Owner Onboarding Email Templates (Day 1 · Day 3 · Day 7)'}
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {language === 'he'
                ? 'תצוגה מקדימה בלבד. הודעות אינן מתוזמנות או נשלחות ממסך זה.'
                : 'Preview only. Emails are not scheduled or sent from this screen.'}
            </p>
          </div>
          <div className="flex gap-1.5" role="group" aria-label={t('firstMonthOnboardingHub.onboardingEmailDay')}>
            {([1, 3, 7] as const).map(day => (
              <button
                key={day}
                type="button"
                onClick={() => setSelectedDay(day)}
                aria-pressed={selectedDay === day}
                className="option-state min-h-11 px-3 rounded-lg text-xs font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
              >
                {language === 'he' ? `יום ${day}` : `Day ${day}`}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-xs">
          <div className="font-semibold text-sm text-[var(--text)]">
            {language === 'he' ? activeEmail.subjectHe : activeEmail.subjectEn}
          </div>
          <pre className="whitespace-pre-wrap font-sans text-xs text-[var(--text)] leading-relaxed pt-2 border-t border-[var(--line)]">
            {language === 'he' ? activeEmail.plainTextHe : activeEmail.plainTextEn}
          </pre>
        </div>
      </section>
    </div>
  );
}
