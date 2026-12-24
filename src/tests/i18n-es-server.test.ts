import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';
import { emailsRows, emailsWords } from '../locales/both/emails';
import { readText, registerAreaText, setChosenLanguage } from '../locales/table';
import { serverAnswer, serverAnswersReady, serverWords } from '../locales/serverAnswer';
import { noticeIn } from '../server/services/noticeWords';
import { serverAnswerIn } from '../server/services/serverAnswers';
import { localizeApiJson, requestedApiLanguage } from '../server/http/localizeApiResponses';
import { describeRefusalCode, loadRefusalWords } from '../lib/refusalCodes';
import { describePaymentRefusal } from '../lib/paymentRefusals';
import { describeError } from '../lib/errorRemedies';
import { DEFAULT_ES_TEMPLATES, DEFAULT_HE_TEMPLATES, DEFAULT_TEMPLATES, defaultTemplateForLanguage, renderEmail, resolveTemplate } from '../lib/emailTemplates';
import { buildOnboardingEmails } from '../lib/onboardingEmails';
import { emailInvoice } from '../server/services/documentEmailService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { MemoryDb } from './helpers/commandTestUtils';
import { pdfText } from './helpers/pdfText';

afterEach(() => {
  setChosenLanguage('en');
  setMailTransportForTests(null);
});

