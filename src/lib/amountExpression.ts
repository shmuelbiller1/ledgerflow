/**
 * BigInt Rational Arithmetic & Amount Expression Evaluator
 * Safely evaluates arithmetic expressions (e.g., "100 / 3 * 2", "(40 + 5) / 3")
 * with exact BigInt rational representation, preventing floating-point drift.
 * Rounds once to integer currency minor units using standard half-up rounding (cents by default).
 */

import { currencyDigits } from './currencyMinorUnits';
import { isAmountText, normalizeAmountSeparators } from './moneyFormat';
import { appShared } from '../locales/areas/app-shared';

export const MAX_EXPRESSION_LENGTH = 80;
export const MAX_PARENTHESIS_DEPTH = 12;

interface Rational {
  num: bigint;
  den: bigint;
}

function makeRational(n: bigint, d: bigint = 1n): Rational {
  if (d === 0n) {
    throw new Error(appShared.t('amountExpression.integrityViolationDivisionZeroNot'));
  }
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n < 0n ? -n : n, d);
  return { num: n / g, den: d / g };
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

function add(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.den + b.num * a.den, a.den * b.den);
}

function subtract(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.den - b.num * a.den, a.den * b.den);
}

function multiply(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.num, a.den * b.den);
}

function divide(a: Rational, b: Rational): Rational {
  if (b.num === 0n) {
    throw new Error(appShared.t('amountExpression.integrityViolationDivisionZeroNot'));
  }
  return makeRational(a.num * b.den, a.den * b.num);
}

function rationalFromNumberString(s: string): Rational {
  const parts = s.split('.');
  if (parts.length === 1) {
    return makeRational(BigInt(parts[0]));
  }
  if (parts.length === 2) {
    const intPart = parts[0] ? BigInt(parts[0]) : 0n;
    const fracStr = parts[1];
    const den = 10n ** BigInt(fracStr.length);
    const fracPart = BigInt(fracStr);
    // AF-010-F7: built on BigInt only (a Number() step loses exactness past 2^53); the tokenizer gives unsigned
    // digits, the sign is an operator
    const num = intPart * den + fracPart;
    return makeRational(num, den);
  }
  throw new Error(appShared.t('amountExpression.integrityViolationInvalidDecimalFormat', { s }));
}

/** AF-010-F7: integer minor units only: a result past Number's exact range is refused, never a rounded float. */
function safeMinorUnits(cents: bigint): number {
  if (cents > BigInt(Number.MAX_SAFE_INTEGER) || cents < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(appShared.t('amountExpression.integrityViolationAmountTooLarge'));
  }
  return Number(cents);
}

function roundHalfUp(r: Rational, digits: number): number {
  // DC2: scale the exact rational before its only rounding, never rescale rounded cents.
  const scaledNum = r.num * 10n ** BigInt(digits);
  const den = r.den;

  // Exact integer division with remainder
  const quotient = scaledNum / den;
  const remainder = scaledNum % den;

  if (remainder === 0n) {
    return safeMinorUnits(quotient);
  }

  // Double remainder compared to denominator for half-up rounding
  const absRemainder2 = (remainder < 0n ? -remainder : remainder) * 2n;
  const isNegative = scaledNum < 0n;

  if (absRemainder2 >= den) {
    return safeMinorUnits(isNegative ? quotient - 1n : quotient + 1n);
  }
  return safeMinorUnits(quotient);
}

/**
 * Evaluates an arithmetic expression into integer minor units of currency (cents when omitted).
 * Supports +, -, *, /, and parentheses.
 */
export const evaluateAmountExpression = (expression: string, currency?: string | null): number => evaluateToDigits(expression, currencyDigits(currency));

