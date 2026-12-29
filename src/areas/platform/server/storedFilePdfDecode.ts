/** Decode PDF stream filters within the shared unpacked-data budget. */
import zlib from 'node:zlib';
import { pdfHexNibble } from './storedFilePdfText';

function asciiHexDecode(data: Buffer): Buffer | null {
  const out = Buffer.allocUnsafe(Math.floor((data.length + 1) / 2));
  let o = 0;
  let hi = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x3e) break;
    if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00) continue;
    const nib = pdfHexNibble(c);
    if (nib < 0) return null;
    if (hi < 0) hi = nib; else { out[o++] = (hi << 4) | nib; hi = -1; }
  }
  if (hi >= 0) out[o++] = hi << 4;
  return out.subarray(0, o);
}

/** Data packed by Flate starts with two bytes that fit together. */
export function isZlibHeader(raw: Buffer): boolean {
  return raw.length > 2 && (raw[0] & 0x0f) === 8 && raw.readUInt16BE(0) % 31 === 0;
}

type PdfDecode = { ok: true; data: Buffer } | { ok: false; reason: 'limit' | 'failed' };

export function decodePdfStream(raw: Buffer, filters: string[], budget: { left: number }): PdfDecode {
  let data = raw;
  for (const filter of filters) {
    if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
      const decoded = asciiHexDecode(data);
      if (!decoded) return { ok: false, reason: 'failed' };
      if (decoded.length > budget.left) return { ok: false, reason: 'limit' };
      budget.left -= decoded.length;
      data = decoded;
    } else if (filter === 'FlateDecode' || filter === 'Fl') {
      if (budget.left <= 0) return { ok: false, reason: 'limit' };
      try {
        data = zlib.inflateSync(data, { maxOutputLength: budget.left });
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return { ok: false, reason: 'limit' };
        return { ok: false, reason: 'failed' };
      }
      budget.left -= data.length;
    } else {
      return { ok: false, reason: 'failed' };
    }
  }
  return { ok: true, data };
}
