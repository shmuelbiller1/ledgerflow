import React, { useState, useEffect, useRef } from 'react';
import { WifiOff, Loader2, CheckCircle2 } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { settingsWords } from '../../locales/areas/settings';
import { useArea } from '../../locales/useArea';

export const ConnectionBanner: React.FC = () => {
  const t = useArea(settingsWords);
  const isOnline = useUIStore(s => s.isOnline);
  const isSyncing = useUIStore(s => s.isSyncing);
  const [showReconnected, setShowReconnected] = useState(false);
  const wasOfflineRef = useRef(false);

  // Going offline clears any confirmation during render, not in an effect: a synchronous setState
  // in an effect body cascades renders for a value that is already derivable from `isOnline`.
  if (!isOnline && showReconnected) setShowReconnected(false);

  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
    } else if (wasOfflineRef.current) {
      // Transitioned from offline to online: confirm straight away (deferring it by a tick hid the
      // confirmation whenever the store change came from outside an act() scope), then let it lapse.
      wasOfflineRef.current = false;
      setShowReconnected(true);
      const timer = setTimeout(() => {
        setShowReconnected(false);
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [isOnline]);

  if (!isOnline) {
    return (
      <div 
        id="connection-banner-offline"
        role="alert" 
        className="bg-[var(--warn)]/15 border-b border-[var(--warn-line)]/30 text-[var(--warn)] px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium tracking-wide animate-in fade-in duration-200"
      >
        <WifiOff className="w-3.5 h-3.5 text-[var(--warn)] shrink-0" aria-hidden="true" />
        <span>{t('connectionBanner.workingOfflineChangesCantBe')}</span>
        <a href="/status" className="underline font-semibold ml-1">
          {t('connectionBanner.systemStatus')}
        </a>
      </div>
    );
  }

  if (isSyncing) {
    return (
      <div 
        id="connection-banner-syncing"
        role="status" 
        className="bg-[var(--brass)]/10 border-b border-[var(--brass-line)]/25 text-[var(--brass-text)] px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium tracking-wide animate-in fade-in duration-150"
      >
        <Loader2 className="w-3.5 h-3.5 text-[var(--brass-text)] animate-spin shrink-0" />
        <span>{t('connectionBanner.savingChangesCloud')}</span>
      </div>
    );
  }

  if (showReconnected) {
    return (
      <div 
        id="connection-banner-reconnected"
        role="status" 
        className="bg-[var(--pos)]/15 border-b border-[var(--pos)]/30/30 text-[var(--pos)] px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium tracking-wide animate-in fade-in duration-200"
      >
        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--pos)] shrink-0" />
        <span>{t('connectionBanner.allChangesSaved')}</span>
      </div>
    );
  }

  return null;
};

export default ConnectionBanner;
