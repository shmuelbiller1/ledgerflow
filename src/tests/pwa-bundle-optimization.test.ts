import './helpers/dom';
import React, { act } from 'react';
import ReactDOM from 'react-dom/client';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createRetryableLazy } from '../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../components/ui/LazyOverlayBoundary';
import { mountSpaStaticRoutes } from '../server/http/serveApp';
import {
  attachDirtyTracking,
  clearDirtyTracking,
  getPWAUpdateState,
  hasUnsavedDocumentWork,
  initPWAUpdateManager,
  registerUnsavedWorkGuard,
  requestSafePWAUpdate,
  resetPWAUpdateManagerForTests,
  subscribePWAUpdate,
} from '../lib/pwaUpdateManager';
import { reportClientError, getRecentErrors, sanitizeTelemetryUrl } from '../lib/errorTracker';
import * as retentionFull from '../lib/retention';
import * as retentionLight from '../lib/retentionPolicy';
import * as brandingFull from '../lib/branding';
import * as brandingLight from '../lib/brandingConstants';

import { BRAND_NAME } from '../config/brand';
function makeDoc(bodyHtml: string): Document {
  const doc = document.implementation.createHTMLDocument('test');
  doc.body.innerHTML = bodyHtml;
  return doc;
}

describe('Stage 3: Browser Bundle & PWA Safety Invariants', () => {
  beforeEach(() => {
    resetPWAUpdateManagerForTests();
  });

  it('never force-reloads tabs when a new service worker becomes available', async () => {
    let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
    let reloadCalls = 0;
    let promptCount = 0;

    initPWAUpdateManager(
      (options) => {
        capturedOptions = options;
        return async (reloadPage) => {
          if (reloadPage) reloadCalls += 1;
        };
      },
      {
        notify: () => {
          promptCount += 1;
        },
      }
    );

    const states: boolean[] = [];
    const unsub = subscribePWAUpdate((s) => states.push(s.updateAvailable));

    assert.equal(capturedOptions?.immediate, true);
    capturedOptions?.onOfflineReady?.();
    assert.equal(getPWAUpdateState().offlineReady, true);
    assert.equal(reloadCalls, 0);

    // Simulate a new deploy finishing SW install in the background
    capturedOptions?.onNeedRefresh?.();
    assert.equal(getPWAUpdateState().updateAvailable, true);
    assert.equal(promptCount, 1);
    assert.equal(reloadCalls, 0, 'background SW update must never auto-reload active tabs');

    unsub();
    assert.deepEqual(states, [false, true]);
  });

  it('a page that is already the newest version is asked nothing, an older one is told', async () => {
    for (const newest of [true, false]) {
      resetPWAUpdateManagerForTests();
      let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
      let activated = 0;
      let prompts = 0;
      let reloads = 0;
      initPWAUpdateManager(options => { capturedOptions = options; return async () => { activated += 1; }; },
        { doc: document, isNewest: async () => newest, notify: () => { prompts += 1; }, reload: () => { reloads += 1; } });
      capturedOptions?.onNeedRefresh?.();
      await new Promise(resolve => setTimeout(resolve, 0));
      capturedOptions?.onNeedReload?.();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual({ activated, prompts, reloads }, newest ? { activated: 1, prompts: 0, reloads: 0 } : { activated: 0, prompts: 2, reloads: 0 });
      assert.equal(getPWAUpdateState().updateAvailable, !newest);
    }
  });

  it('blocks service worker reload when unsaved modal or form work is open and user cancels', async () => {
    let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
    let reloadCalls = 0;

    initPWAUpdateManager(
      (options) => {
        capturedOptions = options;
        return async (reloadPage) => {
          if (reloadPage) reloadCalls += 1;
        };
      },
      { notify: () => {} }
    );
    capturedOptions?.onNeedRefresh?.();

    const modalDoc = makeDoc(`
      <div role="dialog" aria-modal="true">
        <input type="text" value="Draft invoice #1042" />
      </div>
    `);

    assert.equal(hasUnsavedDocumentWork(modalDoc), true);

    let confirmPrompts = 0;
    const declined = await requestSafePWAUpdate({
      doc: modalDoc,
      confirmFn: () => {
        confirmPrompts += 1;
        return false;
      },
    });

    assert.equal(declined, false);
    assert.equal(confirmPrompts, 1);
    assert.equal(reloadCalls, 0);
    assert.equal(getPWAUpdateState().updateAvailable, true, 'update remains available after user cancels');

    const accepted = await requestSafePWAUpdate({
      doc: modalDoc,
      confirmFn: () => {
        confirmPrompts += 1;
        return true;
      },
    });

    assert.equal(accepted, true);
    assert.equal(confirmPrompts, 2);
    assert.equal(reloadCalls, 1);
    assert.equal(getPWAUpdateState().updateAvailable, false);
  });

  it('detects explicit unsaved-work guards, data-unsaved-changes, and active text inputs', async () => {
    document.body.innerHTML = '<main><p>Dashboard</p></main>';
    assert.equal(hasUnsavedDocumentWork(document), false);

    const releaseGuard = registerUnsavedWorkGuard(() => true);
    assert.equal(hasUnsavedDocumentWork(document), true);
    releaseGuard();
    assert.equal(hasUnsavedDocumentWork(document), false);

    document.body.innerHTML = '<form data-unsaved-changes="true"></form>';
    assert.equal(hasUnsavedDocumentWork(document), true);

    document.body.innerHTML = '<textarea id="memo">Accrual adjustment</textarea>';
    const memo = document.getElementById('memo') as HTMLTextAreaElement;
    memo.focus();
    assert.equal(hasUnsavedDocumentWork(document), true);

    // Focus-independent dirty detection: editing a non-modal page input and then moving
    // focus onto an external "Update now" button must still guard unsaved form edits.
    document.body.innerHTML = '<form id="retention-form"><input id="grace-days" type="number" value="30" /></form><button id="toast-btn">Update now</button>';
    attachDirtyTracking(document);
    const input = document.getElementById('grace-days') as HTMLInputElement;
    const toastBtn = document.getElementById('toast-btn') as HTMLButtonElement;
    input.dispatchEvent(new window.Event('focusin', { bubbles: true }));
    input.value = '60';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    toastBtn.focus();
    assert.equal(document.activeElement, toastBtn);
    assert.equal(hasUnsavedDocumentWork(document), true, 'dirty page input must remain detected after focus moves to toast button');

    const form = document.getElementById('retention-form') as HTMLFormElement;
    // A refused/failed submit must NEVER prematurely clear dirty tracking
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(hasUnsavedDocumentWork(document), true, 'refused or failed submit must retain dirty input tracking');

    // Explicit completion after successful save clears tracking for mounted forms
    clearDirtyTracking(form);
    assert.equal(hasUnsavedDocumentWork(document), false, 'clearDirtyTracking clears saved form controls');

    // Editing again and resetting clears dirty state
    input.value = '90';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(hasUnsavedDocumentWork(document), true);
    form.dispatchEvent(new window.Event('reset', { bubbles: true }));
    assert.equal(hasUnsavedDocumentWork(document), false, 'resetting form clears dirty input state');

    // Two-panel isolation: saving panel A must never clear dirty controls in sibling panel B
    document.body.innerHTML = `
      <section id="panel-a"><input id="field-a" type="text" value="10" /></section>
      <section id="panel-b"><input id="field-b" type="text" value="totp" /></section>
      <button id="update-btn">Update now</button>
    `;
    const panelA = document.getElementById('panel-a') as HTMLElement;
    const panelB = document.getElementById('panel-b') as HTMLElement;
    const fieldA = document.getElementById('field-a') as HTMLInputElement;
    const fieldB = document.getElementById('field-b') as HTMLInputElement;
    const updateBtn = document.getElementById('update-btn') as HTMLButtonElement;

    fieldA.dispatchEvent(new window.Event('focusin', { bubbles: true }));
    fieldA.value = '20';
    fieldA.dispatchEvent(new window.Event('input', { bubbles: true }));
    fieldB.dispatchEvent(new window.Event('focusin', { bubbles: true }));
    fieldB.value = '123456';
    fieldB.dispatchEvent(new window.Event('input', { bubbles: true }));
    updateBtn.focus();

    clearDirtyTracking(null);
    assert.equal(hasUnsavedDocumentWork(document), true, 'null container must not wipe active panels');
    clearDirtyTracking(panelA);
    assert.equal(hasUnsavedDocumentWork(document), true, 'saving panel A must preserve dirty tracking on panel B');
    panelB.remove();
    assert.equal(hasUnsavedDocumentWork(document), false, 'unmounting panel B releases detached controls');

    // Regression (A -> save B -> revert to A): editing back to an earlier value after saving B
    // must still detect unsaved work even after focus moves to the update toast button.
    document.body.innerHTML = `
      <section id="email-panel"><input id="subject" type="text" value="Invoice {{number}}" /></section>
      <button id="toast-action">Update now</button>
    `;
    const emailPanel = document.getElementById('email-panel') as HTMLElement;
    const subjectInput = document.getElementById('subject') as HTMLInputElement;
    const toastAction = document.getElementById('toast-action') as HTMLButtonElement;

    subjectInput.value = 'Updated Invoice {{number}}';
    subjectInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    // Simulate a mounted form saving B (both with and without clearDirtyTracking) then reverting to A
    subjectInput.value = 'Invoice {{number}}';
    subjectInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    toastAction.focus();
    assert.equal(hasUnsavedDocumentWork(document), true, 'reverting to A without clearDirtyTracking stays protected');

    clearDirtyTracking(emailPanel);
    assert.equal(hasUnsavedDocumentWork(document), false, 'clearDirtyTracking clears saved B state');
    subjectInput.value = 'Invoice {{number}}';
    subjectInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    toastAction.focus();
    assert.equal(hasUnsavedDocumentWork(document), true, 'editing back to A after saving B still requires confirmation');
    document.body.innerHTML = '';
  });

  it('defers multi-tab controller reloads when another tab updates while this tab holds unsaved work', async () => {
    let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
    let reloads = 0;
    let prompts = 0;

    document.body.innerHTML = '<form><input id="tab-b-draft" type="text" value="" /></form><button id="tab-b-btn">Other</button>';
    initPWAUpdateManager(
      (options) => {
        capturedOptions = options;
        return async () => {};
      },
      {
        doc: document,
        reload: () => {
          reloads += 1;
        },
        notify: () => {
          prompts += 1;
        },
      }
    );

    capturedOptions?.onNeedRefresh?.();
    assert.equal(prompts, 1);

    // Tab B has an unsaved edit when Tab A triggers SW activation (`onNeedReload`)
    const draft = document.getElementById('tab-b-draft') as HTMLInputElement;
    const btn = document.getElementById('tab-b-btn') as HTMLButtonElement;
    draft.value = '500.00';
    draft.dispatchEvent(new window.Event('input', { bubbles: true }));
    btn.focus();

    capturedOptions?.onNeedReload?.();
    assert.equal(reloads, 0, 'must NOT reload Tab B while unsaved work is present');
    assert.equal(getPWAUpdateState().updateAvailable, true);
    assert.equal(prompts, 2, 're-surfaces update prompt when controller reload was deferred');

    // Once user clears/saves work (or confirms), accepting update reloads onto new controller
    clearDirtyTracking(draft.closest('form'));
    const applied = await requestSafePWAUpdate({ doc: document });
    assert.equal(applied, true);
    assert.equal(reloads, 1, 'reloads deferred tab once unsaved work is cleared');
    assert.equal(getPWAUpdateState().updateAvailable, false);

    // Another tab took the new version: this one is never reloaded under the person's hands, it only hears of it
    capturedOptions?.onNeedReload?.();
    assert.equal(reloads, 1, 'a tab is never reloaded because of another tab');
    assert.equal(prompts, 3);
    assert.equal(await requestSafePWAUpdate({ doc: document }), true);
    assert.equal(reloads, 2, 'it reloads when the person asks for it');

    // Tab A that explicitly approved requestSafePWAUpdate reloads cleanly on its own onNeedReload
    capturedOptions?.onNeedRefresh?.();
    assert.equal(await requestSafePWAUpdate({ doc: document }), true);
    capturedOptions?.onNeedReload?.();
    assert.equal(reloads, 3, 'tab that approved update reloads when new SW takes control');
    document.body.innerHTML = '';
  });

  it('re-displays the update prompt when confirmation is canceled and redacts telemetry URLs', async () => {
    let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
    const acceptHandlers: Array<() => void> = [];
    let notifyCalls = 0;

    const releaseGuard = registerUnsavedWorkGuard(() => true);
    const origConfirm = window.confirm;
    window.confirm = () => false;

    try {
      initPWAUpdateManager(
        (options) => {
          capturedOptions = options;
          return async () => {};
        },
        {
          notify: (onAccept) => {
            notifyCalls += 1;
            acceptHandlers.push(onAccept);
          },
        }
      );

      capturedOptions?.onNeedRefresh?.();
      assert.equal(notifyCalls, 1);

      // User clicks "Update now", sees confirmation, and clicks Cancel -> prompt must re-display
      acceptHandlers[0]?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(notifyCalls, 2, 'update prompt must be restored after user cancels confirmation');
      assert.equal(getPWAUpdateState().updateAvailable, true);
    } finally {
      window.confirm = origConfirm;
      releaseGuard();
    }

    assert.equal(sanitizeTelemetryUrl(''), '');
    assert.equal(sanitizeTelemetryUrl('/c/secret-portal-tok_123?tab=open'), '/c/[REDACTED]?tab=open');
    assert.equal(sanitizeTelemetryUrl('/e/est_tok_999'), '/e/[REDACTED]');
    assert.equal(sanitizeTelemetryUrl('/i/inv_tok_888'), '/i/[REDACTED]');
    assert.equal(sanitizeTelemetryUrl('/invite/ws_tok_777'), '/invite/[REDACTED]');
    assert.equal(sanitizeTelemetryUrl('/reports?report=pnl'), '/reports?report=pnl');

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    window.history.replaceState(null, '', '/c/secret-portal-tok_123?view=summary');
    try {
      await reportClientError(new Error('Portal render test'));
      assert.equal(getRecentErrors()[0]?.url, '/c/[REDACTED]');
    } finally {
      globalThis.fetch = prevFetch;
      window.history.replaceState(null, '', '/');
    }
  });

  it('handles default toast notification, idle update requests, and update errors gracefully', async () => {
    // Calling requestSafePWAUpdate before any update is registered returns false safely
    assert.equal(await requestSafePWAUpdate({ doc: null }), false);

    let capturedOptions: Parameters<Parameters<typeof initPWAUpdateManager>[0]>[0];
    let shouldFail = true;
    let calls = 0;

    const triggerUpdate = initPWAUpdateManager((options) => {
      capturedOptions = options;
      return async () => {
        calls += 1;
        if (shouldFail) throw new Error('network error');
      };
    });

    // Trigger default Sonner toast notifier path and verify failed update resets updating flag
    capturedOptions?.onNeedRefresh?.();
    assert.equal(await requestSafePWAUpdate({ doc: null }), false);
    assert.equal(calls, 1);
    assert.equal(getPWAUpdateState().updating, false);
    assert.equal(getPWAUpdateState().updateAvailable, true);

    // Retry via returned trigger helper once network recovers
    shouldFail = false;
    assert.equal(await triggerUpdate(), true);
    assert.equal(calls, 2);
    assert.equal(getPWAUpdateState().updateAvailable, false);
  });

  it('keeps client retentionPolicy and brandingConstants free of Zod while preserving full parity', () => {
    const root = process.cwd();
    const retentionPolicySrc = fs.readFileSync(path.join(root, 'src/lib/retentionPolicy.ts'), 'utf8');
    const brandingConstantsSrc = fs.readFileSync(path.join(root, 'src/lib/brandingConstants.ts'), 'utf8');

    assert.doesNotMatch(retentionPolicySrc, /\bzod\b/);
    assert.doesNotMatch(brandingConstantsSrc, /\bzod\b/);

    assert.deepEqual(retentionLight.RETENTION_DEFAULTS, retentionFull.RETENTION_DEFAULTS);
    assert.deepEqual(retentionLight.RETENTION_LIMITS, retentionFull.RETENTION_LIMITS);
    assert.deepEqual(
      retentionLight.retentionFor({ retention: { deletionGraceDays: 10, legalHold: true } }),
      retentionFull.retentionFor({ retention: { deletionGraceDays: 10, legalHold: true } })
    );

    assert.deepEqual(brandingLight.BRANDED_DOCUMENTS, brandingFull.BRANDED_DOCUMENTS);
    assert.equal(brandingLight.DEFAULT_BRAND_COLOR, brandingFull.DEFAULT_BRAND_COLOR);
    assert.equal(brandingLight.brandColor('#abcdef'), brandingFull.brandColor('#abcdef'));
  });

  it('enforces Vite chunking, prompt SW mode, narrow shell precache, and /api NetworkOnly rules', () => {
    const root = process.cwd();
    const viteConfig = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');

    assert.match(viteConfig, /registerType:\s*['"]prompt['"]/);
    assert.doesNotMatch(viteConfig, /registerType:\s*['"]autoUpdate['"]/);
    // page loads go network-first (a reload after a deploy gets the new version), never to /api
    assert.match(viteConfig, /navigateFallback:\s*null/);
    assert.match(viteConfig, /request\.mode === 'navigate' && !\/\^\\\/api/);
    assert.match(viteConfig, /cacheName:\s*['"]ledgerflow-pages['"][\s\S]{0,200}precacheFallback:\s*\{\s*fallbackURL:\s*['"]index\.html['"]/);
    assert.match(viteConfig, /entryFileNames:\s*['"]assets\/app-\[hash\]\.js['"]/);
    assert.match(viteConfig, /\(\?:react\|react-dom\|scheduler\)/);
    assert.match(viteConfig, /handler:\s*['"]NetworkOnly['"]/);
    assert.match(viteConfig, /cacheName:\s*['"]ledgerflow-hashed-assets-v2['"]/);
    assert.match(viteConfig, /includes\(['"]text\/html['"]\)/);

    const commandPortalSrc = fs.readFileSync(path.join(root, 'src/components/layout/CommandPortal.tsx'), 'utf8');
    assert.match(commandPortalSrc, /createRetryableLazy/);
    assert.match(commandPortalSrc, /LazyOverlayBoundary/);
    assert.doesNotMatch(commandPortalSrc, /\blazy\s*\(/, 'CommandPortal dialogs must use createRetryableLazy + LazyOverlayBoundary');

    const vercelConfig = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')) as {
      rewrites?: Array<{ source: string; destination: string }>;
    };
    const spaRewrite = vercelConfig.rewrites?.find((r) => r.destination === '/index.html');
    assert.ok(spaRewrite, 'Expected SPA fallback rewrite in vercel.json');
    assert.match(spaRewrite.source, /assets\//, 'vercel.json SPA fallback must exclude /assets/* so removed chunks return 404');

    const swPath = path.join(root, 'dist/sw.js');
    const assetsDir = path.join(root, 'dist/assets');
    if (fs.existsSync(swPath) && fs.existsSync(assetsDir)) {
      const sw = fs.readFileSync(swPath, 'utf8');
      const precacheUrls = [...sw.matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1]);
      assert.equal(
        new Set(precacheUrls).size,
        precacheUrls.length,
        'Workbox precache manifest must not contain duplicate URLs'
      );
      assert.ok(
        precacheUrls.length >= 15 && precacheUrls.length <= 114,
        `Expected shell static-closure precache (15..114 entries), got ${precacheUrls.length}`
      );
      // APW-15: lazy overlays are not part of a first visit. Precache only the shell; runtime caching
      // fetches each overlay chunk when it is opened, keeping them out of the service worker install.
      for (const prefix of [
        'FeedbackWidget-',
        'LedgerAutoAuditor-',
        'CommandPalette-',
        'ShortcutOverlay-',
        'DiagnosticConsole-',
        'NotificationDrawer-',
        'LegalModal-',
      ]) {
        assert.ok(
          !precacheUrls.some((u) => u.includes(prefix)),
          `Lazy overlay chunk ${prefix}* must not be in sw.js precache`
        );
      }
      assert.ok(
        !precacheUrls.some((u) => /exceljs|vendor-viz/.test(u)),
        'Heavy lazy chunks (exceljs, vendor-viz) must never be upfront precached'
      );

      // Verify 100% static ESM import closure of all precached JS chunks so fresh offline boot cannot fail
      const precacheSet = new Set(precacheUrls.map((u) => u.replace(/^\//, '')));
      for (const rel of precacheSet) {
        if (!rel.endsWith('.js')) continue;
        const jsPath = path.join(root, 'dist', rel);
        assert.ok(fs.existsSync(jsPath), `Precached JS file missing on disk: ${rel}`);
        const code = fs.readFileSync(jsPath, 'utf8');
        for (const match of code.matchAll(/(?:from\s*|import\s*)["'](\.[^"']+\.(?:js|css))["']/g)) {
          const dep = path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1]));
          assert.ok(
            precacheSet.has(dep),
            `Offline shell closure broken: precached ${rel} statically imports ${dep}, which is missing from sw.js precache`
          );
        }
      }
      assert.match(sw, /SKIP_WAITING/);
      assert.match(sw, /NetworkOnly/);
      // page loads: network first with the precached shell as the offline fallback; never for /api, and no
      // precache NavigationRoute that would keep serving the old index.html after a deploy
      assert.match(sw, /"navigate"===\w+\.mode&&!\/\^\\\/api/);
      assert.match(sw, /NetworkFirst\(\{cacheName:"ledgerflow-pages"[\s\S]{0,300}PrecacheFallbackPlugin\(\{fallbackURL:"index\.html"\}\)/);
      assert.doesNotMatch(sw, /NavigationRoute/);
      assert.match(sw, /ledgerflow-hashed-assets-v2/);
      assert.match(sw, /text\/html/);

      const assetFiles = fs.readdirSync(assetsDir);
      const vendorReact = assetFiles.find((f) => f.startsWith('vendor-react-'));
      assert.ok(vendorReact, 'Expected vendor-react chunk in dist/assets');
      const vendorReactSize = fs.statSync(path.join(assetsDir, vendorReact)).size;
      assert.ok(
        vendorReactSize > 100_000,
        `vendor-react must contain React + ReactDOM runtime (>100 KB), got ${vendorReactSize} bytes`
      );

      const appEntry = assetFiles.find((f) => f.startsWith('app-'));
      assert.ok(appEntry, 'Expected app-[hash].js entry chunk in dist/assets');
      const appEntryCode = fs.readFileSync(path.join(assetsDir, appEntry), 'utf8');
      assert.ok(
        appEntryCode.length < 600_000,
        `Initial app entry chunk must stay well below legacy 1.15 MB monolith, got ${appEntryCode.length} bytes`
      );
    }
  });

  it('keeps the PWA precache inside its measured first-load shell budget', () => {
    const swPath = path.join(process.cwd(), 'dist/sw.js');
    if (!fs.existsSync(swPath)) {
      assert.notEqual(process.env.LF_REQUIRE_BUILT_DIST, '1', 'build dist before this bundle test');
      return;
    }
    const sw = fs.readFileSync(swPath, 'utf8');
    const precacheUrls = [...sw.matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1]);
    // Budget: 18 entries — measured 2027-01-01 from the production build after APW-15: 10 asset files
    // (app entry, its static imports, index.css) + 8 includeAssets/manifest files (including index.html). The old
    // app+RootLayout shell closure precached 114 entries (2,588.54 KiB raw, 771.99 KiB gzip) and
    // first load still fetched all 1,131 asset-list files; every lazy screen now loads on first
    // open through runtimeCaching. Keep this budget fixed; do not raise it for another lazy screen.
    const PRECACHE_ENTRY_BUDGET = 18;

    // APW-15: derive what the offline shell really needs from this build, not from a written URL list.
    // Allowed: index.html, the files it references, their static ESM import closure, manifest assets,
    // and the public includeAssets the build config copies into the shell.
    const root = process.cwd();
    const distDir = path.join(root, 'dist');
    const shellFiles = new Set<string>(['index.html']);
    const pending: string[] = [];
    const addShellFile = (reference: string) => {
      const relative = reference.replace(/^\//, '').replace(/[?#].*$/, '');
      if (!relative) return;
      const clean = path.posix.normalize(relative);
      if (!clean || clean === '.' || clean.startsWith('..') || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return;
      if (!fs.existsSync(path.join(distDir, clean)) || shellFiles.has(clean)) return;
      shellFiles.add(clean);
      pending.push(clean);
    };
    const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    for (const match of html.matchAll(/\b(?:src|href|content)=["']([^"']+)["']/g)) addShellFile(match[1]);
    const manifestPath = path.join(distDir, 'manifest.webmanifest');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        icons?: Array<{ src?: string }>;
        shortcuts?: Array<{ icons?: Array<{ src?: string }> }>;
      };
      for (const icon of manifest.icons ?? []) if (icon.src) addShellFile(icon.src);
      for (const shortcut of manifest.shortcuts ?? []) {
        for (const icon of shortcut.icons ?? []) if (icon.src) addShellFile(icon.src);
      }
    }
    const viteConfig = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    const includeSource = viteConfig.match(/includeAssets:\s*\[([^\]]*)\]/);
    const includePatterns = includeSource
      ? [...includeSource[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
      : [];
    const globToRegExp = (pattern: string) => new RegExp(`^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '(?:.*/)?')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')}$`);
    const publicDir = path.join(root, 'public');
    const walkPublic = (dir: string, base = ''): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const rel = path.posix.join(base, entry.name);
      return entry.isDirectory() ? walkPublic(path.join(dir, entry.name), rel) : [rel];
    });
    if (fs.existsSync(publicDir)) {
      const includeMatchers = includePatterns.map(globToRegExp);
      for (const rel of walkPublic(publicDir)) {
        if (includeMatchers.some((matcher) => matcher.test(rel))) addShellFile(rel);
      }
    }
    while (pending.length > 0) {
      const current = pending.shift()!;
      if (!current.endsWith('.js')) continue;
      const code = fs.readFileSync(path.join(distDir, current), 'utf8');
      for (const match of code.matchAll(/(?:from\s*|import\s*)["'](\.[^"']+\.(?:js|css))["']/g)) {
        addShellFile(path.posix.join(path.posix.dirname(current), match[1]));
      }
    }
    for (const rawUrl of precacheUrls) {
      const url = rawUrl.replace(/^\//, '');
      assert.ok(
        shellFiles.has(url),
        `PWA precache includes "${rawUrl}", which is not needed for the offline shell. It is not index.html, a file it references, a static import of that closure, a manifest asset, or a public includeAssets file. Screen chunks, route chunks and other lazy assets must load on first open through runtimeCaching, not during service-worker install.`
      );
    }
    for (const shellFile of shellFiles) {
      assert.ok(
        precacheUrls.some((rawUrl) => rawUrl.replace(/^\//, '') === shellFile),
        `Offline shell file "${shellFile}" is missing from the PWA precache; the shell must boot offline.`
      );
    }
    assert.ok(
      precacheUrls.length <= PRECACHE_ENTRY_BUDGET,
      `PWA precache grew to ${precacheUrls.length} entries (budget ${PRECACHE_ENTRY_BUDGET}); lazy screens must stay out`
    );
    assert.ok(
      !precacheUrls.some((u) => /RootLayout-|Dashboard-/.test(u)),
      'RootLayout and screen chunks must load on first open, not during service-worker install'
    );
  });

  it('contains lazy overlay import failures without unmounting sibling workspace drafts and retries cleanly', async () => {
    let shouldFail = true;
    let loadAttempts = 0;
    let dismissed = 0;

    const MockOverlay = createRetryableLazy<{ title: string }>(async () => {
      loadAttempts += 1;
      if (shouldFail) {
        throw new Error('ChunkLoadError: offline');
      }
      return {
        default: ({ title }: { title: string }) => React.createElement('div', { id: 'loaded-overlay' }, title),
      };
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    const origError = console.error;
    console.error = () => {};

    try {
      await act(async () => {
        root.render(
          React.createElement(
            'div',
            null,
            React.createElement('input', { id: 'draft-memo', defaultValue: 'Unsaved journal memo' }),
            React.createElement(
              LazyOverlayBoundary,
              {
                label: 'Command palette',
                onDismiss: () => {
                  dismissed += 1;
                },
                onRetry: () => {},
              },
              React.createElement(MockOverlay, { title: 'Search commands' })
            )
          )
        );
      });

      assert.equal(loadAttempts, 1);
      assert.equal(dismissed, 1, 'failed overlay import calls onDismiss cleanly');
      assert.equal(
        (host.querySelector('#draft-memo') as HTMLInputElement | null)?.value,
        'Unsaved journal memo',
        'sibling workspace draft remains mounted when overlay import fails'
      );

      // Reopening after network recovers loads the fresh RetryableLazy wrapper cleanly
      shouldFail = false;
      await act(async () => {
        root.render(
          React.createElement(
            'div',
            null,
            React.createElement('input', { id: 'draft-memo', defaultValue: 'Unsaved journal memo' }),
            React.createElement(
              LazyOverlayBoundary,
              { key: 'reopen-2', label: 'Command palette' },
              React.createElement(MockOverlay, { title: 'Search commands' })
            )
          )
        );
      });

      assert.equal(loadAttempts, 2);
      assert.equal(host.querySelector('#loaded-overlay')?.textContent, 'Search commands');

      // Also verify non-chunk runtime render bug path reports error without blaming connectivity
      const BrokenOverlay: React.FC = () => {
        throw new TypeError('Cannot read properties of undefined');
      };
      await act(async () => {
        root.render(
          React.createElement(
            LazyOverlayBoundary,
            { key: 'runtime-bug', label: 'Diagnostic console', onDismiss: () => { dismissed += 1; } },
            React.createElement(BrokenOverlay)
          )
        );
      });
      assert.equal(dismissed, 2, 'runtime overlay error also dismisses cleanly');
    } finally {
      console.error = origError;
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  it('returns 404 (never index.html) when requesting a removed lazy chunk under /assets/*', async () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-spa-static-'));
    fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDist, 'index.html'), `<!doctype html><html><body>${BRAND_NAME} SPA</body></html>`);
    fs.writeFileSync(path.join(tmpDist, 'assets/app-ok.js'), 'export const ok = true;\n');

    const prevFetch = globalThis.fetch;
    const app = express();
    mountSpaStaticRoutes(app, tmpDist);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;

    try {
      const requestPath = (reqPath: string) =>
        new Promise<{ status: number; contentType: string; body: string }>((resolve, reject) => {
          http
            .get(`http://127.0.0.1:${port}${reqPath}`, (res) => {
              let data = '';
              res.setEncoding('utf8');
              res.on('data', (chunk) => {
                data += chunk;
              });
              res.on('end', () => {
                resolve({
                  status: res.statusCode ?? 0,
                  contentType: String(res.headers['content-type'] ?? ''),
                  body: data,
                });
              });
            })
            .on('error', reject);
        });

      const missingAsset = await requestPath('/assets/RemovedLazyChunk-deadbeef.js');
      assert.equal(missingAsset.status, 404, 'missing /assets/* chunk must return 404');
      assert.doesNotMatch(missingAsset.contentType, /text\/html/i, 'missing /assets/* chunk must never return HTML');

      const existingAsset = await requestPath('/assets/app-ok.js');
      assert.equal(existingAsset.status, 200);
      assert.match(existingAsset.body, /export const ok = true/);

      const spaRoute = await requestPath('/reports');
      assert.equal(spaRoute.status, 200);
      assert.match(spaRoute.contentType, /text\/html/i);
      assert.match(spaRoute.body, new RegExp(`${BRAND_NAME} SPA`));
    } finally {
      globalThis.fetch = prevFetch;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('keeps partyReports free of computeReports back-imports so lazy report chunks stay acyclic', () => {
    const partyReportsSrc = fs.readFileSync(path.resolve('src/server/reports/partyReports.ts'), 'utf8');
    assert.doesNotMatch(
      partyReportsSrc,
      /from\s+['"]\.\/computeReports['"]/,
      'partyReports.ts must not import computeReports.ts or Rollup emits circular report chunks',
    );
    for (const viewFile of [
      'src/components/reporting/CustomerBalanceSummaryView.tsx',
      'src/components/reporting/VendorBalanceSummaryView.tsx',
      'src/components/reporting/ContactBalanceSummaryView.tsx',
      'src/components/reporting/TransactionsByCustomerView.tsx',
      'src/components/reporting/TransactionsByVendorView.tsx',
    ]) {
      const viewSrc = fs.readFileSync(path.resolve(viewFile), 'utf8');
      assert.match(viewSrc, /server\/reports\/partyReports/, `${viewFile} should import directly from partyReports`);
    }
  });
});
