import { useDialog } from '../../hooks/useDialog';
import React, { useState } from 'react';
import { X, ShieldCheck, FileText, Lock } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

import { BRAND_NAME } from '../../config/brand';
import { POLICY_UPDATED_LABEL, POLICY_VERSION } from '../../lib/legal/policy';
import { legalWords } from '../../locales/areas/legal';
import { useArea } from '../../locales/useArea';

interface LegalSection { title: string; body: string[] }

const TERMS: LegalSection[] = [
  { get title() { return legalWords.t('legalModal.1What'); }, get body() { return [
    legalWords.t('legalModal.accountingSoftwarePrivateBetaThese', { product: BRAND_NAME }),
  ]; } },
  { get title() { return legalWords.t('legalModal.2Beta'); }, get body() { return [
    legalWords.t('legalModal.stillBeingBuiltFeaturesChange', { product: BRAND_NAME }),
    legalWords.t('legalModal.keepYourOriginalRecordsReceipts'),
    legalWords.t('legalModal.notTaxAdviserAccountantAuditor', { product: BRAND_NAME }),
  ]; } },
  { get title() { return legalWords.t('legalModal.3YourDataYours'); }, get body() { return [
    legalWords.t('legalModal.youOwnEverythingYouPut'),
    legalWords.t('legalModal.weUseYourDataOnly'),
  ]; } },
  { get title() { return legalWords.t('legalModal.4FloAiAssistant'); }, get body() { return [
    legalWords.t('legalModal.floReadsYourBooksAnswer'),
    legalWords.t('legalModal.aiAnswersCanBeWrong'),
  ]; } },
  { get title() { return legalWords.t('legalModal.5PlansCreditsPayments'); }, get body() { return [
    legalWords.t('legalModal.freePlanCostsNothingPaid'),
    legalWords.t('legalModal.pricesPlanLimitsCanChange'),
  ]; } },
  { get title() { return legalWords.t('legalModal.6UsingFairly'); }, get body() { return [
    legalWords.t('legalModal.keepYourPasswordDevicesSafe'),
  ]; } },
  { get title() { return legalWords.t('legalModal.7Ending'); }, get body() { return [
    legalWords.t('legalModal.youCanStopAnyTime'),
  ]; } },
  { get title() { return legalWords.t('legalModal.8Liability'); }, get body() { return [
    legalWords.t('legalModal.asFarAsLawAllows', { product: BRAND_NAME }),
  ]; } },
  { get title() { return legalWords.t('legalModal.9Changes'); }, get body() { return [
    legalWords.t('legalModal.whenTheseTermsPrivacyPolicy'),
  ]; } },
];

const PRIVACY: LegalSection[] = [
  { get title() { return legalWords.t('legalModal.1Short'); }, get body() { return [
    legalWords.t('legalModal.weCollectWhatWeNeed'),
  ]; } },
  { get title() { return legalWords.t('legalModal.2WhatWeCollect'); }, get body() { return [
    legalWords.t('legalModal.accountDetailsYourEmailName'),
    legalWords.t('legalModal.yourBooksEverythingYouEnter'),
    legalWords.t('legalModal.usageTechnicalDataSignTimes'),
    legalWords.t('legalModal.optionalCrashReportsWhichYou'),
  ]; } },
  { get title() { return legalWords.t('legalModal.3WhyWeUse'); }, get body() { return [
    legalWords.t('legalModal.runServiceShowYourReports'),
    legalWords.t('legalModal.keepSafeDetectAbuseInvestigate'),
    legalWords.t('legalModal.fixImproveAsDescribedSection'),
  ]; } },
  { get title() { return legalWords.t('legalModal.4FloOtherAiFeatures'); }, get body() { return [
    legalWords.t('legalModal.whenYouAskFloQuestion'),
    legalWords.t('legalModal.everyFloAnswerWeKeep'),
    legalWords.t('legalModal.floChatsKept365Days'),
  ]; } },
  { get title() { return legalWords.t('legalModal.5HelpingUsImproveFlo'); }, get body() { return [
    legalWords.t('legalModal.feedbackYouCanRateAny'),
    legalWords.t('legalModal.cleanedDiagnosticsFreePlanWhen'),
    legalWords.t('legalModal.paidPlansHappensOnlyWhen'),
    legalWords.t('legalModal.ifCleaningFailsNothingBut'),
  ]; } },
  { get title() { return legalWords.t('legalModal.6WhoElseHandlesYour'); }, get body() { return [
    legalWords.t('legalModal.weUseSmallNumberService'),
    legalWords.t('legalModal.weShareDataOthersOnly'),
  ]; } },
  { get title() { return legalWords.t('legalModal.7WhoOurSideCan'); }, get body() { return [
    legalWords.t('legalModal.yourDataProtectedSignWorkspace'),
  ]; } },
  { get title() { return legalWords.t('legalModal.8HowLongWeKeep'); }, get body() { return [
    legalWords.t('legalModal.yourBooksAccountUntilYou'),
    legalWords.t('legalModal.floUsageNumbers90Days'),
    legalWords.t('legalModal.backupsOverwrittenTheirNormalSchedule'),
  ]; } },
  { get title() { return legalWords.t('legalModal.9YourChoicesRights'); }, get body() { return [
    legalWords.t('legalModal.youCanSeeCorrectExport'),
    legalWords.t('legalModal.dependingWhereYouLiveExample'),
  ]; } },
  { get title() { return legalWords.t('legalModal.10Cookies'); }, get body() { return [
    legalWords.t('legalModal.weUseCookiesSimilarStorage'),
  ]; } },
  { get title() { return legalWords.t('legalModal.11Children'); }, get body() { return [
    legalWords.t('legalModal.adultsRunningBusinessTheirOwn', { product: BRAND_NAME }),
  ]; } },
  { get title() { return legalWords.t('legalModal.12ChangesContact'); }, get body() { return [
    legalWords.t('legalModal.ifPolicyChangesWayMatters'),
  ]; } },
];
interface LegalModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'terms' | 'privacy';
}

