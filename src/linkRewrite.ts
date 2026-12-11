// Copied from mdzip-obsidian (src/link-rewrite.ts, 8ee576f, 2026-11-25) for the MDZip
// Contents view's archive manager (#37). Keep the two copies in step until
// this moves into @mdzip/core-js.
//
// Finding and rewriting links inside an archive's documents, so that moving
// or renaming entries keeps every link pointing where it did.
//

// matchDocumentName and samePath come from mdzip-obsidian's src/links.ts.

/** A link destination's place in Markdown text. */
export interface LinkSpan {
  /** Offsets of the destination as written (inside `<...>` or quotes, without them). */
  start: number;
  end: number;
  /** `wiki`: `[[...]]` / `![[...]]`; `markdown`: inline links, images and reference definitions; `html`: `href` / `src`. */
  syntax: 'wiki' | 'markdown' | 'html';
  /** Written as `<...>`, so spaces are allowed and it isn't percent-encoded. */
  angled: boolean;
}

/** Fenced code blocks and inline code, blanked out (same length) so links in them are skipped. */
function maskCode(markdown: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  return markdown
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1\2[^\n]*|$)/gm, blank)
    .replace(/`+[^`\n]*`+/g, blank);
}

/**
 * Every link destination in the text: the same syntaxes `extractLinks`
 * reads (links.ts), with their positions so they can be replaced.
 */
export function findLinkSpans(markdown: string): LinkSpan[] {
  const text = maskCode(markdown);
  const spans: LinkSpan[] = [];
  for (const m of text.matchAll(/(!?\[\[)([^\]|]+?)(?:\|[^\]]*)?\]\]/g)) {
    const start = m.index + m[1].length;
    spans.push({ start, end: start + m[2].length, syntax: 'wiki', angled: false });
  }
  const markdownDest = (m: RegExpMatchArray, prefix: string, dest: string) => {
    const angled = dest.startsWith('<') && dest.endsWith('>');
    const start = m.index! + prefix.length + (angled ? 1 : 0);
    spans.push({ start, end: start + dest.length - (angled ? 2 : 0), syntax: 'markdown', angled });
  };
  for (const m of text.matchAll(
    /(!?\[(?:[^\]\\\n]|\\.)*\]\(\s*)(<[^>\n]*>|[^)\s]+)(?=(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\))/g
  )) {
    markdownDest(m, m[1], m[2]);
  }
  for (const m of text.matchAll(/^([ ]{0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|\S+)/gm)) markdownDest(m, m[1], m[2]);
  for (const m of text.matchAll(/(<(?:a|img)\b[^>]*?\s(?:href|src)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = m[2] ?? m[3] ?? '';
    const start = m.index + m[1].length + 1;
    spans.push({ start, end: start + value.length, syntax: 'html', angled: false });
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** The files of an archive, for resolving links. */
export interface EntryIndex {
  /** File paths (no directory entries). */
  files: string[];
}

/** Where a link inside an archive points. */
export type Ref =
  | { kind: 'entry'; path: string }
  /** Outside the archive: the path from the directory holding the `.mdz` (may start with `..`). */
  | { kind: 'outside'; path: string };

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function depthOf(path: string): number {
  const dir = dirOf(path);
  return dir ? dir.split('/').length : 0;
}

/** `..` segments collapsed where they can be; leading ones are kept. */
function normalizeRelative(segs: string[]): string {
  const out: string[] = [];
  for (const s of segs) {
    if (s === '' || s === '.') continue;
    if (s === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(s);
  }
  return out.join('/');
}

function find(files: string[], path: string): string | null {
  return files.find((f) => samePath(f, path)) ?? null;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HAS_EXTENSION = /\.[^/.]+$/;
const MARKDOWN = /\.(md|markdown)$/i;

/**
 * Resolve a decoded link path (no fragment) written in `from`, the way the
 * view does for links inside an archive (`VaultLinks.resolveInArchive`): by
 * relative path; then with `.md` added when it has no extension; then, for a
 * bare name, by document name. A path that climbs above the archive root
 * points outside it. Returns null when it doesn't resolve.
 *
 * With `strict`, only the relative path counts (spec Section 9.3), which is
 * how other MDZip tools read Markdown and HTML links.
 */
export function resolveRef(from: string, dest: string, index: EntryIndex, strict = false): Ref | null {
  if (!dest || dest.startsWith('/') || dest.includes('\\')) return null;
  const walk = (link: string): Ref | string => {
    const stack = dirOf(from) ? dirOf(from).split('/') : [];
    const segs = link.split('/');
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s === '' || s === '.') continue;
      if (s === '..') {
        if (!stack.length) return { kind: 'outside', path: normalizeRelative(['..', ...segs.slice(i + 1)]) };
        stack.pop();
      } else {
        stack.push(s);
      }
    }
    return stack.join('/');
  };

  const byPath = walk(dest);
  if (typeof byPath !== 'string') return byPath;
  const found = find(index.files, byPath);
  if (found) return { kind: 'entry', path: found };
  if (strict) return null;
  if (!HAS_EXTENSION.test(dest)) {
    const withMd = walk(`${dest}.md`);
    const foundMd = typeof withMd === 'string' ? find(index.files, withMd) : null;
    if (foundMd) return { kind: 'entry', path: foundMd };
  }
  if (!dest.includes('/') && dest !== '.' && dest !== '..') {
    const docs = index.files.filter((f) => MARKDOWN.test(f));
    const byName = matchDocumentName(docs, dest);
    if (byName) return { kind: 'entry', path: byName };
  }
  return null;
}

function sameRef(a: Ref | null, b: Ref): boolean {
  return !!a && a.kind === b.kind && samePath(a.path, b.path);
}

/** A relative link from directory `fromDir` (`''` is the root) to archive path `to`. */
export function relativePath(fromDir: string, to: string): string {
  const from = fromDir.split('/').filter(Boolean);
  const parts = to.split('/');
  const toDir = parts.slice(0, -1);
  let common = 0;
  while (common < from.length && common < toDir.length && from[common] === toDir[common]) common++;
  return '../'.repeat(from.length - common) + parts.slice(common).join('/');
}

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

export function encodePath(path: string): string {
  return path
    .split('/')
    .map((s) => (s === '..' || s === '.' ? s : encodeURIComponent(s)))
    .join('/');
}

export interface DocumentMove {
  /** The document's path before and after the change (the same when it doesn't move). */
  from: string;
  to: string;
  /** Entry paths before → after, for every entry that moves. */
  moves: ReadonlyMap<string, string>;
  /** The archive's files before and after the change. */
  before: EntryIndex;
  after: EntryIndex;
}

/**
 * Rewrite a document's links so that each one that resolved before the
 * change resolves to the same thing after it: links to moved entries follow
 * them, and a moved document's own relative links are re-based. Links that
 * still resolve correctly are left exactly as written (so bare wikilink
 * names stay bare), as are links that didn't resolve to begin with.
 */
export function rewriteLinks(markdown: string, change: DocumentMove): string {
  let out = '';
  let last = 0;
  for (const span of findLinkSpans(markdown)) {
    const written = markdown.slice(span.start, span.end);
    const next = rewriteOne(written, span, change);
    if (next === null || next === written) continue;
    out += markdown.slice(last, span.start) + next;
    last = span.end;
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

function rewriteOne(written: string, span: LinkSpan, change: DocumentMove): string | null {
  const link = written.trim();
  if (!link || link.startsWith('#') || link.startsWith('//') || SCHEME.test(link)) return null;
  const cut = span.syntax === 'wiki' ? link.search(/#/) : link.search(/[?#]/);
  const pathPart = cut < 0 ? link : link.slice(0, cut);
  const suffix = cut < 0 ? '' : link.slice(cut);
  // Wikilinks aren't percent-encoded; read a stray `%` as itself.
  const dest = span.syntax === 'wiki' || span.angled ? (decode(pathPart) ?? pathPart) : decode(pathPart);
  if (!dest) return null;

  // A Markdown or HTML link that resolves by its path must still do so after
  // the change, so it keeps working in other MDZip tools; wikilinks, and links
  // that only worked through Obsidian's name lookup, may keep relying on it.
  const strict = span.syntax !== 'wiki' && resolveRef(change.from, dest, change.before, true) !== null;
  const before = resolveRef(change.from, dest, change.before, strict);
  if (!before) return null;
  const expected: Ref =
    before.kind === 'entry' ? { kind: 'entry', path: change.moves.get(before.path) ?? before.path } : before;
  const resolvesTo = (link: string) => sameRef(resolveRef(change.to, link, change.after, strict), expected);
  if (resolvesTo(dest)) return null;

  let replacement: string;
  if (expected.kind === 'outside') {
    replacement = '../'.repeat(depthOf(change.to)) + expected.path;
  } else {
    const rel = relativePath(dirOf(change.to), expected.path);
    const candidates: string[] = [];
    const isDoc = MARKDOWN.test(expected.path);
    if (span.syntax === 'wiki' && !dest.includes('/') && isDoc) {
      candidates.push((expected.path.split('/').pop() ?? '').replace(MARKDOWN, ''));
    }
    if (!HAS_EXTENSION.test(dest) && isDoc) candidates.push(rel.replace(MARKDOWN, ''));
    candidates.push(rel);
    replacement = candidates.find(resolvesTo) ?? rel;
  }
  const encoded = span.syntax === 'wiki' || span.angled ? replacement : encodePath(replacement);
  return written.replace(link, encoded + suffix);
}

/**
 * Replace the path part of every link in the text (not URLs or `#fragment`
 * links). `fn` gets the path as written, without its `?query` / `#fragment`,
 * and returns the new path, or null to leave the link alone.
 */
