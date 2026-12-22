/**
 * SEC-9(b) / DEF-079: what a stored file may be.
 *
 * A file reaches the books as `document.save`'s `fileUrl`: the bytes themselves as a base64 `data:`
 * address (what every upload path writes), or an `https:` link to a file kept elsewhere. Screens
 * already refuse to render anything dangerous (`src/lib/documentUrl.ts`), but the row is shared by the
 * whole workspace and read by exports, e-mail and the API too, so the server checks the real bytes
 * before keeping them:
 *
 * - only a base64 `data:` address or an `https:` link (never `javascript:`, `http:`, `blob:`, `file:`);
 * - never a page or a script — HTML, XHTML, SVG, JavaScript — whatever the name or declared type says;
 * - never a program (Windows `MZ`, Linux ELF, macOS Mach-O) and never the standard antivirus test file;
 * - a file that says it is a PDF, PNG, JPEG, WebP or GIF must start the way that format starts.
 *
 * Everything else (spreadsheets, documents, CSV, zip archives) is kept as it is, never run, and only
 * ever offered as a download. This is a content check, not a virus scanner: see FOR_YOU for what a
 * scanning service would add.
 */

export class StoredFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredFileRefused';
  }
}

const DATA_URL = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*)((?:;[a-z0-9=.+-]+)*);base64,([A-Za-z0-9+/=\s]*)$/i;

/** Declared types a browser would run rather than show. */
const EXECUTABLE_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-javascript', 'application/xml', 'text/xml',
]);

/** How each recognised format starts (the file's own signature). */
const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  // the header may follow a few junk bytes (the PDF spec allows up to 1,024), but never markup: a page
  // with "%PDF-" in a comment is still a page (Codex on #1144)
  'application/pdf': b => {
    const at = b.subarray(0, 1024).indexOf(Buffer.from('%PDF-'));
    return at >= 0 && !b.subarray(0, at).includes(0x3c);
  },
  'image/png': b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/jpg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/gif': b => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')),
};

/** The start of a program, whatever it is called. */
function looksLikeProgram(b: Buffer): boolean {
  if (b[0] === 0x4d && b[1] === 0x5a) return true; // MZ: Windows .exe/.dll
  if (b.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true; // ELF
  const magic = b.length >= 4 ? b.readUInt32BE(0) : 0;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic); // Mach-O / universal
}

/**
 * The first characters of the file as a browser would read them: a byte-order mark is removed, and a
 * UTF-16 file is decoded, so a mark in front of "<html>" cannot hide the page (Codex on #1144).
 */
function textHead(b: Buffer, bytes: number): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3, 3 + bytes).toString('utf8');
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2, 2 + bytes * 2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) {
    // a stray last byte is dropped, never a reason to read nothing (Codex on #1144)
    const body = b.subarray(2, 2 + bytes * 2);
    return Buffer.from(body.subarray(0, body.length - (body.length % 2))).swap16().toString('utf16le');
  }
  return b.subarray(0, bytes).toString('latin1');
}

/** Whatever it says it is, a file that opens like a page is a page (a PDF or image never starts with "<"). */
function startsLikePage(b: Buffer): boolean {
  // the whole file: leading padding (2,048 spaces, say) cannot push the page out of view (Codex on #1144)
  const head = textHead(b, b.length).trimStart().slice(0, 512);
  return /^<(?:!doctype\s+html|html|head|body|script|svg|iframe|\?xml)\b/i.test(head);
}

/** A page or a script a browser would run, sniffed from the first bytes as text. */
/** An unmistakable page or script anywhere in the bytes: refused in every file, whatever its format. */
const UNMISTAKABLE_PAGE = /<(?:!doctype\s+html|html|script|svg|iframe)[\s>/]/i;

function looksLikePageOrScript(b: Buffer, mode: 'declared-text' | 'unknown' | 'known-binary' | 'real-pdf'): boolean {
  // The whole file is read, never only a prefix: padding cannot push markup out of view (Codex on #1144).
  // NUL bytes are dropped, so a UTF-16 page without a mark still reads as a page.
  // A real PDF (its header first, its end marker last) shows text that may quote "<script>" on a page; that
  // is ink, not markup (Codex on #1144). Its download name is checked separately.
  if (mode === 'real-pdf') return false;
  const text = textHead(b, b.length).replace(/\0/g, '');
  // No format earns a pass: a real PDF, image or compressed Office file never carries these tags in the
  // clear, and a fake one (a page behind "PK\x03\x04" or "%PDF-") is refused here (Codex on #1144).
  if (UNMISTAKABLE_PAGE.test(text)) return true;
  // Any markup at all in a text file is refused: "<" followed by a letter, "!", "?" or "/". A blocklist
  // of tags kept being bypassed; a receipt note, a CSV or a statement never needs a tag, and "< 500" or
  // "<5 items" are still fine.
  // A file declared as text is read as text whatever its first bytes are; an unknown one only when it reads
  // as text (so a binary file that happens to contain "<a" is not refused).
  if (mode === 'known-binary') return false;
  if (mode === 'unknown' && !readsAsText(text.slice(0, 2048))) return false;
  // an e-mail address in angle brackets (John <john@example.com>) is not a tag to a browser
  // only real address syntax: letters, digits and . _ % + - around one @ and a dotted domain — never
  // "/", "=", "(" or spaces, so <body/onload=alert(1)//@x> stays a tag (Codex on #1144)
  // Each "<" is judged where it stands — nothing is cut out of the text first, so no two pieces can join
  // into a new tag (CodeQL js/incomplete-multi-character-sanitization).
  const tagStart = /<[a-z!?/]/gi;
  const address = /<[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+>/iy;
  for (let m = tagStart.exec(text); m; m = tagStart.exec(text)) {
    address.lastIndex = m.index;
    if (!address.test(text)) return true;
  }
  return false;
}

/** Mostly printable characters: a text file, not a binary one that happens to contain "<a". */
function readsAsText(head: string): boolean {
  if (!head) return false;
  let control = 0;
  for (const ch of head) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r' && ch !== '\f') control++;
  }
  return control / head.length < 0.05;
}

