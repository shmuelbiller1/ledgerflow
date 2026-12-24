import React from 'react';
import { motion } from 'motion/react';
import { SYSTEM_GLOSSARY } from '../../config/systemGlossary';
import { startupWords } from '../../locales/areas/startup';
import { useArea } from '../../locales/useArea';

/**
 * Transient loading screen shown while the app initializes. The page uses --surface, so the
 * loading dots and status line keep a readable foreground/background pair in both themes.
 */
export function InitializationScreen({ language }: { language: string }) {
  const t = useArea(startupWords);
  return (
    <div data-testid="initialization-screen" className="h-screen w-full flex flex-col items-center justify-center bg-[var(--surface)] overflow-hidden relative font-sans">
      <div className="paper-texture" />
      <div className="absolute inset-0 technical-grid opacity-[0.03] pointer-events-none" />
      <div className="relative flex flex-col items-center gap-6">
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="flex items-center gap-3 mb-2"
        >
          <div className="w-10 h-10 rounded-xl bg-[var(--panel)] border border-[var(--line)] flex items-center justify-center text-[var(--text)] font-black text-sm shadow-md">{t('initializationScreen.lf')}</div>
          <span className="text-xl font-black text-[var(--text)] tracking-tighter">
            {SYSTEM_GLOSSARY.appName[language] || SYSTEM_GLOSSARY.appName['en']}
          </span>
        </motion.div>
        <div className="flex gap-1.5 items-center justify-center h-8" aria-hidden="true">
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--text)] animate-bounce" style={{ animationDelay: '0ms' }} />
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--text)] animate-bounce" style={{ animationDelay: '150ms' }} />
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--text)] animate-bounce" style={{ animationDelay: '300ms' }} />
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--text)] animate-bounce" style={{ animationDelay: '450ms' }} />
        </div>
        <p role="status" className="text-xs font-black text-[var(--muted)] tracking-widest truncate uppercase mt-2">
          {SYSTEM_GLOSSARY.connectingSecureVault[language] || SYSTEM_GLOSSARY.connectingSecureVault['en']}
        </p>
      </div>
    </div>
  );
}
