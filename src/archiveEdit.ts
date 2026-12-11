// Copied from mdzip-obsidian (src/archive-edit.ts, 8ee576f, 2026-11-25) for the MDZip
// Contents view's archive manager (#37). Keep the two copies in step until
// this moves into @mdzip/core-js.
//
// Moving, renaming and removing archive entries, and creating folders.
//

import { readMarkdownTexts } from './zipText';
import { MdzArchiveCore, MdzPackagerCore } from '@mdzip/core-js';
import { linkedEntries, rewriteLinks } from './linkRewrite';

/** An archive's files and its directory entries (`folder/`). */
export interface Listing {
  files: string[];
  dirs: string[];
}

export type Planned<T> = T | { error: string };

export function listingOf(archive: MdzArchiveCore): Listing {
  const entries = archive.listEntries({ includeDirectories: true });
  return {
    files: entries.filter((e) => !e.isDirectory).map((e) => e.path),
    dirs: entries.filter((e) => e.isDirectory).map((e) => e.path),
  };
}

/** Every folder, from directory entries and from file paths, without a trailing `/`. */
export function foldersOf(listing: Listing): string[] {
  const folders = new Set<string>();
  for (const dir of listing.dirs) folders.add(dir.replace(/\/$/, ''));
  for (const file of listing.files) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  return [...folders].sort();
}

/** Typed input as an archive path: `/` separators, no leading or trailing `/`. */
function cleanPath(input: string): string {
  return input.trim().replace(/\\/g, '/').replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
}

const lower = (path: string) => path.toLowerCase();

/** Why `path` can't be added next to `listing`'s entries (other than `ignoring`), or null. */
function conflict(listing: Listing, folders: string[], path: string, isFolder: boolean, ignoring: Set<string>): string | null {
  const key = lower(path);
  for (const file of listing.files) {
    if (ignoring.has(file)) continue;
    if (lower(file) === key) return `${file} is already in the archive.`;
    if (key.startsWith(`${lower(file)}/`)) return `${file} is a file, not a folder.`;
  }
  for (const folder of folders) {
    if (lower(folder) === key) return isFolder ? `The folder ${folder} already exists.` : `${folder} is a folder.`;
  }
  return null;
}

/** The path of a new folder, from what the user typed. */
export function newFolderPath(input: string, listing: Listing): Planned<{ path: string }> {
  const path = cleanPath(input);
  if (!path) return { error: 'Enter a name for the folder.' };
  const problem = MdzArchiveCore.validateArchivePath(`${path}/`);
  if (problem) return { error: `${path}: ${problem}` };
  const why = conflict(listing, foldersOf(listing), path, true, new Set());
  return why ? { error: why } : { path };
}

/**
 * Where every entry goes when `source` (a file, or with `isFolder` a folder
 * and everything in it) moves to `target`. A file keeps its extension if the
 * target leaves it off. Directory entries are keyed with their trailing `/`.
 */
export function planMove(
  listing: Listing,
  source: string,
  input: string,
  isFolder: boolean
): Planned<{ target: string; moves: Map<string, string> }> {
  let target = cleanPath(input);
  if (!target) return { error: 'Enter a path.' };
  if (!isFolder) {
    const ext = /\.[^/.]+$/.exec(source)?.[0] ?? '';
    if (ext && !/\.[^/.]+$/.test(target)) target += ext;
  }
  if (target === source) return { error: 'That is where it is now.' };
  if (source === 'manifest.json' || target === 'manifest.json') return { error: "manifest.json can't be moved or replaced." };
  if (isFolder && lower(target).startsWith(`${lower(source)}/`)) return { error: "A folder can't be moved into itself." };

  const moves = new Map<string, string>();
  if (isFolder) {
    const prefix = `${source}/`;
    for (const file of listing.files) if (file.startsWith(prefix)) moves.set(file, target + file.slice(source.length));
    for (const dir of listing.dirs) if (dir.startsWith(prefix)) moves.set(dir, target + dir.slice(source.length));
  } else {
    moves.set(source, target);
  }
  if (!moves.size) return { error: `${source} isn't in the archive.` };

  const problem = MdzArchiveCore.validateArchivePath(isFolder ? `${target}/` : target);
  if (problem) return { error: `${target}: ${problem}` };
  // Entries that are moving away don't block the new path (a case-only rename, say).
  const folders = foldersOf(listing).filter((f) => !(isFolder && (f === source || f.startsWith(`${source}/`))));
  const why = conflict(listing, folders, target, isFolder, new Set(moves.keys()));
  if (why) return { error: why };
  for (const next of moves.values()) {
    if (MdzArchiveCore.validateArchivePath(next)) return { error: `${next}: ${MdzArchiveCore.validateArchivePath(next)}` };
  }
  return { target, moves };
}

/** The entries removed when `source` (a file, or with `isFolder` a folder) is deleted. */
export function planRemove(listing: Listing, source: string, isFolder: boolean): string[] {
  if (!isFolder) return listing.files.filter((f) => f === source);
  const prefix = `${source}/`;
  return [...listing.files.filter((f) => f.startsWith(prefix)), ...listing.dirs.filter((d) => d.startsWith(prefix))];
}

