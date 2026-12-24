import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { serverSentences, serverSentencesIn } from '../../scripts/i18n-server-sentences';
import { classifyError } from '../lib/errorRemedies';
import { ServerCommandError, commandErrorMessage, runCommand } from '../lib/runCommand';
import enAnswers from '../locales/en/server-answers.json' with { type: 'json' };
import heAnswers from '../locales/he/server-answers.json' with { type: 'json' };
import enNotices from '../locales/en/notices.json' with { type: 'json' };
import heNotices from '../locales/he/notices.json' with { type: 'json' };
import { noticeIn, personLanguage } from '../server/services/noticeWords';
import { serverAnswer, serverAnswersReady, serverWords } from '../locales/serverAnswer';
import { setChosenLanguage } from '../locales/table';

/**
 * The server answers in English; a person who reads the app in Hebrew sees the row of `server-answers` with the same
 * English. So every sentence the server can refuse with needs a row, and a new one fails here until it has Hebrew.
 */
describe('every answer of the server has its Hebrew', () => {
  test('each sentence in the server code has a row', () => {
    const rows = new Set<string>([...Object.values(enAnswers), ...Object.values(enNotices)]);
    const missing = [...serverSentences()].filter(([sentence]) => !rows.has(sentence)).map(([sentence, files]) => `${files[0]}: ${sentence}`);
    assert.deepEqual(missing, [], 'add a row to src/locales/en/server-answers.json and its Hebrew to he/server-answers.json');
  });

  test('the scanner reads the ways a refusal is written (so the check above can fail)', () => {
    assert.deepEqual(serverSentencesIn('x.ts', `
      throw new HttpError(409, \`Invoice \${id} is already paid\`);
      sendError(res, 'Choose a customer first.', 400);
      z.string().min(1, 'Enter the name');
      const lineRefusal = (n: number) => n > 1 ? 'Too many lines here' : null;
      problems.push('the total is wrong');
      logger.warn('nobody reads this line');
      const audit = { action: 'item.kept', description: \`Kept the item "\${item.name}"\` };
      const steps = { next: [{ command: 'payment.receive', label: 'Record a payment' }] };
    `), ['Invoice {id} is already paid', 'Choose a customer first', 'Enter the name', 'Too many lines here', 'the total is wrong', 'Kept the item "{name}"', 'Record a payment']);
  });

  test('what the bell says is in `notices`, where the server finds it for the email', () => {
    const rows = new Set<string>(Object.values(enNotices));
    assert.deepEqual([...serverSentences('notices').keys()].filter(sentence => !rows.has(sentence)), []);
  });

  test('no row is without Hebrew letters', () => {
    const blank = Object.entries({ ...heAnswers, ...heNotices }).filter(([, text]) => !/[\u05d0-\u05ea]/.test(text)).map(([id]) => id);
    assert.deepEqual(blank, []);
  });
});

