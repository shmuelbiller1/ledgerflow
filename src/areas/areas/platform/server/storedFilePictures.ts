/**
 * SEC-9(b) / SF-47: picture end checks for stored files.
 *
 * Walks PNG, JPEG, WebP, GIF and HEIC bytes to their true end, refuses data attached behind a
 * picture, and allows only the small tails that Samsung (SEFH directory, then SEFT) and Pixel
 * (MP4 ftyp) phones add after a photo.
 */

import { hasZipEndRecordInTail, StoredFileRefused } from './storedFilePdf';

function hasGifHeader(b: Buffer): boolean {
  return ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1'));
}

export function assertPngEnd(b: Buffer): void {
  let pos = 8;
  let sawHeader = false;
  let sawEnd = false;
  while (pos + 12 <= b.length) {
    const length = b.readUInt32BE(pos);
    const type = b.subarray(pos + 4, pos + 8).toString('latin1');
    if (length > b.length || pos + 12 + length > b.length) break;
    if (!sawHeader && type !== 'IHDR') break;
    if (type === 'IHDR') sawHeader = true;
    pos += 12 + length;
    if (type === 'IEND') { sawEnd = true; break; }
  }
  if (!sawHeader || !sawEnd || pos > b.length) {
    throw new StoredFileRefused('This picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
  if (pos !== b.length || hasZipEndRecordInTail(b)) {
    throw new StoredFileRefused('This picture has another file attached after its end, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

/** Walks JPEG markers and entropy data to the real end of the picture. */
function jpegTrueEnd(b: Buffer, start = 0): number {
  if (start + 4 > b.length || b[start] !== 0xff || b[start + 1] !== 0xd8) return -1;
  let pos = start + 2;
  while (pos < b.length) {
    if (b[pos] !== 0xff) return -1;
    while (pos < b.length && b[pos] === 0xff) pos++;
    if (pos >= b.length) return -1;
    const marker = b[pos++];
    if (marker === 0xd9) return pos;
    if (marker === 0x00) return -1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd8) return -1;
    if (pos + 2 > b.length) return -1;
    const segLength = b.readUInt16BE(pos);
    if (segLength < 2 || pos + segLength > b.length) return -1;
    pos += segLength;
    if (marker === 0xda) {
      while (pos < b.length) {
        if (b[pos] !== 0xff) { pos++; continue; }
        let next = pos + 1;
        while (next < b.length && b[next] === 0xff) next++;
        if (next >= b.length) return -1;
        const m = b[next];
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { pos = next + 1; continue; }
        if (m === 0xd9) return next + 1;
        pos = next - 1;
        break;
      }
    }
  }
  return -1;
}

/** Samsung SEF trailer: data blocks, then SEFH directory, then directory length and SEFT at the very end. */
function allowedSamsungTail(rest: Buffer): boolean {
  if (rest.length < 16 || rest.subarray(rest.length - 4).toString('latin1') !== 'SEFT') return false;
  const tail = rest.length - 8;
  const dirSize = rest.readUInt32LE(tail);
  if (tail < 12 || dirSize < 16 || (dirSize - 12) % 12 !== 0) return false;
  const dir = tail - dirSize;
  if (dir < 0 || rest.subarray(dir, dir + 4).toString('latin1') !== 'SEFH') return false;
  const count = rest.readUInt32LE(dir + 8);
  if (count === 0 || count > 1000 || dir + 12 + count * 12 !== tail) return false;
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < count; i++) {
    const entry = dir + 12 + i * 12;
    if (rest[entry] !== 0 || rest[entry + 1] !== 0) return false;
    const kind = rest.readUInt16LE(entry + 2);
    const offset = rest.readUInt32LE(entry + 4);
    const len = rest.readUInt32LE(entry + 8);
    if (len < 8 || offset < len || offset > dir) return false;
    const start = dir - offset;
    const end = start + len;
    if (end > dir || rest[start] !== 0 || rest[start + 1] !== 0) return false;
    if (rest.readUInt16LE(start + 2) !== kind) return false;
    const nameLen = rest.readUInt32LE(start + 4);
    if (nameLen === 0 || nameLen > len - 8) return false;
    for (let j = 0; j < nameLen; j++) {
      const ch = rest[start + 8 + j];
      if (ch < 0x20 || ch > 0x7e) return false;
    }
    ranges.push({ start, end });
  }
  ranges.sort((a, b) => a.start - b.start);
  let at = 0;
  for (const range of ranges) {
    if (range.start !== at) return false;
    at = range.end;
  }
  return at === dir;
}

/** An MP4 film from its first box (`ftyp`) to the end of the file: boxes only, with nothing else behind them. */
function isWholeFilm(b: Buffer): boolean {
  if (b.length < 8 || b.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
  let pos = 0;
  while (pos < b.length) {
    if (pos > 0 && b.subarray(pos).every(byte => byte === 0)) return true;
    if (pos + 8 > b.length || !/^[\x20-\x7e\xa9][\x20-\x7e]{3}$/.test(b.subarray(pos + 4, pos + 8).toString('latin1'))) return false;
    let size = b.readUInt32BE(pos);
    if (size === 0) return pos > 0 && b.subarray(pos + 4, pos + 8).toString('latin1') === 'mdat';
    if (size === 1) {
      if (pos + 16 > b.length || b.readBigUInt64BE(pos + 8) > BigInt(b.length)) return false;
      size = Number(b.readBigUInt64BE(pos + 8));
      if (size < 16) return false;
    }
    if (size < 8 || pos + size > b.length) return false;
    pos += size;
  }
  return true;
}

/** The small tails that Samsung (SEFH directory, then SEFT) and Pixel (MP4 ftyp) phones add after a photo. */
function allowedImageTail(tail: Buffer): boolean {
  let i = 0;
  while (i < tail.length && (tail[i] === 0x09 || tail[i] === 0x0a || tail[i] === 0x0d || tail[i] === 0x20)) i++;
  if (i === tail.length) return true;
  const rest = tail.subarray(i);
  if (rest.every(byte => byte === 0)) return true;
  if (allowedSamsungTail(rest)) return true;
  return isWholeFilm(rest);
}

export function assertJpegEnd(b: Buffer): void {
  let pos = 0;
  let jpegs = 0;
  while (pos < b.length) {
    let next = pos;
    while (next < b.length && (b[next] === 0x09 || b[next] === 0x0a || b[next] === 0x0d || b[next] === 0x20)) next++;
    if (next + 1 >= b.length || b[next] !== 0xff || b[next + 1] !== 0xd8) break;
    const end = jpegTrueEnd(b, next);
    if (end < 0) {
      throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
    }
    pos = end;
    jpegs++;
  }
  if (jpegs === 0) {
    throw new StoredFileRefused('This picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
  if (hasZipEndRecordInTail(b) || !allowedImageTail(b.subarray(pos))) {
    throw new StoredFileRefused('This picture has another file attached after its end, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

export function assertWebpEnd(b: Buffer): void {
  if (b.length < 12) throw new StoredFileRefused('This picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  const declared = b.readUInt32LE(4) + 8;
  if (declared !== b.length || hasZipEndRecordInTail(b)) {
    throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

function skipGifSubBlocks(b: Buffer, pos: number): number {
  while (pos < b.length) {
    const size = b[pos++];
    if (size === 0) return pos;
    if (pos + size > b.length) return -1;
    pos += size;
  }
  return -1;
}

/** Walks GIF blocks to the trailer, so the true end is known. */
function gifTrueEnd(b: Buffer): number {
  if (b.length < 13 || !hasGifHeader(b)) return -1;
  const packed = b[10];
  let pos = 13;
  if ((packed & 0x80) !== 0) pos += 3 * (1 << ((packed & 0x07) + 1));
  if (pos > b.length) return -1;
  while (pos < b.length) {
    const block = b[pos++];
    if (block === 0x3b) return pos;
    if (block === 0x21) {
      if (pos >= b.length) return -1;
      pos++;
      const next = skipGifSubBlocks(b, pos);
      if (next < 0) return -1;
      pos = next;
    } else if (block === 0x2c) {
      if (pos + 9 > b.length) return -1;
      const imgPacked = b[pos + 8];
      pos += 9;
      if ((imgPacked & 0x80) !== 0) pos += 3 * (1 << ((imgPacked & 0x07) + 1));
      if (pos >= b.length) return -1;
      pos += 1;
      const next = skipGifSubBlocks(b, pos);
      if (next < 0) return -1;
      pos = next;
    } else {
      return -1;
    }
  }
  return -1;
}

export function assertGifEnd(b: Buffer): void {
  const end = gifTrueEnd(b);
  if (end < 0) {
    throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
  if (end !== b.length || hasZipEndRecordInTail(b)) {
    throw new StoredFileRefused('This picture has another file attached after its end, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

export function assertHeicComplete(b: Buffer): void {
  let pos = 0;
  while (pos < b.length) {
    if (pos + 8 > b.length) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
    let size = b.readUInt32BE(pos);
    const type = b.subarray(pos + 4, pos + 8).toString('latin1');
    let header = 8;
    if (size === 1) {
      if (pos + 16 > b.length) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
      const big = b.readBigUInt64BE(pos + 8);
      if (big > BigInt(b.length)) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = b.length - pos;
    }
    if (size < header || pos + size > b.length) {
      throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
    }
    if (pos === 0 && type !== 'ftyp') {
      throw new StoredFileRefused('The picture is named as HEIC but its contents are not a HEIC picture. Save it again and re-attach it.');
    }
    pos += size;
  }
  if (hasZipEndRecordInTail(b)) {
    throw new StoredFileRefused('This picture has another file attached after its end, so it was refused. Save it again as a new picture and re-attach it.');
  }
}
