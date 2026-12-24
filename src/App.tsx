import { directionOf } from './lib/i18n/uiLanguage';
import TestEnvironmentBanner from './components/support/TestEnvironmentBanner';
import { runCommand, ServerCommandError } from './lib/runCommand';
import { useState, useEffect, useMemo, useCallback, useRef, useTransition, Suspense } from 'react';
import { screenLazy as lazy } from './lib/screenLazy';
import { usePerformanceTrace } from './hooks/usePerformanceTrace';
import { auth } from './firebase';
import { onAuthStateChanged, onSecondFactorRequired, onPasswordRecovery, setNewPassword, verifySecondFactor, signOut, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, signInWithPasskey, passkeysOff, createUserWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification, recordPolicyAcceptance } from './lib/db/auth';
import { hasAcceptedCurrentPolicy } from './lib/legal/policy';
import { PolicyAcceptanceScreen } from './components/legal/PolicyAcceptanceScreen';
import { CONNECT_PATH, forgetConnectLink, onKeptLink, rememberConnectLink, safeConnectLink, takeConnectLink } from './lib/pendingConnect';
import { Toaster, toast } from 'sonner';
import { motion } from 'motion/react';

// Stores & Hooks
import { useAuthStore } from './stores/useAuthStore';
import { useCurrentRole } from './hooks/useCurrentRole';
import { useLedgerStore } from './stores/useLedgerStore';
import { useUIStore } from './stores/useUIStore';
import type { AppTab } from './types';
import { errorMessage } from './lib/errorRemedies';
import { shortcutKeyMap } from './config/shortcuts';
import { currentPage, MAX_PINNED } from './lib/pinnedPages';
import { useLedgerData } from './hooks/useLedgerData';
import { useReportPreferencesSync } from './hooks/useReportPreferencesSync';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { goToListSearch } from './lib/listSearch';
import { useVisibilityPolling } from './hooks/useVisibilityPolling';
import { useBillingStore } from './modules/billing/BillingService';
import { applyUiLanguage } from './lib/i18n/uiLanguage';

// Core Architectural Imports
import { AuthScreen } from './core/auth/AuthScreen';
import { InitializationScreen } from './core/auth/InitializationScreen';
import { redeemRecoveryCode } from './core/auth/recoveryCode';
import { useTwoStepSetup } from './core/auth/twoStepSetup';
import { FallbackBoundary } from './components/FallbackBoundary';
import CookieConsent from './components/legal/CookieConsent';
import { canOpenShortcutHelp } from './lib/shortcutOverlay';
import { createRetryableLazy } from './lib/lazyWithRetry';
import { LazyOverlayBoundary } from './components/ui/LazyOverlayBoundary';
import { startupWords } from './locales/areas/startup';
import { useArea } from './locales/useArea';

const loadRootLayout = () => import('./core/layout/RootLayout').then(m => ({ default: m.RootLayout }));
const RootLayout = lazy(loadRootLayout);
const loadFeedbackWidget = () =>
  import('./components/support/FeedbackWidget').then(m => ({ default: m.default as React.ComponentType }));
const loadLedgerAutoAuditor = () =>
  import('./components/forensics/LedgerAutoAuditor').then(m => ({ default: m.LedgerAutoAuditor as React.ComponentType }));

/**
 * Loads a background widget dynamically without Suspense error escalation, retrying
 * on reconnect or explicit Retry action and optionally replaying queued window events.
 */