/** The same, with this many decimals kept: 3 of them give 1.5 as 1500. */
function evaluateToDigits(expression: string, digits: number): number {
  const raw = expression.trim();
  if (!raw) return 0;

  if (raw.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(appShared.t('amountExpression.integrityViolationExpressionLengthExceeds', { maxExpressionLength: MAX_EXPRESSION_LENGTH }));
  }

  // Tokenizer
  let depth = 0;
  for (const ch of raw) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth < 0) throw new Error(appShared.t('amountExpression.integrityViolationUnmatchedClosingParenthesis'));
    if (depth > MAX_PARENTHESIS_DEPTH) {
      throw new Error(appShared.t('amountExpression.integrityViolationParenthesisDepthExceeds', { maxParenthesisDepth: MAX_PARENTHESIS_DEPTH }));
    }
  }
  if (depth !== 0) {
    throw new Error(appShared.t('amountExpression.integrityViolationUnmatchedOpeningParenthesis'));
  }

  type Token =
    | { type: 'NUM'; value: Rational }
    | { type: 'OP'; value: '+' | '-' | '*' | '/' }
    | { type: 'LPAREN' }
    | { type: 'RPAREN' };

  const tokens: Token[] = [];
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN' });
      i++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }

    if (/\d|\./.test(ch)) {
      let numStr = '';
      while (i < raw.length && /[\d.]/.test(raw[i])) {
        numStr += raw[i];
        i++;
      }
      tokens.push({ type: 'NUM', value: rationalFromNumberString(numStr) });
      continue;
    }

    throw new Error(appShared.t('amountExpression.integrityViolationInvalidCharacterAmount', { ch }));
  }

  // Parser: Recursive descent
  let cursor = 0;

  function parseExpression(): Rational {
    let node = parseTerm();
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
        cursor++;
        const nextTerm = parseTerm();
        node = tok.value === '+' ? add(node, nextTerm) : subtract(node, nextTerm);
      } else {
        break;
      }
    }
    return node;
  }

  function parseTerm(): Rational {
    let node = parseFactor();
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok.type === 'OP' && (tok.value === '*' || tok.value === '/')) {
        cursor++;
        const nextFactor = parseFactor();
        node = tok.value === '*' ? multiply(node, nextFactor) : divide(node, nextFactor);
      } else {
        break;
      }
    }
    return node;
  }

  function parseFactor(): Rational {
    if (cursor >= tokens.length) {
      throw new Error(appShared.t('amountExpression.integrityViolationUnexpectedEndExpression'));
    }
    const tok = tokens[cursor];

    // Unary plus or minus
    if (tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
      cursor++;
      const factor = parseFactor();
      return tok.value === '-' ? makeRational(-factor.num, factor.den) : factor;
    }

    if (tok.type === 'LPAREN') {
      cursor++;
      const res = parseExpression();
      if (cursor >= tokens.length || tokens[cursor].type !== 'RPAREN') {
        throw new Error(appShared.t('amountExpression.integrityViolationMissingExpectedClosing'));
      }
      cursor++;
      return res;
    }

    if (tok.type === 'NUM') {
      cursor++;
      return tok.value;
    }

    throw new Error(appShared.t('amountExpression.integrityViolationUnexpectedTokenAmount'));
  }

  const rationalResult = parseExpression();
  if (cursor < tokens.length) {
    throw new Error(appShared.t('amountExpression.integrityViolationUnexpectedTokensRemaining'));
  }

  return roundHalfUp(rationalResult, digits);
}

/** Whether somebody is working something out ("1200/12", "100*1.17"), not just typing an amount ("-5"). */
export function isSum(text: string): boolean {
  const plain = text.replace(/\s/g, '');
  const operator = plain.search(/[\d.)][-+*/×÷]/);
  return operator >= 0 && /[\d.]/.test(plain.slice(operator + 2));
}

/**
 * P-1: the answer of a sum typed into an amount box, with this many decimals kept (2 of them give 1.5 as 150); null when
 * it is no finished sum. `readNumber` reads each number of it the way the box reads one ("1,200").
 */
export function sumAnswer(text: string, digits: number, readNumber: (text: string) => string | null): number | null {
  let readable = true;
  if (text.length > MAX_EXPRESSION_LENGTH) return null;
  let typed = text.trim();
  while (/[-+*/×÷\s]$/.test(typed)) typed = typed.slice(0, -1);
  const plain = typed.replace(/^=/, '').replaceAll('×', '*').replaceAll('÷', '/')
    .replace(/[\d.,]+/g, part => { const read = readNumber(part); if (read === null) readable = false; return read ?? ''; });
  if (!readable || !isSum(plain)) return null;
  try {
    return evaluateToDigits(plain, digits);
  } catch {
    return null; // divided by zero, a bracket left open: the box keeps the amount it had
  }
}

/** 1250 with 2 decimals is "12.50", and 1200 is "12". */
export function decimalText(kept: number, digits: number): string {
  const all = String(Math.abs(kept)).padStart(digits + 1, '0');
  const decimals = digits > 0 ? all.slice(-digits) : '';
  return `${kept < 0 ? '-' : ''}${all.slice(0, all.length - digits)}${/[1-9]/.test(decimals) ? `.${decimals}` : ''}`;
}

/** P-1: a sum in a money box, in the currency's minor units; null when it is none, or not finished. */
export const sumCents = (text: string, currency?: string | null): number | null => sumAnswer(text, currencyDigits(currency), part => {
  // each number means what it means alone in the box: "1,234" is one dinar and 234 fils where the comma is the decimal mark
  const opts = { currency: currency ?? undefined };
  return isAmountText(part, { ...opts, complete: true }) ? normalizeAmountSeparators(part, opts).replaceAll(',', '') : null;
});
