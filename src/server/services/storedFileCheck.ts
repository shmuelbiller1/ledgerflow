
export class StoredFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredFileRefused';
  }
}

const DATA_URL = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*)((?:;[a-z0-9=.+-]+)*);base64,([A-Za-z0-9+/=\s]*)$/i;

const EXECUTABLE_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-javascript', 'application/xml', 'text/xml',
]);

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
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

function looksLikeProgram(b: Buffer): boolean {
  if (b[0] === 0x4d && b[1] === 0x5a) return true;
  if (b.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true;
  const magic = b.length >= 4 ? b.readUInt32BE(0) : 0;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic);
}

function textHead(b: Buffer, bytes: number): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3, 3 + bytes).toString('utf8');
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2, 2 + bytes * 2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) {
    const body = b.subarray(2, 2 + bytes * 2);
    return Buffer.from(body.subarray(0, body.length - (body.length % 2))).swap16().toString('utf16le');
  }
  return b.subarray(0, bytes).toString('latin1');
}

function startsLikePage(b: Buffer): boolean {
  const head = textHead(b, b.length).trimStart().slice(0, 512);
  return /^<(?:!doctype\s+html|html|head|body|script|svg|iframe|\?xml)\b/i.test(head);
}

const UNMISTAKABLE_PAGE = /<(?:!doctype\s+html|html|script|svg|iframe)[\s>/]/i;

function looksLikePageOrScript(b: Buffer, mode: 'declared-text' | 'unknown' | 'known-binary' | 'real-pdf'): boolean {
  if (mode === 'real-pdf') return false;
  const text = textHead(b, b.length).replace(/\0/g, '');
  if (UNMISTAKABLE_PAGE.test(text)) return true;
  if (mode === 'known-binary') return false;
  if (mode === 'unknown' && !readsAsText(text.slice(0, 2048))) return false;
  const tagStart = /<[a-z!?/]/gi;
  const address = /<[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+>/iy;
  for (let m = tagStart.exec(text); m; m = tagStart.exec(text)) {
    address.lastIndex = m.index;
    if (!address.test(text)) return true;
  }
  return false;
}

function readsAsText(head: string): boolean {
  if (!head) return false;
  let control = 0;
  for (const ch of head) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r' && ch !== '\f') control++;
  }
  return control / head.length < 0.05;
}

const EICAR_MARK = ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-');

const EXECUTABLE_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'mht', 'mhtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'js', 'mjs', 'cjs',
  'hta', 'exe', 'dll', 'com', 'scr', 'msi', 'bat', 'cmd', 'ps1', 'vbs', 'vbe', 'wsf', 'jar', 'sh', 'app', 'lnk',
]);

export function assertStorableName(name: string): void {
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || /\s/.test(name[end - 1]))) end--;
  const ext = name.slice(0, end).toLowerCase().split('.').pop() ?? '';
  if (name.includes('.') && EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new StoredFileRefused(`Files ending in .${ext} cannot be kept, because they could run when opened. Save it as a PDF or an image instead.`);
  }
}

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
  const signature = Object.hasOwn(SIGNATURES, type) ? SIGNATURES[type] : undefined;
  if (signature && !signature(bytes)) {
    throw new StoredFileRefused(`The file says it is ${type.split('/')[1].toUpperCase()} but its contents are not. Export it again and re-attach it.`);
  }
  const knownBinary = Boolean(signature)
    || bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    || bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  const declaredText = type.startsWith('text/') || declared.startsWith('text/');
  const realPdf = type === 'application/pdf' && Boolean(signature)
    && bytes.subarray(Math.max(0, bytes.length - 2048)).includes(Buffer.from('%%EOF'));
  const mode = declaredText ? 'declared-text' : realPdf ? 'real-pdf' : knownBinary ? 'known-binary' : 'unknown';
  if (startsLikePage(bytes) || looksLikePageOrScript(bytes, mode)) {
    throw new StoredFileRefused('This file contains a web page or a script, which cannot be kept. Save it as a PDF or an image instead.');
  }
}