/** The archive's raw manifest object, or null when it has none. */
async function rawManifest(archive: MdzArchiveCore): Promise<Record<string, unknown> | null> {
  const entry = archive.findEntry('manifest.json') as { async(kind: 'text'): Promise<string> } | null;
  if (!entry) return null;
  const parsed: unknown = JSON.parse(await entry.async('text'));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

/**
 * A `manifest.json` write with `change` applied, keeping every other field as
 * it is; or, for an archive with none, a new manifest naming `entryPoint`.
 */
async function manifestWrite(
  archive: MdzArchiveCore,
  entryPoint: string,
  mode: 'document' | 'project',
  change: (manifest: Record<string, unknown>) => void
): Promise<{ path: string; content: string }> {
  const manifest =
    (await rawManifest(archive)) ??
    (MdzPackagerCore.createManifest({ entryPoint, mode }) as unknown as Record<string, unknown>);
  change(manifest);
  return { path: 'manifest.json', content: JSON.stringify(manifest, null, 2) };
}

interface ArchiveFacts {
  /** The entry point and mode as the view resolved them. */
  entryPoint: string;
  mode: 'document' | 'project';
}

/**
 * A quick test for whether a document can link to any of `paths`: a link names
 * its target, so the text holds the target's file name (without its extension,
 * for wiki links), written plainly or URL-encoded. Lets a large archive skip
 * parsing the links of every document that can't. Always true for very many paths.
 */
export function mayLinkTo(paths: Iterable<string>): (text: string) => boolean {
  const names = new Set<string>();
  for (const path of paths) {
    const name = path.replace(/\/$/, '').split('/').pop() ?? '';
    const stem = name.replace(/\.[^.]*$/, '') || name;
    if (!stem) return () => true;
    // Both Unicode forms (the link code compares names NFC-normalized), each plain and encoded.
    for (const plain of new Set([stem, stem.normalize('NFC'), stem.normalize('NFD')])) {
      for (const form of [plain, encodeURIComponent(plain), encodeURI(plain)]) names.add(form);
    }
    if (names.size > 300) return () => true;
  }
  if (names.size === 0) return () => false;
  const pattern = new RegExp([...names].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
  return (text) => pattern.test(text);
}

/** An entry's text: from `texts` (read fast with zlib, zipText.ts) when there, else through the archive. */
async function readText(archive: MdzArchiveCore, path: string, texts?: ReadonlyMap<string, string>): Promise<string> {
  const known = texts?.get(path);
  if (known !== undefined) return known;
  const entry = archive.findEntry(path) as { async(kind: 'text'): Promise<string> } | null;
  return entry ? entry.async('text') : '';
}

async function readBytes(archive: MdzArchiveCore, path: string): Promise<Uint8Array> {
  const entry = archive.findEntry(path) as { async(kind: 'uint8array'): Promise<Uint8Array> } | null;
  return entry ? entry.async('uint8array') : new Uint8Array();
}

export interface MoveResult {
  bytes: ArrayBuffer;
  /** Documents (by their new path) whose links were updated. */
  rewritten: string[];
}

/**
 * Apply `moves`, updating links in every document so they still point at the
 * same entries, and the manifest's entry point and cover if they moved.
 */
export async function applyMoves(bytes: ArrayBuffer, moves: ReadonlyMap<string, string>, facts: ArchiveFacts): Promise<MoveResult> {
  const archive = await MdzArchiveCore.open(new Uint8Array(bytes));
  const texts = readMarkdownTexts(bytes);
  const listing = listingOf(archive);
  const before = { files: listing.files };
  const after = { files: listing.files.map((f) => moves.get(f) ?? f) };

  const writes: { path: string; content: string | Uint8Array }[] = [];
  const rewritten: string[] = [];
  const canLink = mayLinkTo(moves.keys());
  for (const file of listing.files) {
    const to = moves.get(file) ?? file;
    if (MdzArchiveCore.isMarkdownFile(file)) {
      const text = await readText(archive, file, texts);
      // A document that stays put and names none of the moved files has nothing to rewrite.
      if (to === file && !canLink(text)) continue;
      const next = rewriteLinks(text, { from: file, to, moves, before, after });
      if (next !== text) {
        writes.push({ path: to, content: next });
        rewritten.push(to);
        continue;
      }
    }
    if (to !== file) writes.push({ path: to, content: await readBytes(archive, file) });
  }
  for (const [from, to] of moves) if (from.endsWith('/')) writes.push({ path: to, content: '' });

  const entryPoint = moves.get(facts.entryPoint) ?? facts.entryPoint;
  const manifest = await rawManifest(archive);
  const cover = typeof manifest?.cover === 'string' ? manifest.cover : null;
  if (entryPoint !== facts.entryPoint || (cover && moves.has(cover)) || !manifest) {
    // Written explicitly, since a moved entry point has to be named (spec Section 14.1).
    writes.push(
      await manifestWrite(archive, entryPoint, facts.mode, (m) => {
        m.entryPoint = entryPoint;
        if (cover && moves.has(cover)) m.cover = moves.get(cover);
      })
    );
  }
  const result = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), writes, [...moves.keys()]);
  return { bytes: await result.blob.arrayBuffer(), rewritten };
}

