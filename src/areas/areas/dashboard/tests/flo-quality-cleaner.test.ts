import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowlistMetadata, cleanForStorage, cleanTrace, placeholdersIn, sanitizeTraceEvent,
} from '../lib/floQuality/cleaner';

const books = {
  customers: ['Acme Ltd', 'Beta Corp'],
  vendors: ['Office Mart'],
  accounts: ['Cash', 'Bank', 'Office costs'],
  projects: ['Website rebuild'],
  documentNumbers: ['INV-1003', 'B-203'],
};

test('places the books’ own records first, then patterns, in English', () => {
  const cleaned = cleanTrace({
    text: {
      question: 'Did Acme Ltd pay INV-1003 for $4,500.00 on 2026-09-19?',
      answer: 'Yes — email billing@acme.test or call +1 415-555-0134.',
    },
    books,
    amountCents: [450_000],
        currency: 'USD',
  });
  assert.match(cleaned.text, /\[CUSTOMER_1\]/);
  assert.match(cleaned.text, /\[INVOICE_1\]/);
  assert.match(cleaned.text, /\[AMOUNT_1\]/);
  assert.match(cleaned.text, /\[DATE_1\]/);
  assert.match(cleaned.text, /\[EMAIL_1\]/);
  assert.match(cleaned.text, /\[PHONE_1\]/);
  for (const raw of ['Acme Ltd', 'INV-1003', '4,500.00', '2026-09-19', 'billing@acme.test', '415-555-0134']) {
    assert.ok(!cleaned.text.includes(raw), `raw value leaked: ${raw}`);
  }
});

test('does not mask a book name that is only a common English word', () => {
  const cleaned = cleanTrace({
    text: { question: 'The invoice from Acme Ltd is the one to check.' },
    books: { customers: ['The', 'Acme Ltd'] },
  });
  assert.match(cleaned.text, /The/, 'a common word at the start is left alone');
  assert.match(cleaned.text, /the one/, 'a common word in the sentence is left alone');
  assert.ok(!cleaned.text.includes('Acme Ltd'));
  assert.match(cleaned.text, /\[CUSTOMER_1\]/);
  assert.deepEqual(cleaned.placeholdersByType, { CUSTOMER: 1 }, 'only the real name is masked');
});

test('masks a customer called May, while an ordinary English “the” in a sentence is still left alone', () => {
  const cleaned = cleanTrace({
    text: { question: 'May paid the invoice. The total is ready.' },
    books: { customers: ['May', 'The'] },
  });
  assert.ok(!cleaned.text.includes('May'), 'the customer name May is masked');
  assert.match(cleaned.text, /\[CUSTOMER_1\]/);
  assert.match(cleaned.text, /the invoice/, 'lowercase the is left alone');
  assert.match(cleaned.text, /The total/, 'sentence-start The is left alone');
  assert.deepEqual(cleaned.placeholdersByType, { CUSTOMER: 1 }, 'only May is masked');
});

test('masks names with digits or punctuation, even when a word in them is common', () => {
  const cleaned = cleanTrace({
    text: { question: 'Check US1234567, IT-42 and The 42. The total is ready.' },
    books: { customers: ['US1234567', 'IT-42', 'The 42', 'The'] },
  });
  for (const raw of ['US1234567', 'IT-42', 'The 42']) assert.ok(!cleaned.text.includes(raw), `raw value leaked: ${raw}`);
  assert.match(cleaned.text, /The total/, 'the common word The stays readable');
  assert.deepEqual(cleaned.placeholdersByType, { CUSTOMER: 3 });
});

test('keeps one placeholder per distinct value inside a trace, so arithmetic stays readable', () => {
  const cleaned = cleanTrace({
    text: { answer: 'Office costs rose: 1,800.00 - 800.00 = 1,000.00, then 1,800.00 again.' },
    amountCents: [180_000, 80_000, 100_000],
    currency: 'USD',
  });
  assert.match(cleaned.text, /\[AMOUNT_1\] - \[AMOUNT_2\] = \[AMOUNT_3\], then \[AMOUNT_1\] again/);
  assert.deepEqual(cleaned.placeholdersByType, { AMOUNT: 3 });
});

test('removes credentials and payment cards entirely — they never become placeholders', () => {
  const cleaned = cleanTrace({
    text: {
      answer: 'Use api_key=sk_live_51H8xyzABCdef123456 and card 4111 1111 1111 1111. Bearer abcdefghijklmnop1234567890.',
    },
  });
  assert.equal(cleaned.credentialsRemoved, 3);
  assert.doesNotMatch(cleaned.text, /sk_live|4111|Bearer|abcdefghijklmnop/);
  assert.equal(placeholdersIn(cleaned.text).length, 0, 'a credential must not leave a placeholder behind');
});

