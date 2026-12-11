import { inflateRawSync } from 'zlib';

// Reads the text of every Markdown entry of an archive with Node's zlib, for
// the archive manager's link checks (Delete's "linked from", Rename and Move's
// link rewriting), which read every document. Through @mdzip/core-js that took
// 20 s on a 750-document archive (books.mdz, 336 MB of text); this takes under
// one. It reads the ZIP's central directory directly and covers what MDZip
// archives use: stored or deflated entries, not encrypted, not ZIP64. Anything
// else is left out of the map (or the whole map is undefined), and callers fall
// back to @mdzip/core-js for it.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MARKDOWN = /\.(md|markdown)$/i;

/** Archive path → text of each Markdown entry; undefined when the archive can't be read this way. */
export function readMarkdownTexts(input: Uint8Array | ArrayBuffer): Map<string, string> | undefined {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = bytes.length - 22;
    const stop = Math.max(0, bytes.length - 22 - 0xffff);
    while (eocd >= stop && view.getUint32(eocd, true) !== EOCD) eocd--;
    if (eocd < stop) return undefined;
    const count = view.getUint16(eocd + 10, true);
    let at = view.getUint32(eocd + 16, true);
    if (count === 0xffff || at === 0xffffffff) return undefined; // ZIP64
    const decoder = new TextDecoder('utf-8');
    const texts = new Map<string, string>();
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== CENTRAL) return undefined;
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const compressedSize = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const offset = view.getUint32(at + 42, true);
      const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + extraLength + commentLength;
      if (!MARKDOWN.test(name) || name.endsWith('/')) continue;
      if ((flags & 1) || (method !== 0 && method !== 8) || offset === 0xffffffff || compressedSize === 0xffffffff) continue;
      if (view.getUint32(offset, true) !== LOCAL) continue;
      const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
      const raw = bytes.subarray(start, start + compressedSize);
      const data = method === 8 ? inflateRawSync(raw) : raw;
      if (data.length !== size) continue;
      texts.set(name, decoder.decode(data));
    }
    return texts;
  } catch {
    return undefined;
  }
}
