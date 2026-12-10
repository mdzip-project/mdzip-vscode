import * as vscode from 'vscode';
import { MdzArchiveCore, type MdzArchiveEntryInfo } from '@mdzip/core-js';
import { ARCHIVE_ENTRY_SCHEME, archiveEntryUri, parseArchiveEntryUri } from './archiveEntryFs';
import { MdzEditorProvider } from './mdzEditorProvider';
import { readArchiveBytes } from './mdzBytes';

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
      tree = buildContentsTree(core.listEntries(), entryPoint);
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
    if (generation === this.generation) {
      this.tree = tree;
      this.showMessage(loadError === undefined ? undefined : `Couldn't read this archive: ${loadError}`);
    }
    return tree;
  }

  public async getChildren(element?: ContentsElement): Promise<ContentsElement[]> {
    if (element) return element.node.children.map((node) => ({ archiveUri: element.archiveUri, node }));
    const archive = this.archive;
    if (!archive) return [];
    const tree = await this.load();
    return tree.map((node) => ({ archiveUri: archive, node }));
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
    item.contextValue = isFolder ? 'mdzipEntryFolder' : 'mdzipEntry';
    item.tooltip = node.size === undefined ? node.path : `${node.path} (${formatSize(node.size)})`;
    if (node.entryPoint) {
      item.description = 'entry point';
      item.iconPath = new vscode.ThemeIcon('home');
    }
    if (!isFolder) {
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
  view = vscode.window.createTreeView(CONTENTS_VIEW_ID, { treeDataProvider: provider, showCollapseAll: true });
  const showArchive = (archive: vscode.Uri | undefined): void => {
    if (!view) return;
    view.description = archive ? archive.path.split('/').pop() : undefined;
    void vscode.commands.executeCommand('setContext', CONTENTS_CONTEXT_KEY, !!archive);
  };
  showArchive(provider.activeArchive);
  context.subscriptions.push(
    provider,
    view,
    provider.onDidChangeArchive(showArchive),
    vscode.commands.registerCommand('mdzip.contents.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('mdzip.contents.openArchive', async () => {
      const archive = provider.activeArchive;
      if (archive) await vscode.commands.executeCommand('vscode.openWith', archive, MdzEditorProvider.VIEW_TYPE);
    })
  );
  return provider;
}
