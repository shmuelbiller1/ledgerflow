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

/** True when a name with this decoded value appears outside strings and comments (so `/J#61vaScript` matches `JavaScript`). */
export function pdfHasName(text: string, name: string): boolean {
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
    if (kind === 0) {
      const lf = text.indexOf('\n', next + 1);
      const cr = text.indexOf('\r', next + 1);
      advanceTo(lf < 0 ? (cr < 0 ? text.length : cr) : cr < 0 ? lf : Math.min(lf, cr));
      continue;
    }
    if (kind === 1) { advanceTo(skipPdfLiteralString(text, next, text.length)); continue; }
    if (kind === 2) {
      advanceTo(text.charCodeAt(next + 1) === 0x3c ? next + 2 : skipPdfHexString(text, next, text.length));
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
    if (matched && j === name.length) return true;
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
