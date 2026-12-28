/** PDF byte and name scans shared by the stored-file check. */

export function isPdfSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0x00;
}

export function pdfHexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

export function isPdfNameDelimiter(code: number): boolean {
  return isPdfSpace(code) || code === 0x28 || code === 0x29 || code === 0x3c || code === 0x3e
    || code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d || code === 0x2f || code === 0x25;
}

/** Reads a PDF name after `/` at `start`, decoding `#xx` escapes. */
export function readPdfNameAt(text: string, start: number, end: number): { name: string; next: number } | null {
  if (start >= end || text[start] !== '/') return null;
  let i = start + 1;
  let name = '';
  while (i < end) {
    const code = text.charCodeAt(i);
    if (isPdfNameDelimiter(code)) break;
    if (code === 0x23 && i + 2 < end) {
      const hi = pdfHexNibble(text.charCodeAt(i + 1));
      const lo = pdfHexNibble(text.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) { name += String.fromCharCode(hi * 16 + lo); i += 3; continue; }
    }
    name += text[i];
    i++;
  }
  return { name, next: i };
}

export function skipPdfLiteralString(text: string, i: number, end: number): number {
  let depth = 0;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) { i += 2; continue; }
    if (code === 0x28) depth++;
    else if (code === 0x29) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return end;
}

export function skipPdfHexString(text: string, i: number, end: number): number {
  let pos = i + 1;
  while (pos < end && text.charCodeAt(pos) !== 0x3e) pos++;
  return Math.min(end, pos + 1);
}

/**
 * A string or a comment is only text when nothing in it can be an object. A PDF reader jumps to an object by its
 * place in the file, also into the middle of what looks like a string or a comment here.
 */
const HOLDS_AN_OBJECT = /<<|\d[\s\0]+obj/;

const spellings = new Map<string, RegExp>();
/** Every way to write a name: each letter as itself or as `#xx`. */
function spellingOf(name: string): RegExp {
  let pattern = spellings.get(name);
  if (!pattern) {
    const letters = [...name].map(ch => {
      const hex = ch.charCodeAt(0).toString(16).padStart(2, '0');
      return `(?:${ch}|#${hex.replace(/[a-f]/g, digit => `[${digit}${digit.toUpperCase()}]`)})`;
    });
    pattern = new RegExp(`/${letters.join('')}(?![^\\s\\0()<>\\[\\]{}/%])`);
    spellings.set(name, pattern);
  }
  return pattern;
}

/**
 * True when a name with this decoded value appears (so `/J#61vaScript` matches `JavaScript`). Names in a closed string
 * or a comment without an object in it are text and do not count: `/Title (the /Launch day)`. With `value` (a sticky
 * pattern) the name counts only when that value stands right behind it.
 */
export function pdfHasName(text: string, name: string, value?: RegExp): boolean {
  // most files do not have the name anywhere: then there is no need to look at strings and comments
  if (!spellingOf(name).test(text)) return false;
  const lineEnd = /[\r\n]/g;
  /** Up to here nothing is skipped: the string or comment that ends here holds an object, or a string never closes. */
  let countAllUntil = 0;
  let nextComment = text.indexOf('%', 0);
  let nextString = text.indexOf('(', 0);
  let nextAngle = text.indexOf('<', 0);
  let nextName = text.indexOf('/', 0);
  const advanceTo = (from: number): void => {
    if (nextComment >= 0 && nextComment < from) nextComment = text.indexOf('%', from);
    if (nextString >= 0 && nextString < from) nextString = text.indexOf('(', from);
    if (nextAngle >= 0 && nextAngle < from) nextAngle = text.indexOf('<', from);
    if (nextName >= 0 && nextName < from) nextName = text.indexOf('/', from);
  };
  /** Jumps over plain text; anything else is read on name by name, so nothing is read twice. */
  const skipText = (from: number, to: number, closed: boolean): void => {
    if (!closed) countAllUntil = text.length;
    else if (HOLDS_AN_OBJECT.test(text.slice(from + 1, to))) countAllUntil = to;
    advanceTo(countAllUntil > from ? from + 1 : to);
  };
  while (true) {
    let next = -1;
    let kind = -1;
    const consider = (at: number, which: number): void => {
      if (at >= 0 && (next < 0 || at < next)) { next = at; kind = which; }
    };
    consider(nextComment, 0);
    consider(nextString, 1);
    consider(nextAngle, 2);
    consider(nextName, 3);
    if (next < 0) return false;
    if (kind !== 3 && next < countAllUntil) { advanceTo(next + 1); continue; }
    if (kind === 0) {
      lineEnd.lastIndex = next + 1;
      skipText(next, lineEnd.exec(text)?.index ?? text.length, true);
      continue;
    }
    if (kind === 1) {
      const end = skipPdfLiteralString(text, next, text.length);
      skipText(next, end, end <= text.length && text.charCodeAt(end - 1) === 0x29);
      continue;
    }
    if (kind === 2) {
      if (text.charCodeAt(next + 1) === 0x3c) { advanceTo(next + 2); continue; }
      const end = skipPdfHexString(text, next, text.length);
      // a hex string holds digits only: anything else is not one
      skipText(next, end, /^[\da-f\s\0]*$/i.test(text.slice(next + 1, end - 1)) && text.charCodeAt(end - 1) === 0x3e);
      continue;
    }
    let i = next + 1;
    let j = 0;
    let matched = true;
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (isPdfNameDelimiter(c)) break;
      let ch = c;
      if (c === 0x23 && i + 2 < text.length) {
        const hi = pdfHexNibble(text.charCodeAt(i + 1));
        const lo = pdfHexNibble(text.charCodeAt(i + 2));
        if (hi >= 0 && lo >= 0) { ch = hi * 16 + lo; i += 3; } else i++;
      } else i++;
      if (matched) {
        if (j >= name.length || ch !== name.charCodeAt(j)) matched = false;
        j++;
      }
    }
    if (matched && j === name.length) {
      if (!value) return true;
      value.lastIndex = i;
      if (value.test(text)) return true;
    }
    advanceTo(i);
  }
}

/** Decodes the start of an XML body by its bytes: a UTF-8 or UTF-16 byte-order mark is part of the XML, not text. */
export function pdfXmlBodyStartsWithTag(bytes: Buffer): boolean {
  let content: string;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    content = bytes.subarray(3).toString('utf8');
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    content = bytes.subarray(2).toString('utf16le');
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2, 2 + ((bytes.length - 2) - ((bytes.length - 2) % 2)));
    content = Buffer.from(body).swap16().toString('utf16le');
  } else {
    content = bytes.toString('latin1');
  }
  return content.replace(/^\uFEFF/, '').trimStart().startsWith('<');
}
