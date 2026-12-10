import * as crypto from 'crypto';
import { promises as fsPromises } from 'fs';
import * as vscode from 'vscode';
import { MdzArchiveCore } from '@mdzip/core-js';
import { MdzEditorProvider } from './mdzEditorProvider';
import { readArchiveBytes } from './mdzBytes';
import { MANIFEST_PATH, checkManifestEntryText, replaceZipEntry } from './manifestEntry';

// A file system for the files inside an .mdz, so any VS Code editor can open
// one: draw.io for a .drawio.svg, the PDF viewer for a .pdf, the text editor
// for a .json, and so on. Reads come from the archive; a save writes that one
// entry back with @mdzip/core-js, which keeps every other entry and manifest
// field as it was. An MDZip editor open on the same archive reloads through
// its own file watcher.
//
// **MDZip: Open Archive as Folder** adds an archive to the workspace through
// this file system, so the Explorer can browse it and create, delete, rename
// and move files and folders in it (#7). Each change patches the archive with
// updateFiles, which copies unchanged entries without recompressing them.
//
// URI: mdzip-entry://<id>/<archive name>/<entry path>. The path is what
// people see (tab title: the entry's name; breadcrumb: spike.mdz > files >
// sample.pdf), and editors chosen by file pattern (*.drawio.svg) match as they
// would on disk. <id> is a short hash of the archive's URI, kept in the
// authority because webviews (the PDF viewer, for one) drop a URI's query when
// they load a resource. The id → archive map is stored in the extension's
// global state, so links still work after a window reload.

export const ARCHIVE_ENTRY_SCHEME = 'mdzip-entry';
const ARCHIVE_IDS_KEY = 'mdzip.archiveEntryIds';
const MAX_ARCHIVE_IDS = 200;
let archiveIds: vscode.Memento | undefined;
const knownArchives = new Map<string, string>();

function archiveId(archiveUri: vscode.Uri): string {
  return crypto.createHash('sha256').update(archiveUri.toString()).digest('hex').slice(0, 16);
}

function rememberArchive(id: string, archiveUri: vscode.Uri): void {
  if (knownArchives.get(id) === archiveUri.toString()) return;
  knownArchives.set(id, archiveUri.toString());
  if (!archiveIds) return;
  const stored = { ...(archiveIds.get<Record<string, string>>(ARCHIVE_IDS_KEY) ?? {}), [id]: archiveUri.toString() };
  const ids = Object.keys(stored);
  for (const old of ids.slice(0, Math.max(0, ids.length - MAX_ARCHIVE_IDS))) delete stored[old];
  void archiveIds.update(ARCHIVE_IDS_KEY, stored);
}

export function archiveEntryUri(archiveUri: vscode.Uri, entryPath: string): vscode.Uri {
  const id = archiveId(archiveUri);
  rememberArchive(id, archiveUri);
  const name = archiveUri.path.split('/').pop() || 'archive.mdz';
  return vscode.Uri.from({ scheme: ARCHIVE_ENTRY_SCHEME, authority: id, path: `/${name}${entryPath ? `/${entryPath}` : ''}` });
}

export function parseArchiveEntryUri(uri: vscode.Uri): { archiveUri: vscode.Uri; entryPath: string } {
  const match = /^\/[^/]+(?:\/(.*))?$/.exec(uri.path);
  const id = uri.authority.toLowerCase();
  const archive = knownArchives.get(id) ?? archiveIds?.get<Record<string, string>>(ARCHIVE_IDS_KEY)?.[id];
  if (!match || !archive) throw vscode.FileSystemError.FileNotFound(uri);
  knownArchives.set(id, archive);
  return { archiveUri: vscode.Uri.parse(archive, true), entryPath: (match[1] ?? '').replace(/\/+$/, '') };
}

/**
 * Read-only when the archive file is, or when its file system can't be
 * written (a git version, for example): its entries then open read-only.
 * VS Code doesn't report a read-only file's permissions on Windows, so a file
 * on disk is checked directly, as the MDZip editor does (mdzDocument.ts).
 */
