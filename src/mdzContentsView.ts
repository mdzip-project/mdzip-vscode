import * as vscode from 'vscode';
import { MdzArchiveCore, type MdzArchiveEntryInfo } from '@mdzip/core-js';
import { ARCHIVE_ENTRY_SCHEME, archiveEntryUri, parseArchiveEntryUri } from './archiveEntryFs';
import { MdzEditorProvider } from './mdzEditorProvider';
import { openDocumentsInVscode, openEntryInVscodeEditor } from './openInVscodeEditor';
import { readArchiveBytes } from './mdzBytes';
import { ArchiveManager, registerArchiveManager, supportFilePath } from './archiveManager';
import { agentsMdAsset, readmeMdAsset } from './mdzTemplates';

// The MDZip Contents view in the Explorer sidebar (mdzip-vscode#23): the files
// inside the active .mdz as a tree. A click opens the file through the
// mdzip-entry file system (archiveEntryFs.ts), the way "Open in VS Code
// Editor" does, so VS Code picks the editor for its type
// (workbench.editorAssociations: the user's Markdown editor, Draw.io, a PDF
// viewer, ...). Saving that editor writes the entry back into the archive.
//
// The view follows the active tab: the .mdz open in the MDZip editor, or the
// archive of an mdzip-entry: tab. While some other tab is in front it keeps
// showing the last archive, as long as a tab of that archive is still open.

export const CONTENTS_VIEW_ID = 'mdzip.contents';
/** Context key the view's `when` clause reads: an archive is shown. */
export const CONTENTS_CONTEXT_KEY = 'mdzip.contentsActive';
const SHOW_DOCUMENT_COMMAND = 'mdzip.contents.showDocument';
/** Unused images are found by scanning every document; above this much Markdown, they aren't marked. */
const UNUSED_SCAN_LIMIT = 32 * 1024 * 1024;

export type ContentsKind = 'folder' | 'document' | 'image' | 'manifest' | 'file';

