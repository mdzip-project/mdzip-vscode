import { checkManifest, parseManifestText } from '@mdzip/core-js';
import { deflateSync } from 'fflate';

// Saving manifest.json from VS Code's JSON editor (archiveEntryFs.ts).
//
// @mdzip/core-js's updateFiles re-parses a manifest it's given, stamps
// `modified` and writes it back reformatted, and refuses one with a bad
// descriptive field. Someone editing the manifest by hand wants exactly the
// text they saved, so it's checked here and written with replaceZipEntry,
// which copies every other entry byte for byte.

export const MANIFEST_PATH = 'manifest.json';

export interface ManifestCheck {
  /** The text can't be written: it isn't a JSON object. */
  error?: string;
  /** A critical field (§6.4) is invalid: readers will refuse or misread the archive. Ask before writing. */
  critical?: string;
  /** Problems a reader shrugs off (it ignores the field): mention them, but write. */
  warnings: string[];
}

/** core-js errors read "ERR_CODE: message"; people only need the message. */
function problemText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^ERR_[A-Z_]+:\s*/, '');
}

/**
 * Checks manifest.json text before it's written into an archive holding `archivePaths`.
 * Unknown (custom, §6.3) fields are never reported.
 */
export function checkManifestEntryText(text: string, archivePaths: readonly string[]): ManifestCheck {
  let manifest: Record<string, unknown>;
  let duplicateMembers: string[];
  try {
    ({ manifest, duplicateMembers } = parseManifestText(text));
  } catch (error) {
    return { error: problemText(error), warnings: [] };
  }
  const warnings: string[] = [];
  let ignored: string[];
  try {
    ignored = checkManifest(manifest);
  } catch (error) {
    return { critical: problemText(error), warnings };
  }
  const entryPoint = manifest.entryPoint;
  if (typeof entryPoint === 'string') {
    const path = entryPoint.startsWith('./') ? entryPoint.slice(2) : entryPoint;
    if (!archivePaths.includes(path)) {
      return { critical: `entryPoint "${entryPoint}" isn't a file in this archive`, warnings };
    }
  }
  if (ignored.length) {
    warnings.push(`readers ignore ${ignored.map((f) => `"${f}"`).join(', ')}, which ${ignored.length === 1 ? 'has' : 'have'} the wrong type or value`);
  }
  if (duplicateMembers.length) {
    warnings.push(`${duplicateMembers.map((f) => `"${f}"`).join(', ')} ${duplicateMembers.length === 1 ? 'appears' : 'appear'} more than once; readers use the last`);
  }
  const spec = manifest.spec;
  const missing = [
    ...(spec && typeof spec === 'object' && 'version' in spec ? [] : ['spec.version']),
    ...('entryPoint' in manifest ? [] : ['entryPoint'])
  ];
  if (missing.length) warnings.push(`${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing; MDZip apps should write ${missing.length === 1 ? 'it' : 'them'}`);
  return { warnings };
}

// --- Replacing one ZIP entry, keeping the rest byte for byte -----------------

export class ZipUnsupportedError extends Error {}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

interface CentralEntry {
  name: string;
  /** The whole central directory record. */
  record: Uint8Array;
  localOffset: number;
}

function readCentralDirectory(zip: Uint8Array): { entries: CentralEntry[]; cdOffset: number; comment: Uint8Array } {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipUnsupportedError('not a ZIP file (no end of central directory)');
  if (eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50) throw new ZipUnsupportedError('ZIP64 archives are not supported');
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) throw new ZipUnsupportedError('multi-disk archives are not supported');
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipUnsupportedError('ZIP64 archives are not supported');
  const commentLength = view.getUint16(eocd + 20, true);
  const comment = zip.slice(eocd + 22, eocd + 22 + commentLength);
  const entries: CentralEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > zip.length || view.getUint32(p, true) !== 0x02014b50) throw new ZipUnsupportedError('malformed central directory');
    const flags = view.getUint16(p + 8, true);
    if (flags & 1) throw new ZipUnsupportedError('encrypted entries are not supported');
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const localOffset = view.getUint32(p + 42, true);
    if (compressed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipUnsupportedError('ZIP64 archives are not supported');
    const nameLength = view.getUint16(p + 28, true);
    const length = 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    const nameBytes = zip.subarray(p + 46, p + 46 + nameLength);
    const name = flags & 0x800 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) throw new ZipUnsupportedError(`malformed local header for "${name}"`);
    entries.push({ name, record: zip.slice(p, p + length), localOffset });
    p += length;
  }
  return { entries, cdOffset, comment };
}