export default function LegalModal({ isOpen, onClose, initialTab = 'terms' }: LegalModalProps) {
  const t = useArea(legalWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const [activeTab, setActiveTab] = useState<'terms' | 'privacy'>(initialTab);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div {...overlayDialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          className="bg-[var(--panel)] border border-[var(--line)] rounded-xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[85vh]"
        >
          {/* Header */}
          <div className="flex items-center justify-between p-6 border-b border-[var(--line)] bg-[var(--surface)]/50">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-[var(--brass-soft)] text-[var(--brass-text)] rounded-xl">
                {activeTab === 'privacy' ? <ShieldCheck size={20} /> : <FileText size={20} />}
              </div>
              <div>
                <h2 id={overlayTitleId} className="text-lg font-bold text-[var(--text)]">
                  {activeTab === 'privacy' ? t('legalModal.privacyPolicy') : t('legalModal.termsService')}
                </h2>
                <p className="text-xs text-[var(--muted)] font-medium">{t('legalModal.writtenPlainWordsQuestionsUse')}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              aria-label={t('legalModal.closeModal')}
            >
              <X size={18} />
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="flex border-b border-[var(--line)] bg-[var(--surface)]/30 px-6 gap-6 text-sm font-semibold text-[var(--muted)]">
            <button
              onClick={() => setActiveTab('terms')}
              className={`py-3 border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'terms'
                  ? 'border-[var(--brass)] text-[var(--brass-text)] font-bold'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <FileText size={16} />
              {t('legalModal.termsService')}
            </button>
            <button
              onClick={() => setActiveTab('privacy')}
              className={`py-3 border-b-2 transition-all flex items-center gap-2 ${
                activeTab === 'privacy'
                  ? 'border-[var(--brass)] text-[var(--brass-text)] font-bold'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <ShieldCheck size={16} />
              {t('legalModal.privacyPolicy')}
            </button>
          </div>

          {/* Content Body */}
          <div className="p-6 overflow-y-auto space-y-6 text-sm text-[var(--muted)] leading-relaxed font-sans" role="region" aria-labelledby={overlayTitleId} tabIndex={0}>
            <p className="text-xs text-[var(--muted)]">{t('legalModal.lastUpdatedVersion', { policyUpdatedLabel: POLICY_UPDATED_LABEL, policyVersion: POLICY_VERSION })}</p>
            {(activeTab === 'terms' ? TERMS : PRIVACY).map(section => (
              <section key={section.title}>
                <h3 className="text-base font-bold text-[var(--text)] mb-2">{section.title}</h3>
                {section.body.map((line, i) => <p key={line} className={i ? "mt-2" : undefined}>{line}</p>)}
              </section>
            ))}
          </div>

          {/* Footer */}
          <div className="p-4 bg-[var(--surface)] border-t border-[var(--line)] flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-[var(--muted)] font-medium">
              <Lock size={12} />
              <span>{t('legalModal.version', { policyVersion: POLICY_VERSION })}</span>
            </div>
            <button
              onClick={onClose}
              className="dialog-close px-5 py-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] hover:brightness-95 rounded-xl font-bold text-xs transition-colors"
              aria-label={t('legalModal.close')}>
              {t('legalModal.close')}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