export function replaceLinkPaths(markdown: string, fn: (path: string, span: LinkSpan) => string | null): string {
  let out = '';
  let last = 0;
  for (const span of findLinkSpans(markdown)) {
    const written = markdown.slice(span.start, span.end);
    const link = written.trim();
    if (!link || link.startsWith('#') || link.startsWith('//') || SCHEME.test(link)) continue;
    const cut = span.syntax === 'wiki' ? link.search(/#/) : link.search(/[?#]/);
    const pathPart = cut < 0 ? link : link.slice(0, cut);
    const next = fn(pathPart, span);
    if (next === null || next === pathPart) continue;
    out += markdown.slice(last, span.start) + written.replace(pathPart, next);
    last = span.end;
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

/** What a vault note's links can reach, for `rebaseIntoArchive`. */
export interface NoteLinkLookup {
  /** Whether a file exists at this vault path. */
  exists(path: string): boolean;
  /** The vault path Obsidian's own lookup (vault-absolute path or shortest name) finds for a link, or null. */
  find(link: string): string | null;
}

const MDZ_NAME = /\.mdz$/i;

/**
 * The vault path a link written in a note in `noteDir` points at: by path
 * relative to the note first, then by Obsidian's own lookup. `plain` is the
 * decoded path, without its fragment. Null when it doesn't reach a file.
 */
export function noteLinkTarget(plain: string, noteDir: string, lookup: NoteLinkLookup): string | null {
  if (!plain || plain.startsWith('/') || plain.includes('\\')) return null;
  const stack = noteDir ? noteDir.split('/') : [];
  let inside = true;
  for (const s of plain.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (!stack.length) inside = false;
      stack.pop();
    } else stack.push(s);
  }
  if (inside && lookup.exists(stack.join('/'))) return stack.join('/');
  return lookup.find(plain);
}

/** Where a vault note's text goes in an archive, for `rewriteForArchive`. */
export interface ArchivePlacement {
  /** The note's vault folder (`''` is the vault root). */
  noteDir: string;
  /** The note's path in the archive. */
  docPath: string;
  /** The vault folder the `.mdz` is in, which `..` from the archive root reaches (spec Section 9.4). */
  archiveDir: string;
  lookup: NoteLinkLookup;
  /**
   * The archive path of a vault file that's copied into the archive (another
   * note, an attachment), or null if it stays outside. Asked once per link.
   */
  place: (vaultPath: string) => string | null;
  /** Paths already written as archive-root paths (packed images), made relative to the note's place. */
  rootPaths?: ReadonlySet<string>;
}

/**
 * Rewrite a vault note's links for its place in an archive. A link to a file
 * that's copied in points at the copy; a Markdown or HTML link to a file that
 * stays in the vault is re-based so it still reaches it from inside the
 * archive (links into other archives keep their path inside them). Wikilinks
 * to files left outside stay as written, since they resolve by name. URLs,
 * `#fragment` links and links that don't resolve are left alone.
 *
 * With `wikiToMarkdown`, a wikilink or embed whose target is copied in
 * becomes a standard Markdown link (spec Section 9.3), since other MDZip
 * tools needn't read wikilinks (Section 9.7): `[[Note#Part|text]]` →
 * `[text](Note.md#part)`, `![[clip.mp3]]` → `![clip](audio/clip.mp3)`, and a
 * note embed `![[Note]]` → a link to it.
 */
export function rewriteForArchive(markdown: string, at: ArchivePlacement & { wikiToMarkdown?: boolean }): string {
  const docDir = dirOf(at.docPath);
  const edits: { start: number; end: number; text: string }[] = [];
  for (const span of findLinkSpans(markdown)) {
    const written = markdown.slice(span.start, span.end);
    const link = written.trim();
    if (!link || link.startsWith('#') || link.startsWith('//') || SCHEME.test(link)) continue;
    const cut = span.syntax === 'wiki' ? link.search(/#/) : link.search(/[?#]/);
    const pathPart = (cut < 0 ? link : link.slice(0, cut)).replace(span.syntax === 'wiki' ? /\\$/ : /$^/, '');
    const fragment = cut < 0 ? '' : link.slice(cut);
    const raw = span.syntax === 'wiki' || span.angled;
    const write = (path: string) => (raw ? path : encodePath(path));
    const replacePath = (next: string) => {
      if (next !== pathPart) edits.push({ start: span.start, end: span.end, text: written.replace(pathPart, next) });
    };

    if (at.rootPaths?.has(pathPart)) {
      replacePath(relativePath(docDir, pathPart));
      continue;
    }
    const plain = raw ? (decode(pathPart) ?? pathPart) : decode(pathPart);
    if (!plain || at.rootPaths?.has(plain)) continue;

    let target = noteLinkTarget(plain, at.noteDir, at.lookup);
    let rest: string[] = [];
    if (!target) {
      // A path into an archive: find the archive, keep the path inside it.
      const segs = plain.split('/');
      const i = segs.findIndex((s) => MDZ_NAME.test(s));
      const archive = i >= 0 ? noteLinkTarget(segs.slice(0, i + 1).join('/'), at.noteDir, at.lookup) : null;
      if (!archive || !MDZ_NAME.test(archive)) continue;
      target = archive;
      rest = segs.slice(i + 1);
    }

    const inside = rest.length ? null : at.place(target);
    if (inside) {
      const rel = relativePath(docDir, inside);
      if (span.syntax === 'wiki' && at.wikiToMarkdown) {
        const whole = wholeWikilink(markdown, span);
        if (whole) {
          edits.push({ start: whole.start, end: whole.end, text: wikiAsMarkdown(whole, plain, fragment, inside, rel) });
          continue;
        }
      }
      replacePath(write(rel));
      continue;
    }
    if (span.syntax === 'wiki') continue;
    replacePath(write(['../'.repeat(depthOf(at.docPath) + 1) + relativePath(at.archiveDir, target), ...rest].join('/')));
  }
  let out = '';
  let last = 0;
  for (const e of edits) {
    out += markdown.slice(last, e.start) + e.text;
    last = e.end;
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

/** The whole `[[...]]` / `![[...]]` around a wikilink target, with its alias (`\|` in tables too). */
function wholeWikilink(markdown: string, span: LinkSpan): { start: number; end: number; embed: boolean; alias: string } | null {
  const open = span.start - 2;
  if (markdown.slice(open, span.start) !== '[[') return null;
  const close = markdown.indexOf(']]', span.end);
  if (close < 0) return null;
  const embed = markdown[open - 1] === '!';
  const between = markdown.slice(span.end, close);
  const bar = between.indexOf('|');
  const alias = bar < 0 ? '' : between.slice(bar + 1).trim();
  return { start: embed ? open - 1 : open, end: close + 2, embed, alias };
}

/** A wikilink to `inside` (archive path, written as `rel` from the note) as a Markdown link. */
function wikiAsMarkdown(
  whole: { embed: boolean; alias: string },
  plain: string,
  fragment: string,
  inside: string,
  rel: string
): string {
  const isNote = MARKDOWN.test(inside);
  const name = (plain.split('/').pop() ?? plain).replace(MARKDOWN, '');
  const heading = fragment.startsWith('#^') ? '' : fragment.slice(1).split('#').filter(Boolean).pop() ?? '';
  // Image size aliases (`|120`, `|120x80`) aren't text.
  const alias = /^\d+(x\d+)?$/.test(whole.alias) ? '' : whole.alias;
  const text = (alias || (heading ? `${name} > ${heading}` : name)).replace(/([[\]\\])/g, '\\$1');
  const dest = encodePath(rel) + (isNote && heading ? `#${headingSlug(heading)}` : '');
  return `${whole.embed && !isNote ? '!' : ''}[${text}](${dest})`;
}

/** A heading's anchor, the way most Markdown renderers make it: lowercase, punctuation dropped, spaces to hyphens. */
function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

/**
 * Re-base a vault note's Markdown and HTML links for its text moving to the
 * root of an archive saved in the note's own folder (Convert): links to vault
 * files get one more `../`, and links Obsidian found by vault path or name
 * are written out as relative paths, so they work in other MDZip tools too.
 * Paths in `skip` already point inside the archive.
 */
export function rebaseIntoArchive(
  markdown: string,
  noteDir: string,
  lookup: NoteLinkLookup,
  skip: ReadonlySet<string> = new Set()
): string {
  return rewriteForArchive(markdown, { noteDir, docPath: 'index.md', archiveDir: noteDir, lookup, place: () => null, rootPaths: skip });
}

/** The archive entries a document links to (resolved, inside the archive). */
export function linkedEntries(markdown: string, from: string, index: EntryIndex): string[] {
  const found = new Set<string>();
  for (const span of findLinkSpans(markdown)) {
    const link = markdown.slice(span.start, span.end).trim();
    if (!link || link.startsWith('#') || link.startsWith('//') || SCHEME.test(link)) continue;
    const cut = span.syntax === 'wiki' ? link.search(/#/) : link.search(/[?#]/);
    const pathPart = cut < 0 ? link : link.slice(0, cut);
    const dest = decode(pathPart) ?? pathPart;
    const ref = resolveRef(from, dest, index);
    if (ref?.kind === 'entry') found.add(ref.path);
  }
  return [...found];
}

/** NFC, case-sensitive path equality (spec Section 5.4.1). */
export function samePath(a: string, b: string): boolean {
  return a.normalize('NFC') === b.normalize('NFC');
}

/** The document a bare name (an Obsidian-style wikilink) points to: an exact path first, then the shortest path with that file name. */
export function matchDocumentName(docs: string[], name: string): string | null {
  const wanted = name.toLowerCase();
  const exact = docs.find((d) => samePath(d, name) || samePath(d, `${name}.md`));
  if (exact) return exact;
  const byName = docs
    .filter((d) => {
      const file = (d.split('/').pop() ?? '').toLowerCase();
      return file === wanted || file.replace(/\.(md|markdown)$/, '') === wanted;
    })
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  return byName[0] ?? null;
}
