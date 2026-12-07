import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { test, expect } from '@playwright/test';
import { applySecurityMiddleware } from '../src/server/http/securityMiddleware';

/**
 * DEF-150: Cross-engine browser security invariants verified across Chromium,
 * Firefox, and WebKit against the production security middleware and production build:
 *   1. Content-Security-Policy (including `upgrade-insecure-requests`) & HSTS are emitted
 *      and block inline script execution across all three engines.
 *   2. Session cookies marked `Secure; HttpOnly` are never readable from `document.cookie`,
 *      while still accompanying same-origin HTTPS requests.
 *   3. A cross-origin page cannot read the app's Web Storage or frame/inspect the app.
 *   4. Referrer-Policy (`strict-origin-when-cross-origin`) sends only the origin
 *      (never path, query token, or fragment) to another HTTPS origin.
 *
 * Probe servers run over ephemeral local HTTPS (`https://127.0.0.1:<port>`) because
 * production CSP includes `upgrade-insecure-requests`, which upgrades subresource and
 * navigational HTTP URLs to HTTPS in WebKit and Firefox.
 */

test.use({ ignoreHTTPSErrors: true });

interface ProbeServers {
  originA: string;
  originB: string;
  lastCrossOriginReferrers: string[];
  close: () => Promise<void>;
}

