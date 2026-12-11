import * as vscode from 'vscode';
import { MdzArchiveCore, MdzPackagerCore } from '@mdzip/core-js';
import {
  applyEntryPoint,
  applyMoves,
  applyNewFolder,
  applyRemove,
  foldersOf,
  linksInto,
  listingOf,
  newDocumentPath,
  newDocumentText,
  newFolderPath,
  planMove,
  planRemove,
  removeProblem,
  type Listing,
} from './archiveEdit';
import { archiveEntryUri, isReadonlyArchive } from './archiveEntryFs';
import { MdzEditorProvider } from './mdzEditorProvider';
import { readArchiveBytes } from './mdzBytes';
import type { ContentsElement, MdzContentsProvider } from './mdzContentsView';

// The archive manager in the MDZip Contents view (#37): new documents and
// folders, adding files (also by dragging them in), rename, move (also by
// dragging inside the view), delete, make entry point, copy path and extract.
// The archive changes themselves (link rewriting on a move, manifest updates)
// are archiveEdit.ts, copied from the Obsidian plugin. Each change reads the
// archive, applies the change with core-js updateFiles (unchanged entries are
// copied over without recompressing) and writes it back; an MDZip editor open
// on the archive reloads through its file watcher.

const TREE_MIME = 'application/vnd.code.tree.mdzip.contents';

/** Root-level files that describe the archive (spec Sections 5.6 and 5.8). */
export type SupportFileKind = 'README' | 'AGENTS';
/** The starting text of a new README.md or AGENTS.md. */
export type SupportFileText = (kind: SupportFileKind) => Promise<Uint8Array>;

/** The stored path of a root-level support file of this kind (any ASCII case, .md or .markdown). */
export function supportFilePath(files: readonly string[], kind: SupportFileKind): string | undefined {
  const wanted = new RegExp(`^${kind}\\.(md|markdown)$`, 'i');
  return files.find((path) => !path.includes('/') && wanted.test(path));
}

interface ArchiveFacts {
  entryPoint: string;
  mode: 'document' | 'project';
}

interface Opened {
  core: MdzArchiveCore;
  bytes: Uint8Array;
  listing: Listing;
  facts: ArchiveFacts;
}

async function openBytes(bytes: Uint8Array): Promise<Opened> {
  const core = await MdzArchiveCore.open(bytes);
  let entryPoint = '';
  try {
    entryPoint = (await core.resolveEntryPoint()) ?? '';
  } catch {
    // No entry point (an archive with no documents yet).
  }
  let mode: 'document' | 'project' = 'document';
  try {
    if ((await core.readManifest())?.mode === 'project') mode = 'project';
  } catch {
    // No or unreadable manifest: document mode.
  }
  return { core, bytes, listing: listingOf(core), facts: { entryPoint, mode } };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const nameOf = (path: string): string => path.split('/').pop() ?? path;
const archiveName = (archive: vscode.Uri): string => archive.path.split('/').pop() ?? 'the archive';
const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The folder a command acts in: the folder clicked, or the folder of the file clicked; the root with none. */
export function folderOf(element: ContentsElement | undefined): string {
  if (!element) return '';
  return element.node.kind === 'folder' ? element.node.path : MdzArchiveCore.dirname(element.node.path);
}

/** The items a command acts on: the selection if the clicked item is in it, else the clicked item. */
function itemsOf(element: ContentsElement | undefined, selected: readonly ContentsElement[] | undefined): ContentsElement[] {
  if (!element) return [];
  if (selected?.some((s) => s.node.path === element.node.path)) return [...selected];
  return [element];
}

/** Drops items inside a folder that's also selected: moving or deleting the folder covers them. */
export function outermost<T extends { node: { path: string; kind: string } }>(items: readonly T[]): T[] {
  const folders = items.filter((i) => i.node.kind === 'folder').map((i) => i.node.path);
  return items.filter((i) => !folders.some((f) => f !== i.node.path && i.node.path.startsWith(`${f}/`)));
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^ERR_[A-Z0-9_]+:\s*/, '');
}