async function isReadonlyArchive(archiveUri: vscode.Uri, stat: vscode.FileStat): Promise<boolean> {
  if (stat.permissions === vscode.FilePermission.Readonly) return true;
  if (vscode.workspace.fs.isWritableFileSystem(archiveUri.scheme) === false) return true;
  if (archiveUri.scheme !== 'file') return false;
  try {
    return ((await fsPromises.stat(archiveUri.fsPath)).mode & 0o200) === 0;
  } catch {
    return false;
  }
}

interface CachedArchive {
  mtime: number;
  size: number;
  archive: MdzArchiveCore;
  bytes: Uint8Array;
}

export class ArchiveEntryFileSystem implements vscode.FileSystemProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  public readonly onDidChangeFile = this.emitter.event;
  private readonly cache = new Map<string, CachedArchive>();
  /** Folders made with New Folder that have no files yet. A ZIP has no empty folders, so they live here until a file goes in. */
  private readonly emptyFolders = new Map<string, Set<string>>();
  /** One change at a time per archive, so two quick changes can't both start from the same bytes. */
  private readonly queues = new Map<string, Promise<unknown>>();

  private emptyFoldersOf(archiveUri: vscode.Uri): Set<string> {
    const key = archiveUri.toString();
    let folders = this.emptyFolders.get(key);
    if (!folders) {
      folders = new Set();
      this.emptyFolders.set(key, folders);
    }
    return folders;
  }

  private queue<T>(archiveUri: vscode.Uri, task: () => Promise<T>): Promise<T> {
    const key = archiveUri.toString();
    const run = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
    this.queues.set(key, run);
    return run;
  }

  /** Throws (and offers to save) when the MDZip editor has unsaved changes to this archive. */
  private refuseWhileDirty(archiveUri: vscode.Uri, action: string): void {
    if (!MdzEditorProvider.isDocumentDirty(archiveUri)) return;
    // Changing the archive now would be overwritten by the MDZip editor's next save (or overwrite its changes).
    const name = archiveUri.path.split('/').pop() ?? 'The archive';
    const message = `${name} has unsaved changes in the MDZip editor. Save or revert them, then ${action} again.`;
    void vscode.window.showWarningMessage(message, 'Save MDZip Changes').then(async (choice) => {
      if (choice === 'Save MDZip Changes') {
        await vscode.commands.executeCommand('vscode.openWith', archiveUri, MdzEditorProvider.VIEW_TYPE);
        await vscode.commands.executeCommand('workbench.action.files.save');
      }
    });
    throw vscode.FileSystemError.Unavailable(message);
  }

  /** Writes and removes entries with core-js and saves the archive. A core-js refusal (moving the entry point, a bad name) becomes a readable error. */
  private async patch(
    archiveUri: vscode.Uri,
    bytes: Uint8Array,
    writes: { path: string; content: Uint8Array }[],
    removals: string[],
    manifest?: Awaited<ReturnType<MdzArchiveCore['readManifest']>>
  ): Promise<void> {
    let next: Uint8Array;
    try {
      const { blob } = await MdzArchiveCore.updateFiles(bytes, writes, removals, manifest ? { manifest } : undefined);
      next = new Uint8Array(await blob.arrayBuffer());
    } catch (error) {
      throw vscode.FileSystemError.NoPermissions(readableCoreError(error));
    }
    await vscode.workspace.fs.writeFile(archiveUri, next);
    this.cache.delete(archiveUri.toString());
  }

  private async open(archiveUri: vscode.Uri): Promise<CachedArchive & { stat: vscode.FileStat }> {
    const stat = await vscode.workspace.fs.stat(archiveUri);
    const key = archiveUri.toString();
    const cached = this.cache.get(key);
    if (cached && cached.mtime === stat.mtime && cached.size === stat.size) return { ...cached, stat };
    const bytes = new Uint8Array(await readArchiveBytes(archiveUri));
    const entry = { mtime: stat.mtime, size: stat.size, bytes, archive: await MdzArchiveCore.open(bytes) };
    this.cache.set(key, entry);
    return { ...entry, stat };
  }

  public async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    const { archive, stat } = await this.open(archiveUri);
    const times = { ctime: stat.ctime, mtime: stat.mtime };
    const readonly = await isReadonlyArchive(archiveUri, stat) ? { permissions: vscode.FilePermission.Readonly } : {};
    if (entryPath && archive.hasEntry(entryPath)) {
      const size = archive.listEntries().find((e) => e.path === entryPath)?.byteSize ?? 0;
      return { type: vscode.FileType.File, size, ...times, ...readonly };
    }
    if (!entryPath || archive.listPaths().some((p) => p.startsWith(`${entryPath}/`))
      || [...this.emptyFoldersOf(archiveUri)].some((f) => f === entryPath || f.startsWith(`${entryPath}/`))) {
      return { type: vscode.FileType.Directory, size: 0, ...times, ...readonly };
    }
    throw vscode.FileSystemError.FileNotFound(uri);
  }

  public async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    const { archive } = await this.open(archiveUri);
    const prefix = entryPath ? `${entryPath}/` : '';
    const children = new Map<string, vscode.FileType>();
    for (const path of archive.listPaths()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) children.set(rest, vscode.FileType.File);
      else children.set(rest.slice(0, slash), vscode.FileType.Directory);
    }
    for (const folder of this.emptyFoldersOf(archiveUri)) {
      if (!folder.startsWith(prefix)) continue;
      const name = folder.slice(prefix.length).split('/')[0];
      if (name && !children.has(name)) children.set(name, vscode.FileType.Directory);
    }
    return [...children];
  }

  public async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    const { archive } = await this.open(archiveUri);
    if (!archive.hasEntry(entryPath)) throw vscode.FileSystemError.FileNotFound(uri);
    return archive.readBytes(entryPath);
  }

  public async writeFile(uri: vscode.Uri, content: Uint8Array, options: { create: boolean; overwrite: boolean }): Promise<void> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    this.refuseWhileDirty(archiveUri, `save ${uri.path.split('/').pop()}`);
    await this.queue(archiveUri, async () => {
      const { archive, bytes, stat } = await this.open(archiveUri);
      if (await isReadonlyArchive(archiveUri, stat)) throw vscode.FileSystemError.NoPermissions(uri);
      if (!entryPath) throw vscode.FileSystemError.FileIsADirectory(uri);
      const exists = archive.hasEntry(entryPath);
      if (!exists && !options.create) throw vscode.FileSystemError.FileNotFound(uri);
      if (exists && !options.overwrite) throw vscode.FileSystemError.FileExists(uri);
      if (!exists && archive.listPaths().some((p) => p.startsWith(`${entryPath}/`))) throw vscode.FileSystemError.FileIsADirectory(uri);
      let warnings: string[] = [];
      if (entryPath === MANIFEST_PATH) {
        let next: Uint8Array;
        ({ next, warnings } = await this.manifestBytes(archive, bytes, content));
        await vscode.workspace.fs.writeFile(archiveUri, next);
        this.cache.delete(archiveUri.toString());
      } else {
        await this.patch(archiveUri, bytes, [{ path: entryPath, content }], []);
      }
      // The file's folders are real now.
      const folders = this.emptyFoldersOf(archiveUri);
      for (const folder of [...folders]) if (entryPath.startsWith(`${folder}/`)) folders.delete(folder);
      this.emitter.fire([{ type: exists ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
      if (warnings.length) {
        void vscode.window.showWarningMessage(`Saved manifest.json, but ${warnings.join('; ')}.`);
      }
    });
  }

  /**
   * The archive with manifest.json holding exactly `content`: not reformatted
   * or timestamped, as core-js's updateFiles would. Refuses text that isn't a
   * JSON object, and asks before writing an invalid critical field.
   */
  private async manifestBytes(archive: MdzArchiveCore, bytes: Uint8Array, content: Uint8Array): Promise<{ next: Uint8Array; warnings: string[] }> {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(content);
    } catch {
      throw vscode.FileSystemError.Unavailable('manifest.json was not saved: it is not UTF-8 text.');
    }
    const check = checkManifestEntryText(text, archive.listPaths());
    if (check.error) {
      throw vscode.FileSystemError.Unavailable(`Not saved: ${check.error}. Fix it and save again.`);
    }
    if (check.critical) {
      const choice = await vscode.window.showWarningMessage(
        `Save manifest.json with an invalid value? ${check.critical}.`,
        { modal: true, detail: 'MDZip apps may refuse to open the archive, or open the wrong document, and other changes to it will fail until this is fixed.' },
        'Save Anyway'
      );
      if (choice !== 'Save Anyway') throw vscode.FileSystemError.Unavailable(`manifest.json was not saved: ${check.critical}.`);
    }
    let next: Uint8Array;
    try {
      next = replaceZipEntry(bytes, MANIFEST_PATH, content);
    } catch (error) {
      throw vscode.FileSystemError.Unavailable(`manifest.json was not saved: ${error instanceof Error ? error.message : String(error)}.`);
    }
    // Never write an archive that doesn't read back as written.
    const written = await MdzArchiveCore.open(next).then((a) => a.readBytes(MANIFEST_PATH)).catch(() => undefined);
    if (!written || Buffer.compare(Buffer.from(written), Buffer.from(content)) !== 0) {
      throw vscode.FileSystemError.Unavailable('manifest.json was not saved: the archive could not be updated safely.');
    }
    return { next, warnings: check.warnings };
  }

  // Watching: a change to the archive on disk is reported as a change to the watched entry,
  // so an editor showing it can offer to reload.
  public watch(uri: vscode.Uri): vscode.Disposable {
    let archiveUri: vscode.Uri;
    try {
      archiveUri = parseArchiveEntryUri(uri).archiveUri;
    } catch {
      return new vscode.Disposable(() => {});
    }
    if (archiveUri.scheme !== 'file') return new vscode.Disposable(() => {});
    const folder = vscode.Uri.joinPath(archiveUri, '..');
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, archiveUri.path.split('/').pop() ?? '')
    );
    const changed = (): void => {
      this.cache.delete(archiveUri.toString());
      this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
    };
    watcher.onDidChange(changed);
    watcher.onDidCreate(changed);
    return watcher;
  }

  public async createDirectory(uri: vscode.Uri): Promise<void> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    const { archive, stat } = await this.open(archiveUri);
    if (await isReadonlyArchive(archiveUri, stat)) throw vscode.FileSystemError.NoPermissions(uri);
    if (!entryPath) throw vscode.FileSystemError.FileExists(uri);
    if (archive.hasEntry(entryPath)) throw vscode.FileSystemError.FileExists(uri);
    const folders = this.emptyFoldersOf(archiveUri);
    if (archive.listPaths().some((p) => p.startsWith(`${entryPath}/`)) || folders.has(entryPath)) {
      throw vscode.FileSystemError.FileExists(uri);
    }
    folders.add(entryPath);
    this.emitter.fire([{ type: vscode.FileChangeType.Created, uri }]);
  }

  public async delete(uri: vscode.Uri, options: { recursive: boolean }): Promise<void> {
    const { archiveUri, entryPath } = parseArchiveEntryUri(uri);
    if (!entryPath) throw vscode.FileSystemError.NoPermissions('Remove the archive folder from the workspace instead.');
    this.refuseWhileDirty(archiveUri, 'delete it');
    await this.queue(archiveUri, async () => {
      const { archive, bytes, stat } = await this.open(archiveUri);
      if (await isReadonlyArchive(archiveUri, stat)) throw vscode.FileSystemError.NoPermissions(uri);
      const folders = this.emptyFoldersOf(archiveUri);
      const removals = archive.hasEntry(entryPath)
        ? [entryPath]
        : archive.listPaths().filter((p) => p.startsWith(`${entryPath}/`));
      const emptyInside = [...folders].filter((f) => f === entryPath || f.startsWith(`${entryPath}/`));
      if (removals.length === 0 && emptyInside.length === 0) throw vscode.FileSystemError.FileNotFound(uri);
      if (!archive.hasEntry(entryPath) && !options.recursive && removals.length > 0) {
        throw vscode.FileSystemError.NoPermissions(`${entryPath} is not empty.`);
      }
      if (removals.includes(MANIFEST_PATH)) {
        throw vscode.FileSystemError.NoPermissions('manifest.json can\'t be deleted: it describes the archive. Edit it instead.');
      }
      if (removals.length > 0) await this.patch(archiveUri, bytes, [], removals);
      for (const folder of emptyInside) folders.delete(folder);
      this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
    });
  }

  public async rename(oldUri: vscode.Uri, newUri: vscode.Uri, options: { overwrite: boolean }): Promise<void> {
    const from = parseArchiveEntryUri(oldUri);
    const to = parseArchiveEntryUri(newUri);
    if (from.archiveUri.toString() !== to.archiveUri.toString()) {
      throw vscode.FileSystemError.NoPermissions('Files can only be moved within the same archive.');
    }
    const { archiveUri } = from;
    const oldPath = from.entryPath;
    const newPath = to.entryPath;
    if (!oldPath || !newPath) throw vscode.FileSystemError.NoPermissions('The archive folder itself can\'t be renamed here.');
    if (newPath === oldPath) return;
    if (newPath.startsWith(`${oldPath}/`)) throw vscode.FileSystemError.NoPermissions('A folder can\'t be moved into itself.');
    this.refuseWhileDirty(archiveUri, 'rename it');
    await this.queue(archiveUri, async () => {
      const { archive, bytes, stat } = await this.open(archiveUri);
      if (await isReadonlyArchive(archiveUri, stat)) throw vscode.FileSystemError.NoPermissions(oldUri);
      const paths = archive.listPaths();
      const folders = this.emptyFoldersOf(archiveUri);
      const isFile = archive.hasEntry(oldPath);
      const moving = isFile ? [oldPath] : paths.filter((p) => p.startsWith(`${oldPath}/`));
      const emptyInside = [...folders].filter((f) => f === oldPath || f.startsWith(`${oldPath}/`));
      if (moving.length === 0 && emptyInside.length === 0) throw vscode.FileSystemError.FileNotFound(oldUri);
      if (moving.includes(MANIFEST_PATH) || newPath === MANIFEST_PATH) {
        throw vscode.FileSystemError.NoPermissions('manifest.json must stay at the root of the archive, under that name.');
      }
      const target = (p: string): string => (isFile ? newPath : `${newPath}${p.slice(oldPath.length)}`);
      const targetTaken = archive.hasEntry(newPath) || paths.some((p) => p.startsWith(`${newPath}/`)) || folders.has(newPath);
      if (targetTaken && !options.overwrite) throw vscode.FileSystemError.FileExists(newUri);
      if (targetTaken && !(isFile && archive.hasEntry(newPath))) {
        throw vscode.FileSystemError.NoPermissions(`${newPath} already exists. Move or delete it first.`);
      }

      if (moving.length > 0) {
        const writes = await Promise.all(moving.map(async (p) => ({ path: target(p), content: await archive.readBytes(p) })));
        // Moving the entry point updates manifest.json's entryPoint to match.
        const entryPoint = await archive.resolveEntryPoint().catch(() => undefined);
        let manifest: Awaited<ReturnType<MdzArchiveCore['readManifest']>> | undefined;
        if (entryPoint && moving.includes(entryPoint)) {
          manifest = { ...((await archive.readManifest()) ?? {}), entryPoint: target(entryPoint) } as NonNullable<typeof manifest>;
        }
        await this.patch(archiveUri, bytes, writes, moving, manifest);
      }
      for (const folder of emptyInside) {
        folders.delete(folder);
        folders.add(`${newPath}${folder.slice(oldPath.length)}`);
      }
      this.emitter.fire([
        { type: vscode.FileChangeType.Deleted, uri: oldUri },
        { type: vscode.FileChangeType.Created, uri: newUri },
      ]);
    });
  }
}