function generateSelfSignedCert(): { key: string; cert: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-def150-tls-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  return {
    key: fs.readFileSync(keyPath, 'utf8'),
    cert: fs.readFileSync(certPath, 'utf8'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function startProbeServers(): Promise<ProbeServers> {
  const lastCrossOriginReferrers: string[] = [];
  const tls = generateSelfSignedCert();
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));

  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const appA = express();
  applySecurityMiddleware(appA, () => false);
  process.env.NODE_ENV = prevNodeEnv;

  appA.get('/probe/csp-inline', (_req, res) => {
    res
      .status(200)
      .type('html')
      .send(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CSP Probe</title>' +
          '<script>window.__lfServerInlineRan = true;</script>' +
          '</head><body><h1 id="probe-heading">Production CSP Probe</h1></body></html>',
      );
  });

  appA.get('/probe/set-session-cookie', (_req, res) => {
    res.setHeader('Set-Cookie', [
      'lf_session_token=sec_http_only_probe_token_9f8e7d; Path=/probe; Secure; HttpOnly; SameSite=Lax',
      'lf_ui_density=compact; Path=/probe; Secure; SameSite=Lax',
    ]);
    res
      .status(200)
      .type('html')
      .send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cookie Probe</title></head><body>Cookie set</body></html>');
  });

  appA.get('/probe/echo-cookie', (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({ cookieHeader: req.headers.cookie ?? '' });
  });

  appA.get('/workspaces/:wsId/invoices', (req, res) => {
    const target = typeof req.query.target === 'string' ? req.query.target : '';
    const safeHref = target.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Referrer Probe</title></head>` +
          `<body><a id="cross-origin-link" href="${safeHref}">External receipt</a></body></html>`,
      );
  });

  if (hasDist) {
    appA.use(express.static(distDir));
  }

  const appB = express();
  appB.get('/echo-referrer', (req, res) => {
    const referer = typeof req.headers.referer === 'string' ? req.headers.referer : '';
    lastCrossOriginReferrers.push(referer);
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Origin B</title></head>` +
          `<body data-referer="${referer.replace(/"/g, '&quot;')}">Origin B</body></html>`,
      );
  });

  appB.get('/cross-origin-inspector', (req, res) => {
    const frameSrc = typeof req.query.frame === 'string' ? req.query.frame : 'about:blank';
    const safeSrc = frameSrc.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cross-Origin Inspector</title></head>` +
          `<body><iframe id="target-frame" src="${safeSrc}"></iframe></body></html>`,
      );
  });

  const listenHttps = (app: express.Express) =>
    new Promise<https.Server>((resolve) => {
      const srv = https.createServer({ key: tls.key, cert: tls.cert }, app);
      srv.listen(0, '127.0.0.1', () => resolve(srv));
    });

  const [srvA, srvB] = await Promise.all([listenHttps(appA), listenHttps(appB)]);
  const portA = (srvA.address() as AddressInfo).port;
  const portB = (srvB.address() as AddressInfo).port;

  return {
    originA: `https://127.0.0.1:${portA}`,
    originB: `https://127.0.0.1:${portB}`,
    lastCrossOriginReferrers,
    close: async () => {
      await Promise.all([
        new Promise<void>((resolve) => srvA.close(() => resolve())),
        new Promise<void>((resolve) => srvB.close(() => resolve())),
      ]);
      tls.cleanup();
    },
  };
}

test.describe('DEF-150 cross-engine browser security invariants', () => {
  let probes: ProbeServers;

  test.beforeAll(async () => {
    probes = await startProbeServers();
  });

  test.afterAll(async () => {
    await probes.close();
  });

  test('production server emits CSP + HSTS + no-store API headers and blocks unhashed inline scripts', async ({ page, browser, baseURL }) => {
    const engine = browser.browserType().name();
    expect(['chromium', 'firefox', 'webkit']).toContain(engine);
    expect(browser.version().length).toBeGreaterThan(0);

    if (process.env.LF_REQUIRE_PRODUCTION_SECURITY === '1' && baseURL) {
      // Verify the booted build/server.cjs HTTP response headers directly
      const [rootRes, apiHealthRes] = await Promise.all([
        page.request.get(`${baseURL}/`),
        page.request.get(`${baseURL}/api/health`),
      ]);
      expect(rootRes.status()).toBe(200);
      const prodHeaders = rootRes.headers();
      expect(prodHeaders['content-security-policy']).toContain("default-src 'self'");
      expect(prodHeaders['content-security-policy']).toContain("frame-ancestors 'self'");
      expect(prodHeaders['strict-transport-security']).toBe('max-age=31536000; includeSubDomains; preload');
      expect(prodHeaders['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(prodHeaders['x-frame-options']).toBe('SAMEORIGIN');

      expect(apiHealthRes.status()).toBe(200);
      expect(apiHealthRes.headers()['cache-control']).toBe('private, no-store');

      // Also load the built production dist/index.html over HTTPS in the real browser engine
      const httpsProdNav = await page.goto(`${probes.originA}/`);
      expect(httpsProdNav).not.toBeNull();
      expect(httpsProdNav!.headers()['content-security-policy']).toContain("default-src 'self'");

      const prodBlocked = await page.evaluate(async () => {
        return new Promise<{ ran: boolean; violatedDirective: string | null }>((resolve) => {
          let settled = false;
          const finish = (violatedDirective: string | null) => {
            if (settled) return;
            settled = true;
            const win = window as unknown as { __lfProdInlineRan?: boolean };
            resolve({ ran: Boolean(win.__lfProdInlineRan), violatedDirective });
          };
          document.addEventListener(
            'securitypolicyviolation',
            (e) => finish(e.violatedDirective || e.effectiveDirective || 'script-src'),
            { once: true },
          );
          const script = document.createElement('script');
          script.textContent = 'window.__lfProdInlineRan = true;';
          document.head.appendChild(script);
          setTimeout(() => finish(null), 500);
        });
      });
      expect(prodBlocked.ran).toBe(false);
      expect(prodBlocked.violatedDirective ?? 'script-src').toMatch(/^script-src/);

      const appCookies = await page.evaluate(() => document.cookie);
      expect(appCookies).not.toMatch(/session|access_token|refresh_token|bearer/i);
    }

    const nav = await page.goto(`${probes.originA}/probe/csp-inline`);
    expect(nav).not.toBeNull();
    const headers = nav!.headers();
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains; preload');

    await expect(page.locator('#probe-heading')).toHaveText('Production CSP Probe');
    const serverInlineRan = await page.evaluate(
      () => Boolean((window as unknown as { __lfServerInlineRan?: boolean }).__lfServerInlineRan),
    );
    expect(serverInlineRan).toBe(false);

    const dynamicInline = await page.evaluate(async () => {
      return new Promise<{ ran: boolean; directive: string | null }>((resolve) => {
        let done = false;
        const settle = (directive: string | null) => {
          if (done) return;
          done = true;
          const win = window as unknown as { __lfDynamicInlineRan?: boolean };
          resolve({ ran: Boolean(win.__lfDynamicInlineRan), directive });
        };
        document.addEventListener(
          'securitypolicyviolation',
          (e) => settle(e.violatedDirective || e.effectiveDirective || 'script-src'),
          { once: true },
        );
        const s = document.createElement('script');
        s.textContent = 'window.__lfDynamicInlineRan = true;';
        document.body.appendChild(s);
        setTimeout(() => settle(null), 500);
      });
    });
    expect(dynamicInline.ran).toBe(false);
    expect(dynamicInline.directive ?? 'script-src').toMatch(/^script-src/);
  });

  test('Secure HttpOnly session cookie is invisible to document.cookie while sent on same-origin requests', async ({ page }) => {
    await page.goto(`${probes.originA}/probe/set-session-cookie`);

    const visibleCookies = await page.evaluate(() => document.cookie);
    expect(visibleCookies).toContain('lf_ui_density=compact');
    expect(visibleCookies).not.toContain('lf_session_token');
    expect(visibleCookies).not.toContain('sec_http_only_probe_token_9f8e7d');

    const echoed = await page.evaluate(async () => {
      const res = await fetch('/probe/echo-cookie', { credentials: 'same-origin' });
      return (await res.json()) as { cookieHeader: string };
    });
    expect(echoed.cookieHeader).toContain('lf_session_token=sec_http_only_probe_token_9f8e7d');
  });

  test('cross-origin page cannot read app Web Storage or inspect framed app DOM', async ({ page }) => {
    const appOrigin = `${probes.originA}/probe/csp-inline`;
    await page.goto(appOrigin);
    await page.evaluate(() => {
      localStorage.setItem('lf_ui_sidebar', 'collapsed-origin-a');
      sessionStorage.setItem('lf_tab_filter', 'unpaid-origin-a');
    });

    const originARead = await page.evaluate(() => ({
      local: localStorage.getItem('lf_ui_sidebar'),
      session: sessionStorage.getItem('lf_tab_filter'),
    }));
    expect(originARead).toEqual({
      local: 'collapsed-origin-a',
      session: 'unpaid-origin-a',
    });

    const frameTarget = encodeURIComponent(appOrigin);
    await page.goto(`${probes.originB}/cross-origin-inspector?frame=${frameTarget}`);

    const crossOriginIsolation = await page.evaluate(() => {
      const ownLocal = localStorage.getItem('lf_ui_sidebar');
      const ownSession = sessionStorage.getItem('lf_tab_filter');
      const frame = document.getElementById('target-frame') as HTMLIFrameElement | null;
      let frameStorageBlocked: boolean;
      let frameDomBlocked: boolean;
      try {
        const leaked = frame?.contentWindow?.localStorage.getItem('lf_ui_sidebar');
        frameStorageBlocked = leaked == null;
      } catch {
        frameStorageBlocked = true;
      }
      try {
        const text = frame?.contentDocument?.body?.innerText ?? '';
        frameDomBlocked = !text.includes('Production CSP Probe');
      } catch {
        frameDomBlocked = true;
      }
      return { ownLocal, ownSession, frameStorageBlocked, frameDomBlocked };
    });

    expect(crossOriginIsolation.ownLocal).toBeNull();
    expect(crossOriginIsolation.ownSession).toBeNull();
    expect(crossOriginIsolation.frameStorageBlocked).toBe(true);
    expect(crossOriginIsolation.frameDomBlocked).toBe(true);
  });

  test('cross-origin navigation sends only the origin as Referer, stripping path, query, and hash', async ({ page }) => {
    probes.lastCrossOriginReferrers.length = 0;
    const crossDestination = `${probes.originB}/echo-referrer`;
    const sensitiveSource =
      `${probes.originA}/workspaces/ws_confidential_42/invoices` +
      `?target=${encodeURIComponent(crossDestination)}&portalToken=cp_secret_probe_token#line-secret`;

    await page.goto(sensitiveSource);
    await page.locator('#cross-origin-link').click();
    await expect(page.locator('body')).toHaveText('Origin B');

    const recordedReferer = await page.locator('body').getAttribute('data-referer');
    expect(recordedReferer).toBe(`${probes.originA}/`);
    expect(recordedReferer).not.toContain('ws_confidential_42');
    expect(recordedReferer).not.toContain('cp_secret_probe_token');
    expect(recordedReferer).not.toContain('line-secret');
  });
});