/**
 * Returns `zip` with the root entry `name` holding exactly `content` (added if
 * it isn't there). Every other entry is copied as it was, compressed data and
 * all, in the same order. Throws ZipUnsupportedError for ZIP64, encrypted or
 * multi-disk archives.
 */
export function replaceZipEntry(zip: Uint8Array, name: string, content: Uint8Array, now = new Date()): Uint8Array {
  const { entries, cdOffset, comment } = readCentralDirectory(zip);
  const byOffset = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  const localEnd = new Map<CentralEntry, number>();
  byOffset.forEach((entry, i) => localEnd.set(entry, i + 1 < byOffset.length ? byOffset[i + 1].localOffset : cdOffset));

  const nameBytes = new TextEncoder().encode(name);
  const deflated = deflateSync(content, { level: 6 });
  const method = deflated.length < content.length ? 8 : 0;
  const data = method === 8 ? deflated : content;
  const crc = crc32(content);
  const stamp = dosDateTime(now);
  const target = entries.find((e) => e.name.normalize('NFC') === name);
  if (!target && entries.length >= 0xffff) throw new ZipUnsupportedError('too many entries');

  const local = new Uint8Array(30 + nameBytes.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true);
  lv.setUint16(8, method, true);
  lv.setUint16(10, stamp.time, true);
  lv.setUint16(12, stamp.date, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, data.length, true);
  lv.setUint32(22, content.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(data, 30 + nameBytes.length);

  const central = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, target ? new DataView(target.record.buffer).getUint16(4, true) : 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, method, true);
  cv.setUint16(12, stamp.time, true);
  cv.setUint16(14, stamp.date, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, data.length, true);
  cv.setUint32(24, content.length, true);
  cv.setUint16(28, nameBytes.length, true);
  if (target) cv.setUint32(38, new DataView(target.record.buffer).getUint32(38, true), true);
  central.set(nameBytes, 46);

  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  const place = (localBytes: Uint8Array, centralRecord: Uint8Array): void => {
    if (offset > 0xfffffffe) throw new ZipUnsupportedError('archive too large for ZIP without ZIP64');
    new DataView(centralRecord.buffer, centralRecord.byteOffset).setUint32(42, offset, true);
    locals.push(localBytes);
    centrals.push(centralRecord);
    offset += localBytes.length;
  };
  // Local records keep their order on disk; the central directory keeps its own order.
  const centralFor = new Map<CentralEntry, Uint8Array>();
  for (const entry of byOffset) {
    if (entry === target) {
      centralFor.set(entry, central);
      place(local, central);
    } else {
      const record = entry.record.slice();
      centralFor.set(entry, record);
      place(zip.subarray(entry.localOffset, localEnd.get(entry)), record);
    }
  }
  if (!target) place(local, central);
  const orderedCentral = [...entries.map((e) => centralFor.get(e)!), ...(target ? [] : [central])];

  const cdStart = offset;
  const cdSize = orderedCentral.reduce((n, r) => n + r.length, 0);
  const eocd = new Uint8Array(22 + comment.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, orderedCentral.length, true);
  ev.setUint16(10, orderedCentral.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, comment.length, true);
  eocd.set(comment, 22);

  const out = new Uint8Array(cdStart + cdSize + eocd.length);
  let p = 0;
  for (const part of [...locals, ...orderedCentral, eocd]) { out.set(part, p); p += part.length; }
  return out;
}