export class ArchiveManager implements vscode.TreeDragAndDropController<ContentsElement> {
  public readonly dragMimeTypes = [TREE_MIME];
  public readonly dropMimeTypes = [TREE_MIME, 'text/uri-list', 'files'];
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly provider: MdzContentsProvider,
    private readonly reveal: (archive: vscode.Uri, path: string) => Promise<void> = async () => {},
    private readonly supportText: SupportFileText = async (kind) => new TextEncoder().encode(`# ${kind}\n`)
  ) {}

  private archiveFor(element: ContentsElement | undefined): vscode.Uri | undefined {
    return element?.archiveUri ?? this.provider.activeArchive;
  }

  private async current(archive: vscode.Uri): Promise<Opened> {
    return openBytes(new Uint8Array(await readArchiveBytes(archive)));
  }

  /**
   * Applies `change` to the archive and saves it, one change at a time per
   * archive. Refuses while the MDZip editor has unsaved changes to it (they'd
   * overwrite this change, or this change them) or when it is read-only.
   */
  public async change(
    archive: vscode.Uri,
    what: string,
    change: (bytes: ArrayBuffer, opened: Opened) => Promise<ArrayBuffer>
  ): Promise<boolean> {
    if (MdzEditorProvider.isDocumentDirty(archive)) {
      const choice = await vscode.window.showWarningMessage(
        `${archiveName(archive)} has unsaved changes in the MDZip editor. Save or revert them, then ${what} again.`,
        'Save MDZip Changes'
      );
      if (choice === 'Save MDZip Changes') {
        await vscode.commands.executeCommand('vscode.openWith', archive, MdzEditorProvider.VIEW_TYPE);
        await vscode.commands.executeCommand('workbench.action.files.save');
      }
      return false;
    }
    const key = archive.toString();
    const run = (this.queues.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        try {
          const stat = await vscode.workspace.fs.stat(archive);
          if (await isReadonlyArchive(archive, stat)) {
            void vscode.window.showErrorMessage(`Couldn't ${what}: ${archiveName(archive)} is read-only.`);
            return false;
          }
          // A status-bar spinner: on a large archive this takes a few seconds.
          await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `MDZip: ${what}` }, async () => {
            const bytes = new Uint8Array(await readArchiveBytes(archive));
            const next = await change(toArrayBuffer(bytes), await openBytes(bytes));
            await vscode.workspace.fs.writeFile(archive, new Uint8Array(next));
          });
          this.provider.refresh();
          return true;
        } catch (error) {
          void vscode.window.showErrorMessage(`Couldn't ${what}: ${message(error)}`);
          return false;
        }
      });
    this.queues.set(key, run);
    return run;
  }

  public async newDocument(element?: ContentsElement): Promise<void> {
    const archive = this.archiveFor(element);
    if (!archive) return;
    const { listing, facts } = await this.current(archive);
    const prefix = folderOf(element) ? `${folderOf(element)}/` : '';
    const entries = [...listing.files, ...listing.dirs];
    const typed = await vscode.window.showInputBox({
      title: `New Document in ${archiveName(archive)}`,
      prompt:
        facts.mode === 'project'
          ? 'Link to it from another document so readers can find it. Folders in the path are created.'
          : 'This archive is a single document, so the new file becomes a part of it, such as a chapter. Link to it from another document so readers can find it.',
      value: `${prefix}Untitled.md`,
      valueSelection: [prefix.length, prefix.length + 'Untitled'.length],
      validateInput: (value) => {
        const checked = newDocumentPath(value, entries);
        return 'error' in checked ? checked.error : undefined;
      },
    });
    if (typed === undefined) return;
    let path = '';
    const done = await this.change(archive, `add ${typed}`, async (bytes, now) => {
      const checked = newDocumentPath(typed, [...now.listing.files, ...now.listing.dirs]);
      if ('error' in checked) throw new Error(checked.error);
      path = checked.path;
      const { blob } = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), [{ path, content: newDocumentText(path) }]);
      return blob.arrayBuffer();
    });
    if (!done) return;
    // In the archive's own MDZip editor, as a click on it in the Contents view does.
    await MdzEditorProvider.revealEntry(archive, path);
    await this.reveal(archive, path);
  }

  /**
   * Adds README.md or AGENTS.md at the root, or shows the one already there.
   * The entry point stays where it is: an archive without a manifest gets one
   * naming it, so the new root-level file can't change which document opens.
   */
  public async addSupportFile(kind: SupportFileKind, element?: ContentsElement): Promise<void> {
    const archive = this.archiveFor(element);
    if (!archive) return;
    const name = `${kind}.md`;
    let path = supportFilePath((await this.current(archive)).listing.files, kind);
    if (!path) {
      const text = await this.supportText(kind);
      const done = await this.change(archive, `add ${name}`, async (bytes, now) => {
        if (supportFilePath(now.listing.files, kind)) throw new Error(`the archive already has a ${name}`);
        const manifest = await now.core.readManifest().catch(() => null);
        const options = manifest || !now.facts.entryPoint
          ? undefined
          : { manifest: MdzPackagerCore.createManifest({ entryPoint: now.facts.entryPoint, mode: now.facts.mode }) };
        const { blob } = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), [{ path: name, content: text }], [], options);
        const next = await blob.arrayBuffer();
        const after = await openBytes(new Uint8Array(next));
        if (after.facts.entryPoint !== now.facts.entryPoint) {
          throw new Error(`adding it would change the entry point from ${now.facts.entryPoint}; nothing was changed`);
        }
        return next;
      });
      if (!done) return;
      path = name;
    }
    await MdzEditorProvider.revealEntry(archive, path);
    await this.reveal(archive, path);
  }

  /**
   * Removes images no document uses (the view marks them "unused"). Asks
   * first; an image that a document has started using since is kept.
   */
  public async removeUnused(element?: ContentsElement, selected?: readonly ContentsElement[]): Promise<void> {
    const archive = this.archiveFor(element);
    const items = itemsOf(element, selected).filter((i) => i.node.kind !== 'folder');
    if (!archive || items.length === 0) return;
    const names = items.map((i) => i.node.path);
    const choice = await vscode.window.showWarningMessage(
      items.length === 1 ? `Remove ${names[0]} from ${archiveName(archive)}?` : `Remove ${plural(items.length, 'unused image')} from ${archiveName(archive)}?`,
      { modal: true, detail: `No document in the archive uses ${items.length === 1 ? 'it' : 'them'}. This can't be undone.${items.length === 1 ? '' : `\n\n${names.join('\n')}`}` },
      'Remove'
    );
    if (choice !== 'Remove') return;
    let kept: string[] = [];
    const done = await this.change(archive, `remove ${items.length === 1 ? names[0] : plural(items.length, 'unused image')}`, async (bytes, now) => {
      const unused = new Set((await now.core.findOrphanedAssets({ scanMode: 'all-markdown' })).orphanedAssetPaths);
      const remove = names.filter((n) => unused.has(n));
      kept = names.filter((n) => !unused.has(n));
      if (remove.length === 0) throw new Error(`${kept.join(', ')} ${kept.length === 1 ? 'is' : 'are'} used by a document now`);
      const { blob } = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), [], remove);
      return blob.arrayBuffer();
    });
    if (done && kept.length) {
      void vscode.window.showInformationMessage(`Kept ${kept.join(', ')}: a document uses ${kept.length === 1 ? 'it' : 'them'} now.`);
    }
  }

  /** Shows the archive's entry point in its MDZip editor (the view's Home button). */
  public async openEntryPoint(element?: ContentsElement): Promise<void> {
    const archive = this.archiveFor(element);
    if (!archive) return;
    const { entryPoint } = (await this.current(archive)).facts;
    if (!entryPoint) {
      await vscode.commands.executeCommand('vscode.openWith', archive, MdzEditorProvider.VIEW_TYPE);
      return;
    }
    await MdzEditorProvider.revealEntry(archive, entryPoint);
    await this.reveal(archive, entryPoint);
  }

  public async newFolder(element?: ContentsElement): Promise<void> {
    const archive = this.archiveFor(element);
    if (!archive) return;
    const { listing } = await this.current(archive);
    const prefix = folderOf(element) ? `${folderOf(element)}/` : '';
    const typed = await vscode.window.showInputBox({
      title: `New Folder in ${archiveName(archive)}`,
      value: `${prefix}Untitled`,
      valueSelection: [prefix.length, prefix.length + 'Untitled'.length],
      validateInput: (value) => {
        const checked = newFolderPath(value, listing);
        return 'error' in checked ? checked.error : undefined;
      },
    });
    if (typed === undefined) return;
    let path = '';
    const done = await this.change(archive, `add the folder ${typed}`, async (bytes, now) => {
      const checked = newFolderPath(typed, now.listing);
      if ('error' in checked) throw new Error(checked.error);
      path = checked.path;
      return applyNewFolder(bytes, path);
    });
    if (done) await this.reveal(archive, path);
  }

  public async addFiles(element?: ContentsElement): Promise<void> {
    const archive = this.archiveFor(element);
    if (!archive) return;
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: true,
      canSelectMany: true,
      openLabel: 'Add to Archive',
      title: `Add Files to ${archiveName(archive)}${folderOf(element) ? ` / ${folderOf(element)}` : ''}`,
    });
    if (picked?.length) await this.addUris(archive, folderOf(element), picked);
  }

  /** Adds files and folders from disk (or any file system) to `folder` in the archive. */
  public async addUris(archive: vscode.Uri, folder: string, uris: readonly vscode.Uri[]): Promise<void> {
    const files: { path: string; source: vscode.Uri }[] = [];
    const collect = async (uri: vscode.Uri, path: string): Promise<void> => {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type & vscode.FileType.Directory) {
        for (const [name] of await vscode.workspace.fs.readDirectory(uri)) {
          await collect(vscode.Uri.joinPath(uri, name), `${path}/${name}`);
        }
      } else {
        files.push({ path, source: uri });
      }
    };
    try {
      for (const uri of uris) {
        if (uri.toString() === archive.toString()) throw new Error("an archive can't be added to itself");
        await collect(uri, join(folder, nameOf(uri.path)));
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Couldn't add the files: ${message(error)}`);
      return;
    }
    if (!files.length) return;
    for (const file of files) {
      const problem = MdzArchiveCore.validateArchivePath(file.path);
      if (problem) {
        void vscode.window.showErrorMessage(`Couldn't add ${file.path}: ${problem}`);
        return;
      }
      if (file.path === 'manifest.json') {
        void vscode.window.showErrorMessage("Couldn't add manifest.json: it would replace the archive's own. Use Edit Manifest as JSON to change it.");
        return;
      }
    }
    const { listing } = await this.current(archive);
    const existing = new Set(listing.files.map((f) => f.toLowerCase()));
    const replacing = files.filter((f) => existing.has(f.path.toLowerCase()));
    if (replacing.length) {
      const names = replacing.slice(0, 5).map((f) => f.path).join(', ') + (replacing.length > 5 ? ', ...' : '');
      const choice = await vscode.window.showWarningMessage(
        `Replace ${plural(replacing.length, 'file')} already in ${archiveName(archive)}?`,
        { modal: true, detail: names },
        'Replace'
      );
      if (choice !== 'Replace') return;
    }
    const what = files.length === 1 ? `add ${files[0].path}` : `add ${plural(files.length, 'file')}`;
    const done = await this.change(archive, what, async (bytes) => {
      const writes = await Promise.all(
        files.map(async (f) => ({ path: f.path, content: await vscode.workspace.fs.readFile(f.source) }))
      );
      const { blob } = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), writes);
      return blob.arrayBuffer();
    });
    if (done) {
      vscode.window.setStatusBarMessage(`Added ${plural(files.length, 'file')} to ${archiveName(archive)}.`, 5000);
      await this.reveal(archive, files[0].path);
    }
  }

  public async rename(element?: ContentsElement): Promise<void> {
    if (!element) return;
    const { archiveUri: archive, node } = element;
    const isFolder = node.kind === 'folder';
    const { listing } = await this.current(archive);
    const start = node.path.lastIndexOf('/') + 1;
    const dot = node.path.lastIndexOf('.');
    const end = isFolder || dot <= start ? node.path.length : dot;
    const typed = await vscode.window.showInputBox({
      title: `Rename ${node.name}`,
      prompt: 'Change the name, or the folders too to move it. Links to it in the archive are updated.',
      value: node.path,
      valueSelection: [start, end],
      validateInput: (value) => {
        const plan = planMove(listing, node.path, value, isFolder);
        return 'error' in plan ? plan.error : undefined;
      },
    });
    if (typed === undefined) return;
    await this.move(archive, [{ path: node.path, isFolder, target: typed }]);
  }

  public async moveTo(element?: ContentsElement, selected?: readonly ContentsElement[]): Promise<void> {
    const items = outermost(itemsOf(element, selected)).filter((i) => i.node.kind !== 'manifest');
    if (!items.length || !element) return;
    const archive = element.archiveUri;
    const { listing } = await this.current(archive);
    const parents = new Set(items.map((i) => MdzArchiveCore.dirname(i.node.path)));
    const folders = ['', ...foldersOf(listing)].filter(
      (f) =>
        !(parents.size === 1 && parents.has(f)) &&
        !items.some((i) => i.node.kind === 'folder' && (f === i.node.path || f.startsWith(`${i.node.path}/`)))
    );
    if (!folders.length) {
      void vscode.window.showInformationMessage('There is no other folder to move it to. Use New Folder first, or Rename to move it into a new folder.');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      folders.map((f) => ({ label: f ? `$(folder) ${f}` : '$(root-folder) /', description: f ? undefined : 'top level of the archive', folder: f })),
      { title: items.length === 1 ? `Move ${items[0].node.name} to` : `Move ${plural(items.length, 'item')} to`, placeHolder: 'Choose a folder in the archive' }
    );
    if (!pick) return;
    await this.moveInto(archive, items, pick.folder);
  }

  /** Moves items into `folder` (a drag in the view; Move to...). Items already there are left. */
  public async moveInto(archive: vscode.Uri, items: readonly ContentsElement[], folder: string): Promise<void> {
    const moving = outermost(items).filter(
      (i) =>
        i.node.kind !== 'manifest' &&
        MdzArchiveCore.dirname(i.node.path) !== folder &&
        !(i.node.kind === 'folder' && (folder === i.node.path || folder.startsWith(`${i.node.path}/`)))
    );
    if (!moving.length) return;
    await this.move(
      archive,
      moving.map((i) => ({ path: i.node.path, isFolder: i.node.kind === 'folder', target: join(folder, i.node.name) }))
    );
  }

  private async move(archive: vscode.Uri, items: { path: string; isFolder: boolean; target: string }[]): Promise<void> {
    let rewritten: string[] = [];
    let firstTarget = '';
    const what = items.length === 1 ? `move ${items[0].path}` : `move ${plural(items.length, 'item')}`;
    const done = await this.change(archive, what, async (bytes, now) => {
      const moves = new Map<string, string>();
      for (const item of items) {
        const plan = planMove(now.listing, item.path, item.target, item.isFolder);
        if ('error' in plan) throw new Error(plan.error);
        firstTarget ||= plan.target;
        for (const [from, to] of plan.moves) moves.set(from, to);
      }
      const targets = [...moves.values()].map((t) => t.toLowerCase());
      if (new Set(targets).size !== targets.length) throw new Error('two of them would end up with the same name.');
      const result = await applyMoves(bytes, moves, now.facts);
      rewritten = result.rewritten;
      return result.bytes;
    });
    if (!done) return;
    const linkNote = rewritten.length ? ` Updated links in ${plural(rewritten.length, 'document')}.` : '';
    vscode.window.setStatusBarMessage(
      `${items.length === 1 ? `Moved ${nameOf(items[0].path)} to ${firstTarget}` : `Moved ${plural(items.length, 'item')}`}.${linkNote}`,
      5000
    );
    await this.reveal(archive, firstTarget);
  }

  public async delete(element?: ContentsElement, selected?: readonly ContentsElement[]): Promise<void> {
    const items = outermost(itemsOf(element, selected));
    if (!items.length || !element) return;
    const archive = element.archiveUri;
    // Reads every document for the links into what's deleted: a moment on a large archive.
    const checked = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'MDZip: checking links' },
      async () => {
        const opened = await this.current(archive);
        const removed = [...new Set(items.flatMap((i) => planRemove(opened.listing, i.node.path, i.node.kind === 'folder')))];
        const problem = removeProblem(removed, opened.facts);
        if (problem) return { problem };
        const linkedFrom = await linksInto(opened.core, removed, opened.bytes);
        const cover = (await opened.core.readManifest().catch(() => null))?.cover;
        return { removed, linkedFrom, cover };
      }
    );
    if ('problem' in checked) {
      void vscode.window.showErrorMessage(checked.problem as string);
      return;
    }
    const { removed, linkedFrom, cover } = checked;
    const files = removed.filter((p) => !p.endsWith('/'));
    const detail: string[] = [];
    if (items.length === 1 && items[0].node.kind === 'folder') {
      detail.push(files.length ? `The folder and the ${plural(files.length, 'file')} in it are deleted.` : 'The folder is empty.');
    } else if (items.length > 1) {
      detail.push(`${plural(files.length, 'file')} in all.`);
    }
    if (linkedFrom.length) detail.push(`Linked from ${linkedFrom.join(', ')}. Those links will stop working.`);
    if (cover && removed.includes(cover)) detail.push(`${cover} is the archive's cover image; the cover will be cleared.`);
    detail.push("This can't be undone, except by restoring the archive from version control or a backup.");
    const title =
      items.length === 1
        ? `Delete ${items[0].node.kind === 'folder' ? 'the folder ' : ''}${items[0].node.path} from ${archiveName(archive)}?`
        : `Delete ${plural(items.length, 'item')} from ${archiveName(archive)}?`;
    const choice = await vscode.window.showWarningMessage(title, { modal: true, detail: detail.join('\n\n') }, 'Delete');
    if (choice !== 'Delete') return;
    const done = await this.change(archive, items.length === 1 ? `delete ${items[0].node.path}` : `delete ${plural(items.length, 'item')}`, async (bytes, now) => {
      const again = [...new Set(items.flatMap((i) => planRemove(now.listing, i.node.path, i.node.kind === 'folder')))];
      return applyRemove(bytes, again, now.facts);
    });
    if (done) await closeTabsOf(archive, removed);
  }

  public async setEntryPoint(element?: ContentsElement): Promise<void> {
    if (!element || element.node.kind !== 'document') return;
    const { archiveUri: archive, node } = element;
    const done = await this.change(archive, `make ${node.path} the entry point`, (bytes, now) => applyEntryPoint(bytes, node.path, now.facts));
    if (done) vscode.window.setStatusBarMessage(`${node.path} is now the entry point of ${archiveName(archive)}.`, 5000);
  }

  public async copyPath(element?: ContentsElement, selected?: readonly ContentsElement[]): Promise<void> {
    const items = itemsOf(element, selected);
    if (items.length) await vscode.env.clipboard.writeText(items.map((i) => i.node.path).join('\n'));
  }

  public async extract(element?: ContentsElement, selected?: readonly ContentsElement[]): Promise<void> {
    const items = outermost(itemsOf(element, selected));
    if (!items.length || !element) return;
    const archive = element.archiveUri;
    const near = vscode.Uri.joinPath(archive, '..');
    const { core, listing } = await this.current(archive);
    const outputs: { path: string; target: vscode.Uri }[] = [];
    if (items.length === 1 && items[0].node.kind !== 'folder') {
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(near, items[0].node.name),
        saveLabel: 'Extract',
        title: `Extract ${items[0].node.path}`,
      });
      if (!target) return;
      outputs.push({ path: items[0].node.path, target });
    } else {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        defaultUri: near,
        openLabel: 'Extract Here',
        title: items.length === 1 ? `Extract the folder ${items[0].node.path} into` : `Extract ${plural(items.length, 'item')} into`,
      });
      const into = picked?.[0];
      if (!into) return;
      for (const item of items) {
        const base = MdzArchiveCore.dirname(item.node.path);
        const paths = item.node.kind === 'folder' ? listing.files.filter((f) => f.startsWith(`${item.node.path}/`)) : [item.node.path];
        for (const path of paths) {
          const relative = base ? path.slice(base.length + 1) : path;
          outputs.push({ path, target: vscode.Uri.joinPath(into, ...relative.split('/')) });
        }
      }
      const existing: string[] = [];
      for (const output of outputs) {
        try {
          await vscode.workspace.fs.stat(output.target);
          existing.push(output.target.fsPath);
        } catch {
          // Not there yet.
        }
      }
      if (existing.length) {
        const choice = await vscode.window.showWarningMessage(
          `Replace ${plural(existing.length, 'file')} that already exist?`,
          { modal: true, detail: existing.slice(0, 5).join('\n') + (existing.length > 5 ? '\n...' : '') },
          'Replace'
        );
        if (choice !== 'Replace') return;
      }
    }
    try {
      for (const output of outputs) await vscode.workspace.fs.writeFile(output.target, await core.readBytes(output.path));
    } catch (error) {
      void vscode.window.showErrorMessage(`Couldn't extract: ${message(error)}`);
      return;
    }
    const shown = outputs.length === 1 ? outputs[0].target : vscode.Uri.joinPath(outputs[0].target, '..');
    const choice = await vscode.window.showInformationMessage(
      `Extracted ${plural(outputs.length, 'file')} from ${archiveName(archive)}.`,
      'Reveal in File Explorer'
    );
    if (choice) await vscode.commands.executeCommand('revealFileInOS', shown);
  }

  // Drag and drop: inside the view moves items; files dragged in from the
  // Explorer or the desktop are added to the folder dropped on.

  public handleDrag(source: readonly ContentsElement[], dataTransfer: vscode.DataTransfer): void {
    dataTransfer.set(TREE_MIME, new vscode.DataTransferItem(source));
  }

  public async handleDrop(target: ContentsElement | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const archive = target?.archiveUri ?? this.provider.activeArchive;
    if (!archive) return;
    const folder = folderOf(target);
    const inside = dataTransfer.get(TREE_MIME)?.value as ContentsElement[] | undefined;
    if (inside?.length) {
      const same = inside.filter((i) => i.archiveUri.toString() === archive.toString());
      if (same.length) await this.moveInto(archive, same, folder);
      return;
    }
    const uriList = await dataTransfer.get('text/uri-list')?.asString();
    if (uriList) {
      const uris = uriList
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => vscode.Uri.parse(line, true));
      if (uris.length) {
        await this.addUris(archive, folder, uris);
        return;
      }
    }
    // Files from the desktop that VS Code passes as file data only.
    const dropped: { name: string; data: Uint8Array }[] = [];
    for (const [, item] of dataTransfer) {
      const file = item.asFile();
      if (file) dropped.push({ name: file.name, data: await file.data() });
    }
    if (!dropped.length) return;
    await this.addData(archive, folder, dropped);
  }

  private async addData(archive: vscode.Uri, folder: string, dropped: { name: string; data: Uint8Array }[]): Promise<void> {
    const writes = dropped.map((d) => ({ path: join(folder, d.name), content: d.data }));
    for (const write of writes) {
      const problem = MdzArchiveCore.validateArchivePath(write.path) ?? (write.path === 'manifest.json' ? "it would replace the archive's own manifest" : null);
      if (problem) {
        void vscode.window.showErrorMessage(`Couldn't add ${write.path}: ${problem}`);
        return;
      }
    }
    const { listing } = await this.current(archive);
    const existing = new Set(listing.files.map((f) => f.toLowerCase()));
    const replacing = writes.filter((w) => existing.has(w.path.toLowerCase()));
    if (replacing.length) {
      const choice = await vscode.window.showWarningMessage(
        `Replace ${plural(replacing.length, 'file')} already in ${archiveName(archive)}?`,
        { modal: true, detail: replacing.map((w) => w.path).join(', ') },
        'Replace'
      );
      if (choice !== 'Replace') return;
    }
    const done = await this.change(archive, `add ${plural(writes.length, 'file')}`, async (bytes) => {
      const { blob } = await MdzArchiveCore.updateFiles(new Uint8Array(bytes), writes);
      return blob.arrayBuffer();
    });
    if (done) await this.reveal(archive, writes[0].path);
  }
}