function ResilientBackgroundMount({
  load,
  warnOnFailure = false,
  replayEventName,
}: {
  load: () => Promise<{ default: React.ComponentType }>;
  warnOnFailure?: boolean;
  replayEventName?: string;
}) {
  const [Loaded, setLoaded] = useState<React.ComponentType | null>(null);
  const replayPendingRef = useRef(false);

  useEffect(() => {
    let active = true;
    let isLoaded = false;
    let pendingClick = false;
    const retry = () => {
      if (isLoaded) return;
      load()
        .then((mod) => {
          if (!active) return;
          isLoaded = true;
          if (warnOnFailure) toast.dismiss('ledger-auditor-load-warning');
          if (pendingClick) {
            pendingClick = false;
            replayPendingRef.current = true;
          }
          setLoaded(() => mod.default);
        })
        .catch(() => {
          if (!active) return;
          if (pendingClick) {
            toast.error(startupWords.t('app.feedbackFormCouldNotLoad'), {
              id: 'feedback-widget-load-warning',
              description: startupWords.t('app.checkYourConnectionRetryLoading'),
              action: {
                label: startupWords.t('lazyOverlayBoundary.retry'),
                onClick: () => retry(),
              },
            });
          }
          if (!warnOnFailure) return;
          toast.warning(startupWords.t('app.automaticLedgerChecksCouldNot'), {
            id: 'ledger-auditor-load-warning',
            description: startupWords.t('app.checkYourConnectionRetryLoading2'),
            action: {
              label: startupWords.t('lazyOverlayBoundary.retry'),
              onClick: () => retry(),
            },
          });
        });
    };

    const onEarlyEvent = () => {
      if (isLoaded) return;
      pendingClick = true;
      retry();
    };

    if (replayEventName) {
      window.addEventListener(replayEventName, onEarlyEvent);
    }
    retry();
    window.addEventListener('online', retry);
    return () => {
      active = false;
      if (replayEventName) {
        window.removeEventListener(replayEventName, onEarlyEvent);
      }
      window.removeEventListener('online', retry);
    };
  }, [load, warnOnFailure, replayEventName]);

  useEffect(() => {
    if (!Loaded || !replayPendingRef.current || !replayEventName) return;
    replayPendingRef.current = false;
    toast.dismiss('feedback-widget-load-warning');
    window.dispatchEvent(new window.Event(replayEventName));
  }, [Loaded, replayEventName]);

  return Loaded ? <Loaded /> : null;
}
const PublicInvoicePage = lazy(() => import('./components/sales/PublicInvoicePage'));
const PublicEstimatePage = lazy(() => import('./components/sales/PublicEstimatePage'));
const CustomerPortalPage = lazy(() => import('./components/sales/CustomerPortalPage'));
const OAuthAuthorizePage = lazy(() => import('./components/OAuthAuthorizePage'));
const StatusPage = lazy(() => import('./components/system/StatusPage'));
// D-25: the shared UI pieces in light and dark, development builds only (the production build drops this import)
const ComponentGallery = import.meta.env.DEV ? lazy(() => import('./components/dev/ComponentGallery')) : null;
const NotConfiguredPage = lazy(() => import('./components/system/NotConfiguredPage'));
const FreeInvoiceMaker = lazy(() => import('./components/public/FreeInvoiceMaker'));
const TwoStepSetupScreen = lazy(() => import('./core/auth/TwoStepSetupScreen'));
const NewPasswordScreen = lazy(() => import('./core/auth/NewPasswordScreen'));
const SecondFactorScreen = lazy(() =>
  import('./core/auth/SecondFactorScreen').then(m => ({ default: m.SecondFactorScreen })),
);
const LegalModal = createRetryableLazy(() => import('./components/legal/LegalModal'));


