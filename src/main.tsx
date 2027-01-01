import './lib/guestNetworkBootstrap';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { ReducedMotionProvider } from './components/ReducedMotionProvider';
import App from './App';
import './index.css';
import { registerSW } from 'virtual:pwa-register';
import { initGlobalErrorTracking } from './lib/errorTracker';
import { initPWAUpdateManager } from './lib/pwaUpdateManager';
import { pageIsNewest } from './lib/versionFiles';
import { FallbackBoundary } from './components/FallbackBoundary';
import { reloadForNewVersionUnlessUnsaved } from './lib/chunkReload';
import { applyRobotsDirective } from './lib/privacyRobots';
import { installKeyboardSuggest } from './lib/keyboardSuggest';
import { installFullTextOnHover } from './lib/fullTextOnHover';
import { guardNumberFields } from './lib/numberFields';
import { wordsReady } from './locales/load';
import { setChosenLanguage } from './locales/table';
import { BASE_LANGUAGE } from './locales/config';
import { useUIStore } from './stores/useUIStore';

// AF6-20261120-02: a token in the path (/i/, /c/, /e/, /invite/) is a credential — those pages are
// set to noindex before anything renders, so a link forwarded into a public place is not indexed.
applyRobotsDirective(window.location.pathname);
// I18N-1: the text table reads one language at a time. Screens adopt the saved choice as they draw;
// this keeps a message built outside React (a helper, a refusal) on the same column.
setChosenLanguage(useUIStore.getState().language);
useUIStore.subscribe(state => setChosenLanguage(state.language));
initGlobalErrorTracking();
// every typed field with choices (<input list>): Tab or Enter takes the highlighted choice, arrows move (owner, 8 Dec)
installKeyboardSuggest();
installFullTextOnHover();
guardNumberFields();
void import('./areas/platform/ui/typingKeys').then(keys => keys.installTypingKeys()).catch(() => undefined); // typing works without them
void import('./areas/platform/ui/touchHints').then(hints => hints.installTouchHints()).catch(() => undefined);
initPWAUpdateManager(registerSW, { isNewest: pageIsNewest });
// APW-15: do not prefetch every asset-list file after first paint. Unopened screens load from the network
// on first open and stay in the runtime cache; updates replace the shell and reload cleanly.
// Vite reports a screen file that could not be loaded (usually a new version went live): reload once,
// unless there is unsaved work on screen (then the screen's own error message shows and the work stays)
window.addEventListener('vite:preloadError', event => { if (reloadForNewVersionUnlessUnsaved()) event.preventDefault(); });

const draw = () => ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* A-265: OS and in-app preferences also skip opacity/spring animations. */}
    <ReducedMotionProvider>
      <FallbackBoundary>
        <App />
      </FallbackBoundary>
    </ReducedMotionProvider>
  </React.StrictMode>
);
// a Hebrew reader's first screen waits for its words, so nothing on it is remembered in English
if (useUIStore.getState().language === BASE_LANGUAGE) draw(); else void wordsReady().then(draw);