describe('an answer is read in the language of the screen', () => {
  beforeEach(async () => { setChosenLanguage('he'); await serverAnswersReady(); });
  afterEach(() => setChosenLanguage('en'));

  const HEBREW: [string, string][] = [
    ['Only owners, accountants and bookkeepers deliver goods.', 'רק בעלים, רואי חשבון ומנהלי חשבונות מספקים סחורה.'],
    // a value in its place, and a word of the server's own inside the sentence
    ['The invoice is paid; only open invoices can be written off', 'החשבונית במצב שולם; אפשר למחוק רק חשבוניות פתוחות'],
    ['Only owner or accountant can close a period', 'רק בעלים או רואה חשבון יכולים לבצע סגירת תקופה'],
    // a sentence inside a sentence, a start the server adds, a code in front
    ['Forbidden access: That customer is not in this workspace', 'אין הרשאה: הלקוח הזה אינו בסביבת העבודה הזו'],
    ['CONFLICT: These books cannot move yet: there is stock on hand; a month is closed. Nothing was changed.', 'עדיין אי אפשר להעביר את הספרים האלה: יש מלאי; יש חודש סגור. דבר לא השתנה.'],
    // counts and lists
    ['"Acme Ltd" is used by 2 invoices, 1 payment and 3 ledger entries: archive it instead (those records keep it).',
      '"Acme Ltd" נמצא בשימוש ב-2 חשבוניות, תשלום 1 ו-3 פקודות: אפשר להעביר אותו לארכיון במקום זאת (הרשומות האלה ישמרו אותו).'],
    // the checks of a form
    ['Validation Error: lines.0.amountCents: Invalid input: expected number, received string', 'שגיאת אימות: lines.0.amountCents: הערך אינו תקין: צפוי מספר, התקבל טקסט'],
    // what the history says was done
    ['Merged "4000 Sales" into "4100 Services": 12 records moved', '"4000 Sales" מוזג לתוך "4100 Services": הועברו 12 רשומות'],
    // a name stays as it was typed, even when it is also a word of the server's
    ['Bill owes $30.00; it was due on 2026-12-01', 'Bill: לתשלום $30.00; מועד התשלום היה 2026-12-01'],
  ];
  for (const [english, hebrew] of HEBREW) {
    test(english, () => {
      assert.equal(serverAnswer(english), hebrew);
      assert.equal(serverWords(hebrew), english, 'code that decides by the wording still gets the English');
    });
  }

  test('a sentence no row holds is shown as it came, and nothing is no answer', () => {
    assert.equal(serverAnswer('zygote not hatched yet'), 'zygote not hatched yet');
    for (const nothing of [undefined, null, '', '  ', { message: 'x' }]) assert.equal(serverAnswer(nothing), '');
  });

  test('in English the answer is not touched', () => {
    setChosenLanguage('en');
    assert.equal(serverAnswer('Invoice not found.'), 'Invoice not found.');
  });

  test('a refused call carries the Hebrew sentence, and is still recognised', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ message: 'That customer is not in this workspace' }), { status: 404 }));
    const error = await runCommand({ path: '/api/v1/x', token: null }).then(() => undefined, (caught: unknown) => caught);
    assert.ok(error instanceof ServerCommandError);
    assert.equal(error.message, 'הלקוח הזה אינו בסביבת העבודה הזו');
    assert.equal(commandErrorMessage(error, 'he'), 'הלקוח הזה אינו בסביבת העבודה הזו');
  });

  test('a rule that reads the wording works on a Hebrew answer', () => {
    const shown = serverAnswer('Someone else approves a bill you entered');
    assert.match(shown, /[\u05d0-\u05ea]/);
    assert.equal(classifyError(new Error(shown)), 'billApprovalSecondPerson');
  });
});

describe('an email is in the language the person last chose in the app', () => {
  test('the choice is read from the screen setup their profile keeps', () => {
    assert.equal(personLanguage({ layoutPreferences: { values: { lf_language: 'he' } } }), 'he');
    for (const nobody of [undefined, {}, { layoutPreferences: { values: { lf_language: 'xx' } } }]) assert.equal(personLanguage(nobody), 'en');
  });

  test('a notice, with its two sentences and a word where no name is known', () => {
    const notice = { title: 'Someone was made an owner', message: 'A member made member u1 an owner (before: accountant). Owners can change everything, including who has access. If this was not you or someone you expected, open Settings → Security, sign out other sessions and change your password.' };
    assert.deepEqual(noticeIn('en', notice), notice);
    const hebrew = noticeIn('he', notice);
    assert.equal(hebrew.title, 'מישהו הוגדר כבעלים');
    assert.equal(hebrew.message, 'החבר u1 הוגדר כבעלים על ידי חבר (קודם: רואה חשבון). בעלים יכולים לשנות הכול, כולל מי מקבל גישה. אם זה לא הייתם אתם או מישהו שציפיתם לו, יש לפתוח הגדרות ← אבטחה, לנתק את שאר ההתחברויות ולשנות את הסיסמה.');
    assert.equal(noticeIn('he', { title: 'Payment received: $5.00', message: 'The customer paid $5.00 on 2026-12-01.' }).message, 'התקבל תשלום של $5.00 מאת הלקוח ב-2026-12-01.');
  });
});