describe('Spanish on the server, in refusals and in emails', () => {
  test('the bundled loader reads Spanish columns without Vite glob or files beside the bundle', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-es-bundle-'));
    try {
      const result = esbuild.buildSync({
        stdin: {
          contents: `import { loadAreaText, isAreaLoaded } from './src/locales/load.ts';
import { readText, setChosenLanguage } from './src/locales/table.ts';
void (async () => {
  await loadAreaText('es', 'server-answers');
  setChosenLanguage('es');
  console.log(JSON.stringify({ loaded: isAreaLoaded('es', 'server-answers'), text: readText('server-answers', 'server.apiRouteFound', { originalUrl: '/x' }, 'es') }));
})();`,
          resolveDir: process.cwd(),
          loader: 'ts',
          sourcefile: 'bundle-proof.ts',
        },
        bundle: true,
        platform: 'node',
        format: 'cjs',
        write: false,
        logLevel: 'silent',
      });
      const file = path.join(dir, 'proof.cjs');
      fs.writeFileSync(file, result.outputFiles[0].text);
      const out = JSON.parse(execFileSync(process.execPath, [file], { encoding: 'utf8' }));
      assert.deepEqual(out, { loaded: true, text: 'Ruta de API no encontrada: /x' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the server translates its answer and refusal text only when Spanish is requested', () => {
    assert.equal(serverAnswerIn('API route not found: /x', 'es'), 'Ruta de API no encontrada: /x');
    assert.equal(serverAnswerIn('format must be json, csv, or xlsx', 'es'), 'format debe ser json, csv o xlsx');
    assert.equal(serverAnswerIn('API route not found: /x', 'en'), 'API route not found: /x');
    assert.deepEqual(localizeApiJson({ status: 'error', code: 'NOT_FOUND', message: 'Workspace not found' }, 'es'),
      { status: 'error', code: 'NOT_FOUND', message: 'Espacio de trabajo no encontrado' });
    assert.equal(requestedApiLanguage({ query: { locale: 'es' }, get: () => undefined, headers: {} } as never), 'es');
    assert.equal(requestedApiLanguage({ query: {}, get: () => undefined, headers: {} } as never), null);
  });

  test('a Spanish reader gets a Spanish server answer, and an unknown sentence stays English', async () => {
    setChosenLanguage('es');
    await serverAnswersReady();
    const english = 'Workspace not found';
    assert.equal(serverAnswer(english), 'Espacio de trabajo no encontrado');
    assert.equal(serverWords('Espacio de trabajo no encontrado'), english);
    assert.equal(serverAnswer('zygote not hatched yet'), 'zygote not hatched yet', 'a missing Spanish row falls back to English');
  });

  test('a Spanish reader gets Spanish refusal words; Hebrew is the same as before', async () => {
    await loadRefusalWords();
    assert.deepEqual(describeRefusalCode('NOT_FOUND', '', 'es'), {
      title: 'Ese registro ya no existe',
      remedy: 'Puede que se haya eliminado o movido. Actualiza la página y búscalo de nuevo.',
    });
    assert.equal(describeError(new Error('The period is locked'), undefined, 'es').title, 'Esa fecha está en un periodo cerrado');
    assert.equal(describePaymentRefusal(new Error('Overpayment not allowed: x'), 'es').title, 'El importe asignado es mayor que el saldo del documento');

    assert.deepEqual(describeRefusalCode('NOT_FOUND', '', 'he'), {
      title: 'הרשומה כבר לא קיימת',
      remedy: 'ייתכן שנמחקה או הועברה. יש לרענן את הדף ולחפש אותה שוב.',
    });
    assert.equal(describeError(new Error('The period is locked'), undefined, 'he').title, 'התאריך נמצא בתקופה סגורה');
    assert.equal(describePaymentRefusal(new Error('Overpayment not allowed: x'), 'he').title, 'הסכום שהוקצה גבוה מיתרת המסמך');
  });

  test('a Spanish reader gets Spanish default emails, and Hebrew keeps its templates', () => {
    assert.equal(DEFAULT_ES_TEMPLATES.invoice.subject, 'Factura {{number}} de {{company}}');
    assert.deepEqual(defaultTemplateForLanguage('invoice', 'es'), DEFAULT_ES_TEMPLATES.invoice);
    assert.deepEqual(resolveTemplate('invoice', undefined, 'es'), DEFAULT_ES_TEMPLATES.invoice);
    assert.match(renderEmail(DEFAULT_ES_TEMPLATES.invoice, { company: 'Acme', customer: 'Ana', number: 'F-1', amount: '10 €', due_date: '2026-12-31', link: 'https://example.test/i/1' }, { language: 'es' }).html, /Ver factura/);
    assert.equal(renderEmail(DEFAULT_ES_TEMPLATES.invoice, {}, { language: 'es' }).dir, 'ltr');

    assert.deepEqual(defaultTemplateForLanguage('invoice', 'he'), DEFAULT_HE_TEMPLATES.invoice);
    assert.deepEqual(resolveTemplate('invoice', undefined, 'he'), DEFAULT_HE_TEMPLATES.invoice);
    assert.equal(DEFAULT_TEMPLATES.invoice.subject, 'Invoice {{number}} from {{company}}');
    assert.equal(renderEmail(DEFAULT_HE_TEMPLATES.invoice, {}, { language: 'he' }).dir, 'rtl');
  });

  test('onboarding emails carry Spanish copy beside the unchanged English and Hebrew', () => {
    const [day1] = buildOnboardingEmails({ ownerName: 'Ana', workspaceName: 'Libros', appOrigin: 'https://app.example' });
    assert.equal(day1.byLanguage.es.subject, emailsWords.t('onboardingEmails.subjectEn', { books: 'Libros' }, 'es'));
    assert.match(day1.byLanguage.es.plainText, /Confirma tu moneda/);
    assert.equal(day1.plainTextHe, day1.byLanguage.he.plainText);
    assert.equal(day1.subjectHe, day1.byLanguage.he.subject);
  });

  test('an explicit Spanish email override reaches the invoice PDF attachment', async () => {
    const outbox: MailMessage[] = [];
    setMailTransportForTests(async msg => {
      outbox.push(msg);
      return { delivered: true, provider: 'test', messageId: 'msg_es' };
    });
    const db = new MemoryDb();
    await db.collection('workspaces').doc('ws_es').set({
      id: 'ws_es', uid: 'u_owner', name: 'Libros', currency: 'EUR', timezone: 'UTC',
      members: ['u_owner'], roles: { u_owner: 'owner' },
    });
    await db.collection('customers').doc('c_en').set({
      id: 'c_en', workspaceId: 'ws_es', name: 'English Co', email: 'ap@example.test',
    });
    await db.collection('invoices').doc('inv_es').set({
      id: 'inv_es', workspaceId: 'ws_es', customerId: 'c_en', customerName: 'English Co', number: 'F-1',
      amountCents: 1000, currency: 'EUR', status: 'sent', date: '2026-12-01', dueDate: '2026-12-31',
    });

    await emailInvoice(db as never, {
      workspaceId: 'ws_es', uid: 'u_owner', invoiceId: 'inv_es', template: 'invoice', language: 'es', baseUrl: 'https://app.example.test',
    });

    assert.equal(outbox.length, 1);
    assert.match(outbox[0].subject, /Factura F-1 de Libros/);
    const pdf = outbox[0].attachments?.[0]?.content as Buffer;
    assert.match(pdfText(pdf), /Factura/);
    assert.doesNotMatch(pdfText(pdf), /Invoice/);
  });

  test('notices and rows without Spanish fall back to English', () => {
    const notice = noticeIn('es', {
      title: 'Someone was made an owner',
      message: 'A member made member u1 an owner (before: accountant). Owners can change everything, including who has access. If this was not you or someone you expected, open Settings → Security, sign out other sessions and change your password.',
    });
    assert.equal(notice.title, 'Alguien fue nombrado propietario');
    assert.match(notice.message, /^Un miembro/);
    const missing = { title: 'zygote not hatched yet', message: 'nothing here has a row' };
    assert.deepEqual(noticeIn('es', missing), missing);
    registerAreaText('en', 'test-es-fallback', { greeting: 'Hello' });
    registerAreaText('es', 'test-es-fallback', {});
    assert.equal(readText('test-es-fallback', 'greeting', undefined, 'es'), 'Hello');
    assert.equal(emailsRows['emailTemplates.invoice.subject'].en, DEFAULT_TEMPLATES.invoice.subject);
  });
});
