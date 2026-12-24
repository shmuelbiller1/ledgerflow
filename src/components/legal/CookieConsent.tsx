import React, { useState, useSyncExternalStore } from 'react';
import { Cookie, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

import { BRAND_NAME } from '../../config/brand';
import { getCookieConsent, setCookieConsent, subscribeCookieConsent, type CookieConsentChoice } from '../../lib/cookieConsent';
import { startupWords } from '../../locales/areas/startup';
import { useArea } from '../../locales/useArea';

interface CookieConsentProps {
  onOpenPrivacyPolicy?: () => void;
}

export default function CookieConsent({ onOpenPrivacyPolicy }: CookieConsentProps) {
  const t = useArea(startupWords);
  const choice = useSyncExternalStore(subscribeCookieConsent, getCookieConsent, () => null);
  const [showStorageNotice, setShowStorageNotice] = useState(false);

  const handleAccept = (type: CookieConsentChoice) => {
    setShowStorageNotice(!setCookieConsent(type) && type === 'all');
  };

  if (choice !== null && !showStorageNotice) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: 50 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 50 }}
        role="region"
        aria-labelledby="cookie-notice-title"
        className="fixed bottom-4 right-4 left-4 md:left-auto md:max-w-md z-50 bg-[var(--panel)] border border-[var(--line)] text-[var(--text)] p-5 rounded-2xl shadow-2xl backdrop-blur-md"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-[var(--brass-soft)] text-[var(--brass-text)] rounded-lg">
              <Cookie size={18} />
            </div>
            <h2 id="cookie-notice-title" className="text-sm font-bold text-[var(--text)]">{t('cookieConsent.cookiePrivacyNotice')}</h2>
          </div>
          <button
            type="button"
            onClick={() => handleAccept('essential')}
            className="min-w-11 min-h-11 inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] rounded-md transition-colors"
            aria-label={t('cookieConsent.dismissCookieBanner')}
          >
            <X size={16} />
          </button>
        </div>

        <p className="text-xs text-[var(--muted)] leading-relaxed mb-4">
          {t('cookieConsent.usesEssentialStorageKeepYou', { product: BRAND_NAME })}{' '}
          {onOpenPrivacyPolicy && (
            <button
              type="button"
              onClick={onOpenPrivacyPolicy}
              className="min-h-11 text-[var(--brass-text)] hover:underline font-semibold"
            >
              {t('cookieConsent.readPrivacyPolicy')}
            </button>
          )}
        </p>

        {showStorageNotice && <p role="alert" className="mb-3 text-xs">{t('cookieConsent.yourBrowserCouldntSaveChoice')}</p>}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleAccept('all')}
            className="min-h-11 flex-1 py-2 px-3 bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)] text-xs font-bold rounded-lg transition-colors cursor-pointer"
          >
            {t('cookieConsent.acceptAll')}
          </button>
          <button
            type="button"
            onClick={() => handleAccept('essential')}
            className="min-h-11 flex-1 py-2 px-3 bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--line)] text-[var(--text)] text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            {t('cookieConsent.essentialOnly')}
          </button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