/** A core-js error code and message, as a sentence for a notification. */
export function readableCoreError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^ERR_[A-Z0-9_]+:\s*/, '').replace(/^./, (c) => c.toUpperCase());
}

/** The archive the user is looking at: the active MDZip editor tab, if any. */
function activeArchiveUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputCustom && input.viewType === MdzEditorProvider.VIEW_TYPE) return input.uri;
  return undefined;
}

export function registerArchiveEntryFileSystem(context: vscode.ExtensionContext): void {
  archiveIds = context.globalState;
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(ARCHIVE_ENTRY_SCHEME, new ArchiveEntryFileSystem(), { isCaseSensitive: true }),
    vscode.commands.registerCommand('mdzip.openArchiveEntry', async (archiveArg?: vscode.Uri, entryArg?: string) => {
      let archiveUri = archiveArg instanceof vscode.Uri ? archiveArg : activeArchiveUri();
      if (!archiveUri) {
        const picked = await vscode.window.showOpenDialog({ filters: { MDZip: ['mdz'] }, canSelectMany: false, openLabel: 'Choose archive' });
        archiveUri = picked?.[0];
      }
      if (!archiveUri) return;
      let entryPath = typeof entryArg === 'string' ? entryArg : undefined;
      if (!entryPath) {
        const archive = await MdzArchiveCore.open(new Uint8Array(await readArchiveBytes(archiveUri)));
        const choice = await vscode.window.showQuickPick(
          archive.listPaths().map((p) => ({ label: p.split('/').pop() ?? p, description: p, path: p })),
          { placeHolder: 'Open a file from the archive in a VS Code editor' }
        );
        entryPath = choice?.path;
      }
      if (!entryPath) return;
      await vscode.commands.executeCommand('vscode.open', archiveEntryUri(archiveUri, entryPath));
    }),
    // Adds the archive to the workspace as a folder, so the Explorer can browse it and
    // change its files (#7). Remove it with the Explorer's Remove Folder from Workspace.
    vscode.commands.registerCommand('mdzip.openArchiveAsFolder', async (archiveArg?: vscode.Uri) => {
      let archiveUri = archiveArg instanceof vscode.Uri ? archiveArg : activeArchiveUri();
      if (!archiveUri) {
        const picked = await vscode.window.showOpenDialog({ filters: { MDZip: ['mdz'] }, canSelectMany: false, openLabel: 'Open as Folder' });
        archiveUri = picked?.[0];
      }
      if (!archiveUri) return;
      const root = archiveEntryUri(archiveUri, '');
      const name = archiveUri.path.split('/').pop() ?? 'archive.mdz';
      if (!vscode.workspace.getWorkspaceFolder(root)) {
        const count = vscode.workspace.workspaceFolders?.length ?? 0;
        const added = new Promise<void>((resolve) => {
          const sub = vscode.workspace.onDidChangeWorkspaceFolders(() => { sub.dispose(); resolve(); });
          setTimeout(() => { sub.dispose(); resolve(); }, 5000);
        });
        // Adding a folder to a window with none, or with only one, makes VS Code restart
        // extensions; the archive id is kept in global state, so the folder still resolves.
        if (!vscode.workspace.updateWorkspaceFolders(count, 0, { uri: root, name })) {
          void vscode.window.showErrorMessage(`Could not add ${name} to the workspace.`);
          return;
        }
        await added;
        void vscode.window.showInformationMessage(
          `Added ${name} to the workspace as a folder. To close it, right-click it in the Explorer and choose Remove Folder from Workspace.`
        );
      }
      // The new folder goes at the end of the Explorer, so scroll to it and select it.
      await vscode.commands.executeCommand('workbench.view.explorer');
      await vscode.commands.executeCommand('revealInExplorer', root);
    }),
    // Opens manifest.json in VS Code's JSON editor, checked against the bundled
    // manifest schema (package.json jsonValidation).
    vscode.commands.registerCommand('mdzip.editManifest', async (archiveArg?: vscode.Uri) => {
      let archiveUri = archiveArg instanceof vscode.Uri ? archiveArg : activeArchiveUri();
      if (!archiveUri) {
        const picked = await vscode.window.showOpenDialog({ filters: { MDZip: ['mdz'] }, canSelectMany: false, openLabel: 'Choose archive' });
        archiveUri = picked?.[0];
      }
      if (!archiveUri) return;
      const archive = await MdzArchiveCore.open(new Uint8Array(await readArchiveBytes(archiveUri)));
      if (!archive.hasEntry(MANIFEST_PATH)) {
        void vscode.window.showInformationMessage(`${archiveUri.path.split('/').pop()} has no manifest.json.`);
        return;
      }
      await vscode.commands.executeCommand('vscode.open', archiveEntryUri(archiveUri, MANIFEST_PATH));
    })
  );
}
