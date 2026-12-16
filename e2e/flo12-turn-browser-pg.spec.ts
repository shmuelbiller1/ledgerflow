import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mountJourney } from './support/journeyFixture';
import { floTurnJourneyServer } from './support/floTurnJourneyServer';

/**
 * FLO-12 unmocked browser-to-PostgreSQL failure journey.
 *
 * The browser talks to a real Express server that mounts the production `createSandboxPersonRouter`
 * against isolated test PostgreSQL (no HTTP stub at the boundary). The scripted model client drafts
 * a reminder task — which commits to the sandbox in PostgreSQL — and returns a text answer, but the
 * turn's reply storage is then failed (a controlled fault injection, the same technique the FLO-12
 * idempotency suite uses), so `completeTurn` throws after the draft committed and the handler answers
 * 503 `TURN_UNCERTAIN` — the recovery state a dropped connection produces. The spec asserts the
 * browser warns, shows the committed draft, posts the turn exactly once with a stable turn id, and
 * that a retry (a new turn id) recovers with the answer. No real money is posted and no real
 * notification is sent.
 */
test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

for (const width of [390, 1280]) test(`FLO-12 an interrupted Flo turn warns and shows the saved draft, then a retry recovers at ${width}px`, async ({ page }) => {
  test.setTimeout(120_000);
  const databaseUrl = process.env.LF_TEST_DATABASE_URL;
  if (process.env.CI) expect(databaseUrl, 'CI must run this against the real test Postgres').toBeTruthy();
  test.skip(!databaseUrl, 'Requires isolated test Postgres; set LF_TEST_DATABASE_URL and run db:test-setup.');
  await page.setViewportSize({ width, height: 844 });
  const workspaceId = `flo12-turn-${randomUUID()}`;
  const server = await floTurnJourneyServer(workspaceId);
  try {
    // Proxy every /api/** call to the real server. Register it before mountJourney so it is active
    // before Copilot's mount effect fires its first sandbox-list request, then register it again
    // after mountJourney (which adds its own /api/** stub) so this proxy is the last-registered
    // handler and wins — the first request must reach the real server, not the fixture's `{}` stub.
    // route.fetch() is the context-correct way to proxy inside a route handler: it reuses the route's
    // own request context (page.request.fetch can misbehave when called from inside a handler).
    const proxyApi = async (route: { fetch: (opts: { url: string; method: string; headers: Record<string, string>; postData?: Buffer }) => Promise<{ status: number }>; fulfill: (opts: { response: unknown }) => Promise<void>; request: () => { url: string; method: string; headers: () => Record<string, string>; postDataBuffer: () => Buffer | null } }) => {
      try {
        const req = route.request(), url = new URL(req.url());
        const response = await route.fetch({
          url: `${server.base}${url.pathname}${url.search}`,
          method: req.method(),
          headers: req.headers(),
          postData: req.postDataBuffer() ?? undefined,
        });
        await route.fulfill({ response });
      } catch (err) {
        // Surface a proxy failure as a real response instead of letting the request hang until
        // waitForResponse times out — the test then fails on a clear status, not a mystery timeout.
        await route.fulfill({ status: 502, json: { status: 'error', code: 'JOURNEY_PROXY_FAILED', message: String(err) } });
      }
    };
    await page.route('**/api/**', proxyApi);
    const { errors } = await mountJourney(page, { workspaceId, ledger: {}, mounts: [{ module: '/src/components/intelligence/Copilot.tsx' }] });
    await page.route('**/api/**', proxyApi);
    // The server pre-opened a sandbox; the Copilot lists and selects it.
    await expect(page.getByLabel('Draft workspace')).toBeVisible();
    // Capture EVERY turn POST the browser sends (registered before the first click) so the count and
    // identity assertions below genuinely verify the no-reposting guarantee: a single waitForResponse
    // resolves only once per click and would miss an accidental repost during recovery (Codex review).
    const turnPosts: Array<{ turnId: string }> = [];
    page.on('request', req => {
      if (req.method() !== 'POST' || !new URL(req.url()).pathname.endsWith('/assistant/turn')) return;
      let turnId = '';
      try { turnId = (req.postDataJSON() as { turnId?: string } | undefined)?.turnId ?? ''; } catch { /* non-JSON body */ }
      turnPosts.push({ turnId });
    });
    await page.getByLabel('Your question').fill('Create all reminder tasks for overdue invoices.');
    await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/assistant/turn')),
      page.getByRole('button', { name: 'Send question' }).click(),
    ]);
    // The turn drafted a task (committed to PostgreSQL) and then the model threw: 503 TURN_UNCERTAIN.
    await expect(page.getByRole('alert')).toContainText(/draft.*before retrying/i);
    // The committed draft is reloaded from PostgreSQL and shown for review.
    await expect(page.getByRole('heading', { name: /Waiting for you: 1 change/i })).toBeVisible();
    // .first(): the title also appears inside the step's list item, so a regex would match both
    // and trip Playwright's strict-mode; the step's own title element is the first match.
    await expect(page.getByText(/Chase overdue invoice/).first()).toBeVisible();
    // Exactly one turn was posted, with a stable turn id.
    expect(turnPosts).toHaveLength(1);
    expect(turnPosts[0].turnId).toMatch(/^[0-9a-f-]{36}$/);
    // A retry is a new turn (a new id) and recovers with the answer; the draft is not reposted.
    await page.getByLabel('Your question').fill('Can you confirm the reminder is ready?');
    await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/assistant/turn')),
      page.getByRole('button', { name: 'Send question' }).click(),
    ]);
    await expect(page.getByText('The reminder task is ready for review.')).toBeVisible();
    expect(turnPosts).toHaveLength(2);
    expect(turnPosts[1].turnId).not.toEqual(turnPosts[0].turnId);
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});