test('cleans Hebrew and mixed Hebrew/English text', () => {
  const cleaned = cleanTrace({
    text: {
      question: 'האם Acme Ltd שילמה את INV-1003 בסך 4,500.00 ₪? הטלפון 050-123-4567 ות.ז 123456782.',
      answer: 'כן. Office Mart שלחה חשבונית B-203. חשבון Bank מושפע.',
    },
    books,
    amountCents: [450_000],
    currency: 'ILS',
  });
  assert.match(cleaned.text, /\[CUSTOMER_1\]/);
  assert.match(cleaned.text, /\[INVOICE_1\]/);
  assert.match(cleaned.text, /\[AMOUNT_1\]/);
  assert.match(cleaned.text, /\[PHONE_1\]/);
  assert.match(cleaned.text, /\[GOV_ID_1\]/);
  assert.match(cleaned.text, /\[VENDOR_1\]/);
  assert.match(cleaned.text, /\[BILL_1\]/);
  assert.match(cleaned.text, /\[ACCOUNT_1\]/);
  for (const raw of ['Acme Ltd', 'INV-1003', '4,500.00', '050-123-4567', '123456782', 'Office Mart', 'B-203']) {
    assert.ok(!cleaned.text.includes(raw), `raw value leaked: ${raw}`);
  }
  assert.match(cleaned.text, /האם/, 'ordinary Hebrew words stay readable');
});

test('a cleaner failure means metadata only, never raw text', () => {
  const ok = cleanForStorage({ text: { question: 'hello' }, books });
  assert.equal(ok.mode, 'cleaned');
  if (ok.mode === 'cleaned') assert.equal(ok.cleaned.text, 'Question: hello');
  const failed = cleanForStorage({ text: { question: 42 as unknown as string } });
  assert.deepEqual(failed, { mode: 'metadata-only', errorCode: 'CLEANING_FAILED' });
});

test('tools never hand their arguments or results to storage', () => {
  const sanitized = sanitizeTraceEvent({
    executionId: 'exec-1',
    toolCalls: [{ name: 'get_record', arguments: { id: 'inv_1' }, result: { totalCents: 450_000 } }],
    arguments: { question: 'secret' },
    result: 'customer name',
    apiKey: 'sk_live_123',
    nested: { token: 'abc', model: 'gpt-6-luna' },
  });
  assert.deepEqual(sanitized, { executionId: 'exec-1', nested: { model: 'gpt-6-luna' } });
  assert.equal(JSON.stringify(sanitized).includes('450000'), false);
});

test('the metadata allowlist keeps only known keys and primitives', () => {
  const allowed = allowlistMetadata({
    executionId: 'exec-1', path: 'model', modelCalls: 2, toolsCalled: ['run_report'],
    question: 'what are my sales?', answerCents: 120_000, nested: { a: 1 }, token: 'abc',
  });
  assert.deepEqual(allowed, { executionId: 'exec-1', path: 'model', modelCalls: 2, toolsCalled: ['run_report'] });
});

test('removes plain bank and routing numbers named as such, and keeps account codes, dates and amounts', () => {
  const clean = (question: string) => cleanTrace({ text: { question } }).text;
  for (const [question, number] of [
    ['bank account 12345678', '12345678'], ['account no. 000123456789', '000123456789'], ['Account no. 12-345-678901', '12-345-678901'],
    ['routing 021000021', '021000021'], ['sort code 20-00-00', '20-00-00'], ['חשבון בנק 1234567', '1234567'],
    ['my account number is 12345678', '12345678'], ['bank account number is 12345678', '12345678'], ['account_number=12345678', '12345678'],
    ['accountNumber: 12345678', '12345678'], ['Account Number - 12345678', '12345678'], ['account #: 12345678', '12345678'],
    ['להעביר לחשבון 12345678', '12345678'], ['Account:\n12345678', '12345678'],
    ['"account_number": "12345678"', '12345678'], ["חשבון מס' 12345678", '12345678'], ['account number was 12345678', '12345678'],
  ]) {
    const text = clean(question);
    assert.ok(!text.includes(number), `${question} -> ${text}`);
    assert.match(text, /\[BANK_ACCOUNT_1\]/);
  }
  assert.match(clean('account 4000 Sales'), /account 4000 Sales/);
  assert.match(clean('account 4000 2026'), /account 4000 2026/);
  assert.match(clean('account 4000-100'), /account 4000-100/);
  assert.match(clean('posted to account 61000'), /account 61000/);
  assert.doesNotMatch(clean('account 2026-01-31 statement'), /BANK_ACCOUNT/);
  assert.doesNotMatch(clean('account 100000.50'), /BANK_ACCOUNT/);
});