/** Documents, other than ones being removed, that link to any of `removed`. */
export async function linksInto(archive: MdzArchiveCore, removed: string[], bytes?: Uint8Array | ArrayBuffer): Promise<string[]> {
  // With the archive's bytes, every document is read at once with zlib (fast).
  const texts = bytes ? readMarkdownTexts(bytes) : undefined;
  const canLink = mayLinkTo(removed);
  const gone = new Set(removed);
  const { files } = listingOf(archive);
  const from: string[] = [];
  for (const doc of files) {
    if (gone.has(doc) || !MdzArchiveCore.isMarkdownFile(doc)) continue;
    const text = await readText(archive, doc, texts);
    if (!canLink(text)) continue;
    const targets = linkedEntries(text, doc, { files });
    if (targets.some((t) => gone.has(t) && t !== doc)) from.push(doc);
  }
  return from;
}

/** Why `removed` can't be removed, or null. */
export function removeProblem(removed: string[], facts: ArchiveFacts): string | null {
  if (removed.includes('manifest.json')) return "manifest.json can't be deleted.";
  if (removed.includes(facts.entryPoint)) {
    return `${facts.entryPoint} is the entry point. Make another document the entry point first.`;
  }
  return null;
}

/** Remove entries (files and directory entries); a removed cover image is cleared from the manifest. */
export async function applyRemove(bytes: ArrayBuffer, removed: string[], facts: ArchiveFacts): Promise<ArrayBuffer> {
  const problem = removeProblem(removed, facts);
  if (problem) throw new Error(problem);
  const archive = await MdzArchiveCore.open(new Uint8Array(bytes));
  const manifest = await rawManifest(archive);
  const writes =
    !manifest || (typeof manifest.cover === 'string' && removed.includes(manifest.cover))
      ? [
          await manifestWrite(archive, facts.entryPoint, facts.mode, (m) => {
            m.entryPoint = m.entryPoint ?? facts.entryPoint;
            if (typeof m.cover === 'string' && removed.includes(m.cover)) delete m.cover;
          }),
        ]
      : [];
  const result = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), writes, removed);
  return result.blob.arrayBuffer();
}

/** Add an empty folder (a directory entry). */
export async function applyNewFolder(bytes: ArrayBuffer, path: string): Promise<ArrayBuffer> {
  const result = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), [{ path: `${path}/`, content: '' }]);
  return result.blob.arrayBuffer();
}

/** Make `path` the entry point, recorded in the manifest. */
export async function applyEntryPoint(bytes: ArrayBuffer, path: string, facts: ArchiveFacts): Promise<ArrayBuffer> {
  const archive = await MdzArchiveCore.open(new Uint8Array(bytes));
  const write = await manifestWrite(archive, path, facts.mode, (m) => {
    m.entryPoint = path;
  });
  const result = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), [write]);
  return result.blob.arrayBuffer();
}

// From mdzip-obsidian src/document-path.ts.

export type NewDocumentPath = { path: string } | { error: string };

/**
 * Turn typed input into an archive path for a new Markdown document:
 * backslashes become `/`, a leading `/` or `./` is dropped, and `.md` is
 * added when there's no Markdown extension. Refuses invalid paths (spec
 * Section 5.4), root-level support-file names (Section 5.5), and paths that
 * match an existing entry ignoring case, since writing one would replace
 * that entry.
 */
export function newDocumentPath(input: string, existing: readonly string[]): NewDocumentPath {
  let path = input.trim().replace(/\\/g, '/');
  while (path.startsWith('/') || path.startsWith('./')) path = path.replace(/^\.?\//, '');
  if (!path) return { error: 'Enter a name for the document.' };
  if (path.endsWith('/')) return { error: 'Enter a file name after the folder.' };
  if (!MdzArchiveCore.isMarkdownFile(path)) path += '.md';

  const problem = MdzArchiveCore.validateArchivePath(path);
  if (problem) return { error: `${path}: ${problem}` };
  if (MdzArchiveCore.isSupportFile(path)) {
    return { error: `${path} is a support file name (it describes the archive). Use another name, or put it in a folder.` };
  }

  const lower = path.toLowerCase();
  for (const other of existing) {
    const otherLower = other.replace(/\/$/, '').toLowerCase();
    if (otherLower === lower) {
      return { error: other === path ? `${path} is already in the archive.` : `${other} is already in the archive.` };
    }
    if (lower.startsWith(`${otherLower}/`) && !other.endsWith('/')) return { error: `${other} is a file, not a folder.` };
    if (otherLower.startsWith(`${lower}/`)) return { error: `${path} is a folder in the archive.` };
  }
  return { path };
}

/** The starting text of a new document: a heading from its file name. */
export function newDocumentText(path: string): string {
  const title = MdzArchiveCore.basename(path).replace(/\.(md|markdown)$/i, '');
  return `# ${title}\n\n`;
}