export interface ContentsNode {
  /** Last path segment. */
  name: string;
  /** Archive path (folders: without a trailing `/`). */
  path: string;
  kind: ContentsKind;
  children: ContentsNode[];
  /** The archive's entry point (spec Section 5.5). */
  entryPoint?: boolean;
  size?: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then files, in natural order (as VS Code's Explorer sorts). */
function compareNodes(a: ContentsNode, b: ContentsNode): number {
  const aFolder = a.kind === 'folder';
  const bFolder = b.kind === 'folder';
  if (aFolder !== bFolder) return aFolder ? -1 : 1;
  return collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/**
 * The archive's entries as a tree. Folders come from file paths and from any
 * directory entries (which may be empty). At the root the entry point is
 * pinned first; everything else is sorted folders first, then by name. Pure.
 */
export function buildContentsTree(
  entries: readonly Pick<MdzArchiveEntryInfo, 'path' | 'isMarkdown' | 'isImage' | 'isDirectory' | 'byteSize'>[],
  entryPoint?: string | null
): ContentsNode[] {
  const root: ContentsNode = { name: '', path: '', kind: 'folder', children: [] };
  const folders = new Map<string, ContentsNode>([['', root]]);

  const folder = (path: string): ContentsNode => {
    const existing = folders.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf('/');
    const parent = folder(slash < 0 ? '' : path.slice(0, slash));
    const node: ContentsNode = { name: path.slice(slash + 1), path, kind: 'folder', children: [] };
    parent.children.push(node);
    folders.set(path, node);
    return node;
  };

  for (const entry of entries) {
    const path = entry.path.replace(/\/+$/, '');
    if (!path) continue;
    if (entry.isDirectory) {
      folder(path);
      continue;
    }
    const slash = path.lastIndexOf('/');
    const parent = folder(slash < 0 ? '' : path.slice(0, slash));
    const kind: ContentsKind =
      path === 'manifest.json' ? 'manifest' : entry.isMarkdown ? 'document' : entry.isImage ? 'image' : 'file';
    const node: ContentsNode = { name: path.slice(slash + 1), path, kind, children: [] };
    if (entry.byteSize !== undefined) node.size = entry.byteSize;
    if (entryPoint && path === entryPoint) node.entryPoint = true;
    parent.children.push(node);
  }

  const sort = (node: ContentsNode): void => {
    node.children.sort(compareNodes);
    node.children.forEach(sort);
  };
  sort(root);
  const pinned = root.children.findIndex((n) => n.entryPoint);
  if (pinned > 0) root.children.unshift(...root.children.splice(pinned, 1));
  return root.children;
}

/** The archive a tab shows: an MDZip editor on a .mdz, or any editor on an mdzip-entry: file. */
export function archiveOfTabInput(input: unknown): vscode.Uri | undefined {
  const uri = (input as { uri?: unknown } | undefined)?.uri;
  if (!(uri instanceof vscode.Uri)) return undefined;
  if (input instanceof vscode.TabInputCustom && input.viewType === MdzEditorProvider.VIEW_TYPE) return uri;
  if (uri.scheme === ARCHIVE_ENTRY_SCHEME) {
    try {
      return parseArchiveEntryUri(uri).archiveUri;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** One row of the tree: a node, under the archive it belongs to. */
export interface ContentsElement {
  archiveUri: vscode.Uri;
  node: ContentsNode;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class MdzContentsProvider implements vscode.TreeDataProvider<ContentsElement>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<ContentsElement | undefined>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private archive: vscode.Uri | undefined;
  private tree: ContentsNode[] | undefined;
  private watcher: vscode.Disposable | undefined;
  /** Bumped on every archive switch or change, so a stale read is dropped. */
  private generation = 0;
  private readonly archiveListeners: ((archive: vscode.Uri | undefined) => void)[] = [];
  /** Images no document or the cover uses, found after the tree is read (it can take a while). */
  private unused = new Set<string>();

  /** `showMessage` receives why the archive couldn't be read, or undefined once it could. */
  constructor(private readonly showMessage: (message: string | undefined) => void = () => {}) {
    this.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(() => this.followActiveTab()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.followActiveTab())
    );
    this.followActiveTab();
  }

  /** The archive shown, if any. */
  public get activeArchive(): vscode.Uri | undefined {
    return this.archive;
  }

  /** Called with the new archive whenever the view switches to another one (or to none). */
  public onDidChangeArchive(listener: (archive: vscode.Uri | undefined) => void): vscode.Disposable {
    this.archiveListeners.push(listener);
    return new vscode.Disposable(() => {
      const i = this.archiveListeners.indexOf(listener);
      if (i >= 0) this.archiveListeners.splice(i, 1);
    });
  }

  /** Re-reads the archive (the view's Refresh button; a change on disk). */
  public refresh(): void {
    this.tree = undefined;
    this.generation += 1;
    this.changeEmitter.fire(undefined);
  }

  public dispose(): void {
    this.watcher?.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.changeEmitter.dispose();
  }

  private followActiveTab(): void {
    const active = archiveOfTabInput(vscode.window.tabGroups.activeTabGroup?.activeTab?.input);
    let next = active;
    if (!next && this.archive && this.hasOpenTab(this.archive)) next = this.archive;
    if (next?.toString() === this.archive?.toString()) return;
    this.setArchive(next);
  }

  private hasOpenTab(archive: vscode.Uri): boolean {
    const key = archive.toString();
    return (vscode.window.tabGroups.all ?? []).some((group) =>
      group.tabs.some((tab) => archiveOfTabInput(tab.input)?.toString() === key)
    );
  }

  private setArchive(archive: vscode.Uri | undefined): void {
    this.archive = archive;
    this.watcher?.dispose();
    this.watcher = archive ? this.watch(archive) : undefined;
    for (const listener of [...this.archiveListeners]) listener(archive);
    this.refresh();
  }

  /** Refresh when the archive changes on disk: a save from any editor, git, another program. */
  private watch(archive: vscode.Uri): vscode.Disposable | undefined {
    if (archive.scheme !== 'file') return undefined;
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(archive, '..'), archive.path.split('/').pop() ?? '')
    );
    watcher.onDidChange(() => this.refresh());
    watcher.onDidCreate(() => this.refresh());
    watcher.onDidDelete(() => this.refresh());
    return watcher;
  }

  private async load(): Promise<ContentsNode[]> {
    if (this.tree) return this.tree;
    const archive = this.archive;
    if (!archive) return [];
    const generation = this.generation;
    let tree: ContentsNode[] = [];
    let loadError: string | undefined;
    try {
      const core = await MdzArchiveCore.open(new Uint8Array(await readArchiveBytes(archive)));
      let entryPoint: string | null = null;
      try {
        entryPoint = await core.resolveEntryPoint();
      } catch {
        // No entry point: nothing is pinned.
      }
      // Directory entries too, so an empty folder (New Folder) shows.
      const entries = core.listEntries({ includeDirectories: true });
      tree = buildContentsTree(entries, entryPoint);
      void this.findUnused(core, entries, generation);
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
    if (generation === this.generation) {
      this.tree = tree;
      // The Add menu offers Add README.md / AGENTS.md, or Open once there.
      const rootFiles = tree.filter((n) => n.kind !== 'folder').map((n) => n.path);
      void vscode.commands.executeCommand('setContext', 'mdzip.contents.hasReadme', !!supportFilePath(rootFiles, 'README'));
      void vscode.commands.executeCommand('setContext', 'mdzip.contents.hasAgents', !!supportFilePath(rootFiles, 'AGENTS'));
      this.showMessage(loadError === undefined ? undefined : `Couldn't read this archive: ${loadError}`);
    }
    return tree;
  }

  /**
   * Marks images that no document (any of them, in project or document mode)
   * or the manifest's cover uses. Skipped when the archive's Markdown is too
   * large to scan on every change; nothing is marked then.
   */
  private async findUnused(core: MdzArchiveCore, entries: readonly MdzArchiveEntryInfo[], generation: number): Promise<void> {
    let unused = new Set<string>();
    const markdownBytes = entries.reduce((sum, e) => sum + (e.isMarkdown ? e.byteSize ?? 0 : 0), 0);
    if (markdownBytes <= UNUSED_SCAN_LIMIT && entries.some((e) => e.isImage)) {
      try {
        unused = new Set((await core.findOrphanedAssets({ scanMode: 'all-markdown' })).orphanedAssetPaths);
      } catch {
        // Can't tell: mark nothing.
      }
    }
    if (generation !== this.generation) return;
    const changed = unused.size !== this.unused.size || [...unused].some((p) => !this.unused.has(p));
    this.unused = unused;
    if (changed) this.changeEmitter.fire(undefined);
  }

  public async getChildren(element?: ContentsElement): Promise<ContentsElement[]> {
    if (element) return element.node.children.map((node) => ({ archiveUri: element.archiveUri, node }));
    const archive = this.archive;
    if (!archive) return [];
    const tree = await this.load();
    return tree.map((node) => ({ archiveUri: archive, node }));
  }

  /** The row for `path` in the archive shown, once it has been read (for reveal). */
  public async find(archive: vscode.Uri, path: string): Promise<ContentsElement | undefined> {
    if (archive.toString() !== this.archive?.toString()) return undefined;
    let nodes = await this.load();
    let found: ContentsNode | undefined;
    for (const part of path.split('/')) {
      const prefix: string = found ? `${found.path}/` : '';
      found = nodes.find((n) => n.path === `${prefix}${part}`);
      if (!found) return undefined;
      nodes = found.children;
    }
    return found ? { archiveUri: archive, node: found } : undefined;
  }

  public async getParent({ archiveUri, node }: ContentsElement): Promise<ContentsElement | undefined> {
    const slash = node.path.lastIndexOf('/');
    return slash < 0 ? undefined : this.find(archiveUri, node.path.slice(0, slash));
  }

  public getTreeItem({ archiveUri, node }: ContentsElement): vscode.TreeItem {
    const isFolder = node.kind === 'folder';
    const item = new vscode.TreeItem(
      node.name,
      isFolder ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
    );
    const uri = archiveEntryUri(archiveUri, node.path);
    item.id = uri.toString();
    // The file icon theme picks the icon from the URI, as in the Explorer.
    item.resourceUri = uri;
    // Menus (package.json view/item/context) key off these.
    const unused = this.unused.has(node.path);
    item.contextValue = isFolder
      ? 'mdzipEntryFolder'
      : unused
        ? 'mdzipEntryUnused'
      : node.kind === 'manifest'
        ? 'mdzipEntryManifest'
        : node.entryPoint
          ? 'mdzipEntryPoint'
          : node.kind === 'document'
            ? 'mdzipEntryDocument'
            : 'mdzipEntryFile';
    item.tooltip = node.size === undefined ? node.path : `${node.path} (${formatSize(node.size)})`;
    if (node.entryPoint) {
      item.description = 'entry point';
      item.iconPath = new vscode.ThemeIcon('home');
    }
    if (unused) {
      item.description = 'unused';
      item.tooltip = `${item.tooltip}\nNo document in the archive uses this image.`;
    }
    // A document shows in the archive's own MDZip editor, as in Obsidian's archive
    // pane: one tab per archive; so does manifest.json, as the editor's manifest
    // form. Any other file opens in its own editor (Open in Separate Tab and
    // Edit Manifest as JSON do that for a document and the manifest).
    if (node.kind === 'document' || node.kind === 'manifest') {
      item.command = { command: SHOW_DOCUMENT_COMMAND, title: 'Show', arguments: [archiveUri, node.path] };
    } else if (!isFolder) {
      item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
    }
    return item;
  }
}

export function registerContentsView(context: vscode.ExtensionContext): MdzContentsProvider {
  let view: vscode.TreeView<ContentsElement> | undefined;
  const provider = new MdzContentsProvider((message) => {
    if (view) view.message = message;
  });
  const manager = new ArchiveManager(
    provider,
    async (archive, path) => {
      // The tree re-reads the archive after a change; reveal once it has.
      const element = await provider.find(archive, path);
      if (element && view) await view.reveal(element, { select: true, focus: false, expand: true }).then(undefined, () => undefined);
    },
    // The same README.md and AGENTS.md a new archive gets.
    async (kind) => (kind === 'AGENTS' ? await agentsMdAsset() : await readmeMdAsset(context)).fileBytes
  );
  view = vscode.window.createTreeView(CONTENTS_VIEW_ID, {
    treeDataProvider: provider,
    showCollapseAll: true,
    canSelectMany: true,
    dragAndDropController: manager,
  });
  const showArchive = (archive: vscode.Uri | undefined): void => {
    if (!view) return;
    view.description = archive ? archive.path.split('/').pop() : undefined;
    void vscode.commands.executeCommand('setContext', CONTENTS_CONTEXT_KEY, !!archive);
  };
  showArchive(provider.activeArchive);
  registerArchiveManager(context, manager, () => view?.selection ?? []);

  // Keep the row of the document on screen selected: the one the archive's
  // MDZip editor shows, or the entry open in its own tab.
  const selectShown = async (): Promise<void> => {
    const archive = provider.activeArchive;
    if (!archive || !view?.visible) return;
    const input = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;
    let shown: string | undefined;
    if (input instanceof vscode.TabInputCustom && input.viewType === MdzEditorProvider.VIEW_TYPE
      && input.uri.toString() === archive.toString()) {
      shown = MdzEditorProvider.currentEntry(archive);
    } else if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) {
      if (input.uri.scheme === ARCHIVE_ENTRY_SCHEME) {
        try {
          const entry = parseArchiveEntryUri(input.uri);
          if (entry.archiveUri.toString() === archive.toString()) shown = entry.entryPath;
        } catch { /* not a known archive */ }
      }
    }
    if (!shown) return;
    const selection = view.selection;
    if (selection.length === 1 && selection[0].node.path === shown) return;
    const element = await provider.find(archive, shown);
    if (element && view) await view.reveal(element, { select: true, focus: false }).then(undefined, () => undefined);
  };
  context.subscriptions.push(
    MdzEditorProvider.onDidChangeCurrentEntry(({ uri }) => {
      if (uri.toString() === provider.activeArchive?.toString()) void selectShown();
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => void selectShown()),
    provider.onDidChangeTreeData(() => void selectShown()),
    view.onDidChangeVisibility(() => void selectShown()),
    // mdzip.openDocumentsIn "vscode": a document opens from the archive in VS
    // Code's own editor for .md, as Open in Separate Tab does. manifest.json keeps
    // the MDZip editor's form.
    vscode.commands.registerCommand(SHOW_DOCUMENT_COMMAND, async (archive: vscode.Uri, path: string) => {
      if (openDocumentsInVscode() && path !== 'manifest.json') {
        await openEntryInVscodeEditor(archive, path);
        return;
      }
      await MdzEditorProvider.revealEntry(archive, path);
    }),
    vscode.commands.registerCommand('mdzip.contents.openInTab', async (element?: ContentsElement) => {
      const target = element ?? view?.selection[0];
      if (target && target.node.kind !== 'folder') await vscode.commands.executeCommand('vscode.open', archiveEntryUri(target.archiveUri, target.node.path));
    })
  );
  context.subscriptions.push(
    provider,
    view,
    provider.onDidChangeArchive(showArchive),
    vscode.commands.registerCommand('mdzip.contents.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('mdzip.contents.openArchive', async () => {
      const archive = provider.activeArchive;
      if (archive) await MdzEditorProvider.openInMdzipEditor(archive);
    })
  );
  return provider;
}