/** Root application component coordinating authentication, public capability routes, and workspace shell. */
export default function App() {
  const t = useArea(startupWords);
  const [isPending, startTransition] = useTransition();
  usePerformanceTrace("App");

  const [isInitializing, setIsInitializing] = useState(true);
  // F-29: a server started without a required setting says so once, here, instead of every screen failing
  const [missingSettings, setMissingSettings] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    // a public route: no sign-in token; a 503 carries the names of the missing settings
    runCommand({ path: '/api/health', token: null }).catch((error: unknown) => {
      const missing = error instanceof ServerCommandError && error.status === 503 ? (error.body as { missing?: unknown } | undefined)?.missing : undefined;
      if (!cancelled && Array.isArray(missing)) setMissingSettings(missing.filter((m): m is string => typeof m === 'string'));
    });
    return () => { cancelled = true; };
  }, []);
  const [pendingSecondFactor, setPendingSecondFactor] = useState<string | null>(null);
  const [isLegalModalOpen, setIsLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState<'terms' | 'privacy'>('privacy');
  const user = useAuthStore(state => state.user);
  const setUser = useAuthStore(state => state.setUser);
  const canCreateRecords = useCurrentRole() !== 'viewer';

  
  const language = useUIStore(state => state.language);
  const speedDials = useUIStore(state => state.speedDials);
  const theme = useUIStore(state => state.theme);
  const fontSizeScale = useUIStore(state => state.fontSizeScale);
  const fontFamily = useUIStore(state => state.fontFamily);
  const accentColor = useUIStore(state => state.accentColor);
  const highContrast = useUIStore(state => state.highContrast);
  const rowDensity = useUIStore(state => state.rowDensity);
  const reduceMotion = useUIStore(state => state.reduceMotion);

  // Dynamic Appearance & Accessibility Effect
  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    
    if (theme === 'system') {
      const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      root.classList.add(systemTheme);
    } else {
      root.classList.add(theme);
    }

    // Apply Text Sizing Scale
    root.style.fontSize = `${fontSizeScale}%`;

    // Apply Font Family
    const fontMap: Record<string, string> = {
      system: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      inter: '"Inter", ui-sans-serif, system-ui, sans-serif',
      jakarta: '"Plus Jakarta Sans", "Inter", sans-serif',
      serif: '"Playfair Display", Georgia, serif',
      mono: '"JetBrains Mono", SFMono-Regular, monospace'
    };
    root.style.setProperty('--font-sans', fontMap[fontFamily] || fontMap.system);

    // Accent colour, darker in the light theme so text in it stays readable (E-27: 4.5:1 or more)
    const resolvedTheme = theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : theme;
    // Accent palette data (user preference): each pair must keep 4.5:1 or more for text on --brass.
    const accentMap: Record<string, { dark: string; light: string }> = {
      emerald: { dark: '#D6A852', light: '#7A550E' },
      indigo: { dark: '#818CF8', light: '#4F46E5' },
      amber: { dark: '#F59E0B', light: '#96490A' },
      teal: { dark: '#2DD4BF', light: '#0D6B64' },
      violet: { dark: '#C084FC', light: '#7E22CE' },
      rose: { dark: '#FB7185', light: '#BE123C' },
      slate: { dark: '#94A3B8', light: '#475569' }
    };
    const brass = (accentMap[accentColor] || accentMap.emerald)[resolvedTheme === 'light' ? 'light' : 'dark'];
    const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(brass.slice(i, i + 2), 16));
    root.style.setProperty('--brass', brass);
    root.style.setProperty('--brass-soft', `rgba(${r}, ${g}, ${b}, ${resolvedTheme === 'light' ? 0.1 : 0.14})`);
    root.style.setProperty('--brass-line', `rgba(${r}, ${g}, ${b}, ${resolvedTheme === 'light' ? 0.35 : 0.4})`);

    // High Contrast & Row Density
    if (highContrast) {
      root.classList.add('high-contrast');
    } else {
      root.classList.remove('high-contrast');
    }

    if (reduceMotion) {
      root.classList.add('reduce-motion');
    } else {
      root.classList.remove('reduce-motion');
    }

    root.setAttribute('data-density', rowDensity);
  }, [theme, fontSizeScale, fontFamily, accentColor, highContrast, rowDensity, reduceMotion]);
  const isQuietMode = useUIStore(state => state.isQuietMode);

  useEffect(() => {
    applyUiLanguage(language, document.documentElement);
  }, [language]);
  const setActiveTabStore = useUIStore(state => state.setActiveTab);
  const navigateToolStore = useUIStore(state => state.navigateTool);
  const isCommandPaletteOpen = useUIStore(state => state.isCommandPaletteOpen);
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen);
  const isQuickEntryOpen = useUIStore(state => state.isQuickEntryOpen);
  const setQuickEntryOpen = useUIStore(state => state.setQuickEntryOpen);
  const setImporterOpen = useUIStore(state => state.setImporterOpen);
  const isDiagnosticConsoleOpen = useUIStore(state => state.isDiagnosticConsoleOpen);
  const setDiagnosticConsoleOpen = useUIStore(state => state.setDiagnosticConsoleOpen);
  const isShortcutOverlayOpen = useUIStore(state => state.isShortcutOverlayOpen);
  const setShortcutOverlayOpen = useUIStore(state => state.setShortcutOverlayOpen);
  const isArchitectureOpen = useUIStore(state => state.isArchitectureOpen);
  const setArchitectureOpen = useUIStore(state => state.setArchitectureOpen);
  const toggleFocusMode = useUIStore(state => state.toggleFocusMode);

  // High-Performance Data Ingress
  useLedgerData();
  useReportPreferencesSync(); // D-47: personal recent reports and pins for this user/workspace

  const openExportDialog = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('exportDialog', '1');
    window.history.replaceState(null, '', url);
    useUIStore.getState().goToPage({ tab: 'settings', sub: 'export' });
    window.dispatchEvent(new Event('ledgerflow:open-export'));
  }, []);
  
  const isGuest = useAuthStore(state => state.isGuest);
  const setIsGuest = useAuthStore(state => state.setIsGuest);
  const currentPathname = window.location.pathname;
  const isStandalonePublicRoute =
    currentPathname === '/status' ||
    currentPathname.startsWith('/c/') ||
    currentPathname.startsWith('/e/') ||
    currentPathname.startsWith('/i/');

  // Language & Direction Control & Sizing Core
  useEffect(() => {
    if (!isStandalonePublicRoute) {
      void useBillingStore.getState().fetchSystemCaps();
    }

    const handleResize = () => {
      if (window.innerWidth < 1024) {
        useUIStore.setState({ isSidebarOpen: false });
      } else {
        useUIStore.setState({ isSidebarOpen: true });
      }
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [isStandalonePublicRoute]);

  useVisibilityPolling(
    () => useBillingStore.getState().fetchSystemCaps(),
    user || isGuest ? 300_000 : 60_000,
    { enabled: !isStandalonePublicRoute && (!isInitializing || Boolean(user || isGuest)) },
  );

  const navigateTool = useCallback((tab: string) => {
    startTransition(() => {
        navigateToolStore(tab);
    });
  }, [navigateToolStore]);

  const setActiveTab = useCallback((tab: AppTab) => {
    startTransition(() => {
        setActiveTabStore(tab);
    });
  }, [setActiveTabStore]);

  useEffect(() => {
    return onAuthStateChanged(auth, (authUser) => {
      setUser(authUser);
      setIsInitializing(false);
    });
  }, [setUser]);

  useEffect(() => onSecondFactorRequired(auth, setPendingSecondFactor), []);
  // Y-31: arrived from a password-reset link; a new password is chosen first
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  useEffect(() => onPasswordRecovery(auth, setPasswordRecovery), []);

  // Operational Keyboard Shortcuts
const shortcutMap = useMemo(() => {
    // one list for the keys and the "Keyboard shortcuts" card (src/config/shortcuts.ts)
    // Creation never interrupts another form or dialog. Field typing is protected by the hook.
    const createRecord = (type: import('./lib/recordLinks').NewRecordType) => {
      if (!canCreateRecords || document.querySelector('[aria-modal="true"]')) return;
      useUIStore.getState().openNewRecord(type);
    };
    const base = shortcutKeyMap({
      newInvoice: () => createRecord('invoice'),
      newBill: () => createRecord('bill'),
      newJournalEntry: () => createRecord('journalEntry'),
      palette: () => setCommandPaletteOpen(!isCommandPaletteOpen),
      // a screen without a search box of its own opens the search for everything
      listSearch: () => { if (!document.querySelector('[aria-modal="true"]') && !goToListSearch()) setCommandPaletteOpen(true); },
      quickEntry: () => setQuickEntryOpen(!isQuickEntryOpen),
      overview: () => setActiveTab('dashboard'),
      transactions: () => setActiveTab('transactions'),
      ledger: () => setActiveTab('ledger'),
      reports: () => setActiveTab('reports'),
      export: () => openExportDialog(),
      import: () => setImporterOpen(true),
      theme: () => useUIStore.getState().setTheme(useUIStore.getState().theme === 'dark' ? 'light' : 'dark'),
      focus: () => toggleFocusMode(),
      diagnostics: () => setDiagnosticConsoleOpen(!isDiagnosticConsoleOpen),
      architecture: () => setArchitectureOpen(!isArchitectureOpen),
      // The help is a dialog too. Opening it over another dialog would put it behind that dialog's
      // overlay (the Saved Views manager sits at z-[200], the help at z-[100]) and trap the keyboard
      // in something the person cannot see, so a dialog that is open keeps the `?` key.
      shortcuts: () => {
        const modalOpen = Boolean(document.querySelector('[aria-modal="true"]'));
        if (!canOpenShortcutHelp({ isOpen: isShortcutOverlayOpen, modalOpen })) return;
        setShortcutOverlayOpen(!isShortcutOverlayOpen);
      },
      pinPage: () => { const ui = useUIStore.getState(); ui.togglePinnedPage(currentPage(ui)); },
    });
    for (let n = 1; n <= MAX_PINNED; n++) {
      base[`alt+${n}`] = () => { const ui = useUIStore.getState(); const page = ui.pinnedPages[n - 1]; if (page) ui.goToPage(page); };
    }
    Object.entries(speedDials || {}).forEach(([key, tabId]) => {
      base[`alt+${key.toLowerCase()}`] = () => navigateTool(tabId);
    });
    return base;
  }, [
    isCommandPaletteOpen, isQuickEntryOpen, isDiagnosticConsoleOpen,
    isShortcutOverlayOpen, isArchitectureOpen, speedDials, navigateTool, canCreateRecords,
    openExportDialog, setActiveTab, setArchitectureOpen, setCommandPaletteOpen,
    setDiagnosticConsoleOpen, setImporterOpen, setQuickEntryOpen,
    setShortcutOverlayOpen, toggleFocusMode
  ]);
  
  useKeyboardShortcuts(shortcutMap);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        useLedgerStore.getState().recomputeBalances();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  useEffect(() => {
    const path = window.location.pathname;
    const isPublicOnlyPath = path === '/status' || path === '/make-invoice' || /^\/(?:c|e|i)\/[^/]+\/?$/.test(path);
    if (!isPublicOnlyPath && (user || isGuest || path.startsWith('/invite/'))) {
      void loadRootLayout().catch((err) => { console.warn('[App] RootLayout preload deferred:', err); });
    }
  }, [user, isGuest]);
  // Google and Microsoft sign-in come back to the front page: go on to the link the person had opened
  useEffect(() => {
    if (isInitializing) return;
    if (!user) { rememberConnectLink(); return; }
    if (onKeptLink()) { forgetConnectLink(); return; }
    const link = window.location.pathname === '/' ? takeConnectLink() : null;
    const target = link ? safeConnectLink(link) : null;
    if (target) {
      const destination = new URL(target, window.location.origin);
      if (destination.origin === window.location.origin) window.location.replace(`${destination.pathname}${destination.search}${destination.hash}`);
    }
  }, [user, isInitializing]);
  // Y-30: a workspace this person is in may require two-step login this session has not passed
  const twoStep = useTwoStepSetup(user?.uid ?? null, !user || user.isAnonymous || isGuest || Boolean(pendingSecondFactor));
  // The account must have accepted the current Terms and Privacy Policy (src/lib/legal/policy.ts).
  // Every account loaded from sign-in carries `policyAcceptance` (null when none is recorded); a user
  // object without the field did not come from sign-in (local fixtures), so it is not asked.
  const [policyAcceptedFor, setPolicyAcceptedFor] = useState<string | null>(null);
  const needsPolicyAcceptance = Boolean(user && !user.isAnonymous && !isGuest && policyAcceptedFor !== user.uid
    && 'policyAcceptance' in user && !hasAcceptedCurrentPolicy(user.policyAcceptance));

  const handleGuest = () => {
    setIsGuest(true);
    toast.info(t('app.enteredGuestMode'));
  };



  const handleLogin = async () => {
    const provider = new GoogleAuthProvider();
    localStorage.removeItem('ledgerflow_use_sandbox_mode');
    localStorage.removeItem('ledgerflow_identity_email');
    localStorage.removeItem('ledgerflow_identity_name');
    
    try {
      await signInWithPopup(auth, provider);
      setIsGuest(false);
      toast.success(t('app.successfullyLoggedGoogle'));
    } catch (e) {
      console.error("Google Sign-In failed:", e);
      toast.error(t('app.googleSignFailedWasCancelled'));
    }
  };

  const handleEmailSignup = async (email: string, pass: string) => {
    localStorage.removeItem('ledgerflow_use_sandbox_mode');
    localStorage.removeItem('ledgerflow_identity_email');
    localStorage.removeItem('ledgerflow_identity_name');
    
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await sendEmailVerification(cred.user);
      setIsGuest(false);
      toast.success(t('app.accountCreatedPleaseCheckYour'));
    } catch (e) {
      console.error("Signup failed:", e);
      toast.error(errorMessage(e) || t('app.signupFailed'));
      throw e;
    }
  };

  const handlePasswordReset = async (email: string) => {
    try {
      await sendPasswordResetEmail(auth, email);
      toast.success(t('app.passwordResetEmailSentPlease'));
    } catch (e) {
      toast.error(errorMessage(e) || t('app.failedSendResetEmail'));
    }
  };

  // CC-12: a passkey instead of a password; someone with an authenticator app still gives its code
  const handlePasskeyLogin = async () => {
    localStorage.removeItem('ledgerflow_use_sandbox_mode');
    localStorage.removeItem('ledgerflow_identity_email');
    localStorage.removeItem('ledgerflow_identity_name');
    try {
      const cred = await signInWithPasskey(auth);
      setIsGuest(false);
      if (cred.secondFactorRequired) toast.info(t('app.passkeyAcceptedEnterCodeFrom'));
      else toast.success(t('app.successfullyLogged'));
    } catch (e) {
      console.error('Passkey sign-in failed:', e);
      toast.error(passkeysOff(e) ? t('app.passkeySignNotTurnedYet') : t('app.passkeySignFailedWasCancelled'));
    }
  };

  const handleEmailLogin = async (email: string, pass: string) => {
    localStorage.removeItem('ledgerflow_use_sandbox_mode');
    localStorage.removeItem('ledgerflow_identity_email');
    localStorage.removeItem('ledgerflow_identity_name');
    
    try {
      const cred = await signInWithEmailAndPassword(auth, email, pass);
      setIsGuest(false);
      if (cred.secondFactorRequired) {
        toast.info(t('app.passwordAcceptedEnterCodeFrom'));
      } else {
        toast.success(t('app.successfullyLogged'));
      }
    } catch (e) {
      console.error("Login failed:", e);
      toast.error(t('app.loginFailed', { errorMessage: errorMessage(e) }));
      throw e;
    }
  };

  

  

  

  

  



  
  // D-25: /dev/components, development builds only; needs no sign-in and no settings
  if (ComponentGallery && window.location.pathname === '/dev/components') {
    return <Suspense fallback={null}><ComponentGallery /></Suspense>;
  }

  if (missingSettings.length) {
    return <Suspense fallback={null}><NotConfiguredPage missing={missingSettings} /></Suspense>;
  }

  // the public status page (L-17): no sign-in
  if (window.location.pathname === '/status') {
    return (
      <Suspense fallback={null}>
        <StatusPage />
      </Suspense>
    );
  }

  // EU-I3: the free invoice maker at the door, no sign-in
  if (window.location.pathname === '/make-invoice') {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <FreeInvoiceMaker />
      </Suspense>
    );
  }

  // the customer portal (K-27): a customer's invoices, no sign-in
  if (window.location.pathname.startsWith('/c/')) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <CustomerPortalPage />
      </Suspense>
    );
  }

  // signing an estimate (Y-20): no sign-in
  if (window.location.pathname.startsWith('/e/')) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <PublicEstimatePage />
      </Suspense>
    );
  }

  const isPublicInvoice = window.location.pathname.startsWith('/i/');
  if (isPublicInvoice) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <PublicInvoicePage />
      </Suspense>
    );
  }

  const isInviteRoute = window.location.pathname.startsWith('/invite/');
  // A signed-in account that has not accepted the current policy sees the accept screen first
  // (below); the invite opens once it has accepted.
  if (isInviteRoute && !needsPolicyAcceptance) {
    return (
      <>
        <Suspense fallback={<InitializationScreen language={language} />}>
          <RootLayout />
        </Suspense>
        <ResilientBackgroundMount load={loadFeedbackWidget} replayEventName="ledgerflow:feedback" />
      </>
    );
  }

  // The local sample does not depend on a remote auth round-trip. A later real
  // auth identity still exits/erases the sample through setUser before publishing it.
  if (isInitializing && !isGuest) {
    return <InitializationScreen language={language} />;
  }

  if (pendingSecondFactor) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <SecondFactorScreen
          onVerify={(code) => verifySecondFactor(auth, code)}
          onCancel={() => { void signOut(auth); }}
          onRecover={redeemRecoveryCode}
        />
      </Suspense>
    );
  }

  if (passwordRecovery && user) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <NewPasswordScreen email={user.email || ''} onSave={async (password) => { await setNewPassword(auth, password); toast.success(t('app.newPasswordSaved')); }} onSignOut={() => { void signOut(auth); }} />
      </Suspense>
    );
  }

  if (!twoStep.checked) {
    return <InitializationScreen language={language} />;
  }

  if (twoStep.setupRequired) {
    return (
      <Suspense fallback={<InitializationScreen language={language} />}>
        <TwoStepSetupScreen workspaces={twoStep.workspaces} onContinue={twoStep.recheck} onSignOut={() => { void signOut(auth); }} />
      </Suspense>
    );
  }

  if (needsPolicyAcceptance && user) {
    const uid = user.uid;
    return (
      <>
        <PolicyAcceptanceScreen
          language={language}
          onAccept={async () => { await recordPolicyAcceptance(); setPolicyAcceptedFor(uid); }}
          onSignOut={() => { void signOut(auth); }}
        />
        <Toaster containerAriaLabel={startupWords.t('app.messages')} theme="light" position="top-right" expand={false} richColors closeButton />
      </>
    );
  }

  if (!user && !isGuest) {
    // the sign-in screen shows its own messages (failed sign-in, reset email sent, passkey not turned on)
    return (
      <>
        <AuthScreen onLogin={handleLogin} onEmailLogin={handleEmailLogin} onEmailSignup={handleEmailSignup} onPasswordReset={handlePasswordReset} onGuest={handleGuest} onPasskeyLogin={handlePasskeyLogin} language={language} />
        <Toaster containerAriaLabel={startupWords.t('app.messages')} theme="light" position="top-right" expand={false} richColors closeButton />
      </>
    );
  }

  if (window.location.pathname === CONNECT_PATH) {
    return (
      <FallbackBoundary>
        <Suspense fallback={<InitializationScreen language={language} />}>
          <OAuthAuthorizePage />
        </Suspense>
        <Toaster containerAriaLabel={startupWords.t('app.messages')} theme="light" position="top-right" expand={false} richColors closeButton />
      </FallbackBoundary>
    );
  }

  return (
    <FallbackBoundary>
      <div dir={directionOf(language)} className="h-[100dvh] w-full bg-[var(--ink)] overflow-hidden flex flex-col font-sans text-[var(--text)]">
        <Toaster containerAriaLabel={startupWords.t('app.messages')} theme="light" position="top-right" expand={false} richColors closeButton className={isQuietMode ? 'opacity-0 pointer-events-none' : ''} />
        {/* Google-grade Progress Line */}
        {isPending && (
          <div className="fixed top-0 left-0 right-0 h-1 z-[1000] overflow-hidden">
              <motion.div 
                className="h-full bg-[var(--pos)] shadow-[0_0_15px_var(--muted)]"
                initial={{ x: '-100%' }}
                animate={{ x: '100%' }}
                transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
              />
          </div>
        )}
        <ResilientBackgroundMount load={loadLedgerAutoAuditor} warnOnFailure />
        <TestEnvironmentBanner />
        <Suspense fallback={<InitializationScreen language={language} />}>
          <RootLayout />
        </Suspense>
        <ResilientBackgroundMount load={loadFeedbackWidget} replayEventName="ledgerflow:feedback" />
        <CookieConsent onOpenPrivacyPolicy={() => { setLegalModalTab('privacy'); setIsLegalModalOpen(true); }} />
        {isLegalModalOpen && (
          <LazyOverlayBoundary
            label={t('policyAcceptanceScreen.legalPolicy')}
            onDismiss={() => setIsLegalModalOpen(false)}
            onRetry={() => setIsLegalModalOpen(true)}
          >
            <LegalModal isOpen={isLegalModalOpen} onClose={() => setIsLegalModalOpen(false)} initialTab={legalModalTab} />
          </LazyOverlayBoundary>
        )}
      </div>
    </FallbackBoundary>
  );
}
