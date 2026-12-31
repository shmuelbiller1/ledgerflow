import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateErrorSignatures, processErrorDigest } from '../server/services/errorDigestService';
import { sendErrorDigestEmail } from '../server/services/emailService';
import { setMailTransportForTests } from '../server/services/mailer';

describe('Error Telemetry Digest Service (Task 3)', () => {
  test('aggregateErrorSignatures correctly groups, counts, and orders error telemetry records', () => {
    const rawTelemetry = [
      {
        message: 'Uncaught TypeError: Cannot read properties of undefined',
        source: 'frontend',
        severity: 'error',
        createdAt: '2026-09-08T10:00:00.000Z',
        url: 'https://ledgerflow.app/ledger',
        stack: 'TypeError: Cannot read properties...'
      },
      {
        message: 'Uncaught TypeError: Cannot read properties of undefined',
        source: 'frontend',
        severity: 'fatal',
        createdAt: '2026-09-08T11:30:00.000Z',
        url: 'https://ledgerflow.app/ledger'
      },
      {
        message: 'Network request failed: 504 Gateway Timeout',
        source: 'network',
        severity: 'warning',
        createdAt: '2026-09-08T09:00:00.000Z',
        url: 'https://ledgerflow.app/api/v1/tx'
      },
      {
        message: 'Uncaught TypeError: Cannot read properties of undefined',
        source: 'frontend',
        severity: 'error',
        createdAt: '2026-09-08T12:00:00.000Z',
        url: 'https://ledgerflow.app/ledger'
      }
    ];

    const result = aggregateErrorSignatures(rawTelemetry);

    assert.equal(result.totalErrors, 4, 'Total errors should equal input document count');
    assert.equal(result.uniqueErrors, 2, 'Should group into 2 unique signatures');

    // Group 1: TypeError (3 occurrences)
    const topGroup = result.groups[0];
    assert.equal(topGroup.message, 'Uncaught TypeError: Cannot read properties of undefined');
    assert.equal(topGroup.count, 3);
    assert.equal(topGroup.source, 'frontend');
    assert.equal(topGroup.severity, 'fatal', 'Severity should escalate to fatal if one occurrence was fatal');
    assert.equal(topGroup.firstSeen, '2026-09-08T10:00:00.000Z');
    assert.equal(topGroup.lastSeen, '2026-09-08T12:00:00.000Z');
    assert.ok(topGroup.sampleStack?.includes('TypeError'), 'Should retain sample stack trace');

    // Group 2: 504 Gateway Timeout (1 occurrence)
    const secondGroup = result.groups[1];
    assert.equal(secondGroup.message, 'Network request failed: 504 Gateway Timeout');
    assert.equal(secondGroup.count, 1);
    assert.equal(secondGroup.severity, 'warning');
  });

  test('processErrorDigest handles zero records gracefully without dispatching', async () => {
    const mockDb = {
      collection: () => ({
        where: () => ({
          get: async () => ({ docs: [] })
        })
      })
    };

    const result = await processErrorDigest({
      hoursBack: 24,
      recipientEmail: 'audit@ledgerflow.app',
      forceSendZero: false,
      dbOverride: mockDb
    });

    assert.equal(result.processed, true);
    assert.equal(result.totalErrors, 0);
    assert.equal(result.uniqueErrors, 0);
    assert.equal(result.delivered, false);
    assert.equal(result.recipient, 'audit@ledgerflow.app');
  });

  test('processErrorDigest aggregates from mock collection and attempts email delivery safely', async () => {
    const mockDocs = [
      {
        data: () => ({
          workspaceId: 'unauthenticated',
          message: 'PostgreSQL connection timeout',
          source: 'backend',
          severity: 'fatal',
          createdAt: new Date().toISOString()
        })
      }
    ];

    const mockDb = {
      collection: () => ({
        where: () => ({
          get: async () => ({ docs: mockDocs })
        })
      })
    };

    // When no external provider credentials exist in test env, it should not crash
    const result = await processErrorDigest({
      hoursBack: 12,
      recipientEmail: 'alerts@test.com',
      dbOverride: mockDb
    });

    assert.equal(result.processed, true);
    assert.equal(result.totalErrors, 1);
    assert.equal(result.uniqueErrors, 1);
    assert.equal(result.recipient, 'alerts@test.com');
    assert.equal(result.groups[0].message, undefined, 'raw telemetry is not returned in a digest result');
    assert.match(result.groups[0].fingerprint || '', /^[a-f0-9]{64}$/);
    assert.equal(result.groups[0].severity, 'fatal');
    // In test environment without API keys, delivered will be false and error documented
    assert.equal(result.delivered, false);
  });

  test('the unscoped digest retains signed-in users’ errors and scopes them only when requested', async () => {
    const docs = [
      { workspaceId: 'ws_alpha', userId: 'user_alpha', userEmail: 'alpha@example.test', message: 'Alpha private failure', stack: 'at alphaSecret (private.ts:1:1)', source: 'api', severity: 'error', createdAt: new Date().toISOString() },
      { workspaceId: 'ws_bravo', userId: 'user_bravo', userEmail: 'bravo@example.test', message: 'Bravo private failure', stack: 'at bravoSecret (private.ts:2:2)', source: 'api', severity: 'fatal', createdAt: new Date().toISOString() },
    ];
    const mockDb = {
      collection: () => ({
        where: () => ({
          get: async () => ({ docs: docs.map(data => ({ data: () => data })) }),
        }),
      }),
    };
    const mail: Array<{ html: string }> = [];
    setMailTransportForTests(async message => {
      mail.push({ html: message.html });
      return { delivered: true, provider: 'test', messageId: 'digest-test' };
    });
    try {
      const global = await processErrorDigest({ dbOverride: mockDb, recipientEmail: 'audit@example.test' });
      assert.equal(global.totalErrors, 2, 'the platform-owner digest includes signed-in workspace errors');
      assert.equal(global.uniqueErrors, 2);
      assert.equal(global.groups.length, 2);
      assert.deepEqual(global.groups.map(group => group.severity).sort(), ['error', 'fatal'],
        'both signed-in workspace failures remain in the platform-owner digest');
      assert.ok(global.groups.every(group => group.message === undefined && group.sampleStack === undefined && group.sampleUrl === undefined));
      assert.equal(mail.length, 1);
      assert.ok(!mail[0].html.includes('Alpha private failure'));
      assert.ok(!mail[0].html.includes('Bravo private failure'));
      assert.ok(!mail[0].html.includes('alphaSecret'));
      assert.ok(!mail[0].html.includes('bravoSecret'));
      assert.ok(!mail[0].html.includes('ws_alpha'));
      assert.ok(!mail[0].html.includes('ws_bravo'));
      assert.ok(!mail[0].html.includes('alpha@example.test'));
      assert.ok(!mail[0].html.includes('bravo@example.test'));
      const scoped = await processErrorDigest({ dbOverride: mockDb, workspaceId: 'ws_alpha', recipientEmail: 'audit@example.test' });
      assert.equal(scoped.totalErrors, 1);
      assert.equal(scoped.groups[0].severity, 'error', 'the scoped result must come from Alpha, not Bravo');
      assert.equal(scoped.groups[0].message, undefined);
      assert.equal(scoped.groups[0].sampleStack, undefined);
      assert.equal(mail.length, 2);
      assert.ok(!mail[1].html.includes('Alpha private failure'));
      assert.ok(!mail[1].html.includes('alphaSecret'));
      assert.ok(!mail[1].html.includes('Bravo private failure'));
    } finally {
      setMailTransportForTests(null);
    }
  });

  test('malformed telemetry is skipped or redacted without blocking valid errors', async () => {
    const docs = [
      { workspaceId: 'ws_alpha', message: 'Valid failure', source: 'api', severity: 'error', createdAt: new Date().toISOString() },
      { workspaceId: 'ws_alpha', message: 'Bad timestamp secret', createdAt: 'not-a-date' },
      { workspaceId: 'ws_alpha', message: 42, source: '<script>sourceSecret</script>', severity: '<b>severitySecret</b>', createdAt: new Date().toISOString() },
    ];
    const mockDb = { collection: () => ({ where: () => ({ get: async () => ({ docs: docs.map(data => ({ data: () => data })) }) }) }) };
    const mail: Array<{ html: string; text: string }> = [];
    setMailTransportForTests(async message => {
      mail.push({ html: message.html, text: message.text || '' });
      return { delivered: true as const, provider: 'test' as const };
    });
    try {
      const result = await processErrorDigest({ dbOverride: mockDb, recipientEmail: 'audit@example.test', hoursBack: Number.POSITIVE_INFINITY });
      assert.equal(result.processed, true);
      assert.equal(result.totalErrors, 2, 'the invalid timestamp is skipped; malformed message metadata is safe');
      const rendered = `${mail[0]?.html || ''}\\n${mail[0]?.text || ''}`;
      for (const secret of ['Bad timestamp secret', 'sourceSecret', 'severitySecret', '<script>', '<b>']) {
        assert.ok(!rendered.includes(secret), `digest rendered ${secret}`);
      }
      assert.ok(result.groups.every(group => group.message === undefined && group.sampleStack === undefined && group.sampleUrl === undefined));
    } finally {
      setMailTransportForTests(null);
    }
  });

  test('the outbound error renderer accepts no raw group fields or markup', async () => {
    const mail: Array<{ html: string; text: string; subject: string }> = [];
    setMailTransportForTests(async message => {
      mail.push({ html: message.html, text: message.text || '', subject: message.subject || '' });
      return { delivered: true as const, provider: 'test' as const };
    });
    try {
      await sendErrorDigestEmail({
        toEmail: 'audit@example.test', periodHours: 24, totalErrors: 1, uniqueErrors: 1,
        subject: 'messageSecret https://private.invalid/urlSecret ws_tenantSecret',
        groups: [{
          fingerprint: '<script>fingerprintSecret</script>', message: 'messageSecret', count: '<img src=x onerror=countSecret>' as never,
          source: '<script>sourceSecret</script>', severity: '<b>severitySecret</b>', firstSeen: 'bad', lastSeen: 'bad',
          sampleStack: 'stackSecret', sampleUrl: 'https://private.invalid/urlSecret',
        }],
      });
      const rendered = `${mail[0]?.html || ''}\\n${mail[0]?.text || ''}`;
      assert.match(rendered, /Redacted error signature/);
      for (const secret of ['fingerprintSecret', 'messageSecret', 'countSecret', 'sourceSecret', 'severitySecret', 'stackSecret', 'urlSecret', 'ws_tenantSecret', '<script>', '<img']) {
        assert.ok(!rendered.includes(secret), `renderer exposed ${secret}`);
      }
      assert.ok(!mail[0]?.subject?.includes('messageSecret'), 'the subject is generated, not copied from a caller');
    } finally {
      setMailTransportForTests(null);
    }
  });

  test('PostgreSQL scoped digest selects one tenant and keeps raw telemetry out of mail', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, async () => {
    const { Firestore } = await import('../server/db/pgFirestore');
    const db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const alpha = `ws_error_alpha_${suffix}`;
    const bravo = `ws_error_bravo_${suffix}`;
    const ids = [`error_${suffix}_alpha`, `error_${suffix}_bravo`];
    const mail: Array<{ html: string; text: string }> = [];
    setMailTransportForTests(async message => {
      mail.push({ html: message.html, text: message.text });
      return { delivered: true, provider: 'test', messageId: 'postgres-digest-test' };
    });
    try {
      const createdAt = new Date().toISOString();
      await db.collection('errorLogs').doc(ids[0]).set({
        workspaceId: alpha, message: 'Alpha private failure', stack: 'at alphaSecret (private.ts:1:1)',
        url: 'https://alpha.invalid/private', source: 'api', severity: 'error', createdAt,
      });
      await db.collection('errorLogs').doc(ids[1]).set({
        workspaceId: bravo, message: 'Bravo private failure', stack: 'at bravoSecret (private.ts:2:2)',
        url: 'https://bravo.invalid/private', source: 'api', severity: 'fatal', createdAt,
      });
      const result = await processErrorDigest({ dbOverride: db, workspaceId: alpha, recipientEmail: 'audit@example.test' });
      assert.equal(result.totalErrors, 1, 'the other tenant row is not included');
      assert.equal(result.groups.length, 1);
      assert.equal(result.groups[0].severity, 'error', 'the scoped result came from Alpha, not Bravo');
      assert.equal(result.groups[0].message, undefined);
      assert.equal(result.groups[0].sampleStack, undefined);
      assert.equal(result.groups[0].sampleUrl, undefined);
      assert.match(result.groups[0].fingerprint || '', /^[a-f0-9]{64}$/);
      assert.equal(mail.length, 1);
      const rendered = `${mail[0].html}\n${mail[0].text}`;
      for (const privateValue of ['Alpha private failure', 'Bravo private failure', 'alphaSecret', 'bravoSecret', 'alpha.invalid', 'bravo.invalid']) {
        assert.ok(!rendered.includes(privateValue), `digest rendered ${privateValue}`);
      }
    } finally {
      setMailTransportForTests(null);
      await db.pool.query('delete from public."errorLogs" where id = any($1::text[])', [ids]).catch(() => {});
      await db.terminate();
    }
  });

  test('sendErrorDigestEmail throws NO_EMAIL_SERVICE_CONFIGURED when no credentials are provided', async () => {
    const originalResend = process.env.RESEND_API_KEY;
    const originalPostmark = process.env.POSTMARK_SERVER_TOKEN;
    const originalSendGrid = process.env.SENDGRID_API_KEY;

    try {
      delete process.env.RESEND_API_KEY;
      delete process.env.POSTMARK_SERVER_TOKEN;
      delete process.env.SENDGRID_API_KEY;

      await assert.rejects(
        async () => {
          await sendErrorDigestEmail({
            toEmail: 'ops@ledgerflow.app',
            periodHours: 24,
            totalErrors: 1,
            uniqueErrors: 1,
            groups: [
              {
                message: 'Test Error',
                count: 1,
                source: 'test',
                firstSeen: '2026-09-08T00:00:00Z',
                lastSeen: '2026-09-08T00:00:00Z'
              }
            ]
          });
        },
        /NO_EMAIL_SERVICE_CONFIGURED/
      );
    } finally {
      if (originalResend) process.env.RESEND_API_KEY = originalResend;
      if (originalPostmark) process.env.POSTMARK_SERVER_TOKEN = originalPostmark;
      if (originalSendGrid) process.env.SENDGRID_API_KEY = originalSendGrid;
    }
  });
});