/** Closes editor tabs showing entries that were deleted, so they don't linger as unsaved files. */
async function closeTabsOf(archive: vscode.Uri, removed: readonly string[]): Promise<void> {
  const uris = new Set(removed.filter((p) => !p.endsWith('/')).map((p) => archiveEntryUri(archive, p).toString()));
  const tabs = vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.filter((tab) => {
      const uri = (tab.input as { uri?: unknown } | undefined)?.uri;
      return uri instanceof vscode.Uri && uris.has(uri.toString()) && !tab.isDirty;
    })
  );
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
}

/**
 * Registers the manager's commands. A menu passes the item clicked and the
 * selection; a key binding (F2, Delete) passes nothing, so `selection` is used.
 * The New and Add commands with nothing act on the top of the archive.
 */
export function registerArchiveManager(
  context: vscode.ExtensionContext,
  manager: ArchiveManager,
  selection: () => readonly ContentsElement[]
): void {
  const command = (
    id: string,
    run: (element?: ContentsElement, selected?: readonly ContentsElement[]) => Promise<void>,
    useSelection: boolean
  ) =>
    vscode.commands.registerCommand(id, (element?: unknown, selected?: unknown) => {
      if (isContentsElement(element)) {
        return run(element, Array.isArray(selected) ? selected.filter(isContentsElement) : undefined);
      }
      const current = useSelection ? selection() : [];
      return run(current[0], current);
    });
  context.subscriptions.push(
    command('mdzip.contents.newDocument', (e) => manager.newDocument(e), false),
    command('mdzip.contents.newFolder', (e) => manager.newFolder(e), false),
    command('mdzip.contents.addFiles', (e) => manager.addFiles(e), false),
    command('mdzip.contents.rename', (e) => manager.rename(e), true),
    command('mdzip.contents.moveTo', (e, s) => manager.moveTo(e, s), true),
    command('mdzip.contents.delete', (e, s) => manager.delete(e, s), true),
    command('mdzip.contents.setEntryPoint', (e) => manager.setEntryPoint(e), true),
    command('mdzip.contents.copyPath', (e, s) => manager.copyPath(e, s), true),
    command('mdzip.contents.extract', (e, s) => manager.extract(e, s), true),
    command('mdzip.contents.openEntryPoint', (e) => manager.openEntryPoint(e), false),
    command('mdzip.contents.removeUnused', (e, s) => manager.removeUnused(e, s), true),
    // VS Code's JSON editor, checked against the manifest schema (#29); a click shows the form instead.
    command('mdzip.contents.editManifestJson', async (e) => {
      const archive = e?.archiveUri;
      if (archive) await vscode.commands.executeCommand('mdzip.editManifest', archive);
    }, true),
    // Add when missing, Open when there (the menu shows one of each pair).
    command('mdzip.contents.addReadme', (e) => manager.addSupportFile('README', e), false),
    command('mdzip.contents.openReadme', (e) => manager.addSupportFile('README', e), false),
    command('mdzip.contents.addAgents', (e) => manager.addSupportFile('AGENTS', e), false),
    command('mdzip.contents.openAgents', (e) => manager.addSupportFile('AGENTS', e), false)
  );
}

function isContentsElement(value: unknown): value is ContentsElement {
  const v = value as Partial<ContentsElement> | undefined;
  return !!v && v.archiveUri instanceof vscode.Uri && typeof v.node?.path === 'string';
}