/** The standard antivirus test file (EICAR): refused so a scanner test behaves like a real find. */
const EICAR_MARK = ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-');

/**
 * File names a browser or the operating system would run rather than show. Refused whatever the
 * content is, so a download can never open as a page or a program even if a file slipped past the
 * content checks.
 */
const EXECUTABLE_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'mht', 'mhtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'js', 'mjs', 'cjs',
  'hta', 'exe', 'dll', 'com', 'scr', 'msi', 'bat', 'cmd', 'ps1', 'vbs', 'vbe', 'wsf', 'jar', 'sh', 'app', 'lnk',
]);

/** Throws when the file name ends in an extension that would run (`invoice.pdf.html` included). */
export function assertStorableName(name: string): void {
  // trailing dots and spaces are dropped by Windows ("x.html. " opens as x.html); a loop, not a regex,
  // so a long run of them costs linear time (Sonar S8786)
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || /\s/.test(name[end - 1]))) end--;
  const ext = name.slice(0, end).toLowerCase().split('.').pop() ?? '';
  if (name.includes('.') && EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new StoredFileRefused(`Files ending in .${ext} cannot be kept, because they could run when opened. Save it as a PDF or an image instead.`);
  }
}

/**
 * Throws `StoredFileRefused` with a plain sentence when `fileUrl` may not be kept; returns quietly
 * when it may. `declaredType` is the `mimeType` the caller sent alongside, checked the same way.
 */
export function assertStorableFile(fileUrl: string, declaredType?: string | null): void {
  const value = fileUrl.trim();
  const declared = (declaredType || '').trim().toLowerCase().split(';')[0];
  if (declared && EXECUTABLE_TYPES.has(declared)) {
    throw new StoredFileRefused('Web pages, SVG images and scripts cannot be kept as files. Save it as a PDF or an image instead.');
  }
  if (/^https:\/\//i.test(value)) {
    try {
      new URL(value);
    } catch {
      throw new StoredFileRefused('The file link is not a valid web address.');
    }
    return;
  }
  const match = DATA_URL.exec(value);
  if (!match) {
    throw new StoredFileRefused('The file must be uploaded from this app, or be an https:// link.');
  }
  const type = match[1].toLowerCase();
  if (EXECUTABLE_TYPES.has(type)) {
    throw new StoredFileRefused('Web pages, SVG images and scripts cannot be kept as files. Save it as a PDF or an image instead.');
  }
  const bytes = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');
  if (bytes.length === 0) throw new StoredFileRefused('The file is empty.');
  if (looksLikeProgram(bytes)) {
    throw new StoredFileRefused('Programs cannot be kept as files.');
  }
  if (bytes.subarray(0, 4096).toString('latin1').includes(EICAR_MARK)) {
    throw new StoredFileRefused('This file was refused because it matches a known virus test signature.');
  }
  // own entries only: the type comes from the sender (CodeQL js/unvalidated-dynamic-method-call on the G-17 public route)
  const signature = Object.hasOwn(SIGNATURES, type) ? SIGNATURES[type] : undefined;
  if (signature && !signature(bytes)) {
    throw new StoredFileRefused(`The file says it is ${type.split('/')[1].toUpperCase()} but its contents are not. Export it again and re-attach it.`);
  }
  // A real PDF, image or Office/zip file is identified by its own signature and only scanned for an
  // unmistakable page; everything else — and anything declared as text, whatever its first bytes — is
  // read as text, where any markup is refused.
  const knownBinary = Boolean(signature)
    || bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) // zip: xlsx, docx, odt
    || bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])); // old xls, doc
  const declaredText = type.startsWith('text/') || declared.startsWith('text/');
  const realPdf = type === 'application/pdf' && Boolean(signature)
    && bytes.subarray(Math.max(0, bytes.length - 2048)).includes(Buffer.from('%%EOF'));
  const mode = declaredText ? 'declared-text' : realPdf ? 'real-pdf' : knownBinary ? 'known-binary' : 'unknown';
  if (startsLikePage(bytes) || looksLikePageOrScript(bytes, mode)) {
    throw new StoredFileRefused('This file contains a web page or a script, which cannot be kept. Save it as a PDF or an image instead.');
  }
}
