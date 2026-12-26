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
            className="btn-quiet btn-icon"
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
              className="link-affordance inline-flex min-h-11 items-center font-semibold"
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
            className="btn-primary flex-1"
          >
            {t('cookieConsent.acceptAll')}
          </button>
          <button
            type="button"
            onClick={() => handleAccept('essential')}
            className="btn-tonal flex-1"
          >
            {t('cookieConsent.essentialOnly')}
          </button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
