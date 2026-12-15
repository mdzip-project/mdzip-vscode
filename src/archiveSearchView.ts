// The Search MDZip Archives command and its results view (mdzip-vscode#24).
// See archiveSearch.ts for why this isn't in VS Code's own search view.

import * as path from 'path';
import * as vscode from 'vscode';
import { MdzArchiveCore } from '@mdzip/core-js';
import { ARCHIVE_ENTRY_SCHEME, archiveEntryUri, parseArchiveEntryUri } from './archiveEntryFs';
import {
  DEFAULT_MAX_RESULTS,
  excludeGlob,
  highlightRange,
  queryError,
  searchArchives,
  type ArchiveSearchMatch,
  type ArchiveSearchSummary,
} from './archiveSearch';
import { headingAnchorBeforeLine } from './headingAnchor';
import { readArchiveBytes } from './mdzBytes';
import { MdzEditorProvider } from './mdzEditorProvider';

const VIEW_ID = 'mdzip.archiveSearchResults';
const ARCHIVE_GLOB = '**/*.{mdz,mdz.zip}';
const DEFAULT_MAX_ARCHIVES = 5000;

interface SearchQuery {
  query: string;
  caseSensitive: boolean;
  regex: boolean;
  /** Search only this archive (Search in This Archive); otherwise every archive in the workspace. */
  archive?: vscode.Uri;
}

/**
 * The archive Search in This Archive was invoked on: an .mdz from the
 * Explorer's menu, an item of the MDZip Contents view, or else the active
 * MDZip editor tab or the archive of an open file from inside one.
 */
function archiveFor(arg: unknown): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) {
    return arg.scheme === ARCHIVE_ENTRY_SCHEME ? parseArchiveEntryUri(arg).archiveUri : arg;
  }
  const fromElement = (arg as { archiveUri?: unknown } | undefined)?.archiveUri;
  if (fromElement instanceof vscode.Uri) return fromElement;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputCustom && input.viewType === MdzEditorProvider.VIEW_TYPE) return input.uri;
  const uri = input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText ? input.uri : undefined;
  return uri?.scheme === ARCHIVE_ENTRY_SCHEME ? parseArchiveEntryUri(uri).archiveUri : undefined;
}

interface ArchiveNode {
  kind: 'archive';
  uri: vscode.Uri;
  documents: Map<string, DocumentNode>;
  matchCount: number;
  capped: boolean;
}

interface DocumentNode {
  kind: 'document';
  archive: ArchiveNode;
  path: string;
  matches: MatchNode[];
}

interface MatchNode {
  kind: 'match';
  document: DocumentNode;
  match: ArchiveSearchMatch;
}

interface SkippedGroupNode {
  kind: 'skippedGroup';
}

interface SkippedNode {
  kind: 'skipped';
  uri: vscode.Uri;
  reason: string;
}

export interface ArchiveSearchSnapshot {
  message: string | undefined;
  archives: Array<{ archive: string; documents: Array<{ path: string; matches: number }> }>;
}

let snapshotSearch: (() => ArchiveSearchSnapshot) | undefined;

/** What the MDZip Search view shows (test API). */
export function archiveSearchSnapshot(): ArchiveSearchSnapshot | undefined {
  return snapshotSearch?.();
}

type Node = ArchiveNode | DocumentNode | MatchNode | SkippedGroupNode | SkippedNode;

class ArchiveSearchResults implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private archives: ArchiveNode[] = [];
  private skipped: SkippedNode[] = [];
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  query: SearchQuery | undefined;

  reset(query: SearchQuery | undefined): void {
    this.query = query;
    this.archives = [];
    this.skipped = [];
    this.flush();
  }

  addArchive(uri: vscode.Uri, matches: ArchiveSearchMatch[], capped: boolean): void {
    const archive: ArchiveNode = { kind: 'archive', uri, documents: new Map(), matchCount: matches.length, capped };
    for (const match of matches) {
      let document = archive.documents.get(match.path);
      if (!document) {
        document = { kind: 'document', archive, path: match.path, matches: [] };
        archive.documents.set(match.path, document);
      }
      document.matches.push({ kind: 'match', document, match });
    }
    this.archives.push(archive);
    this.archives.sort((a, b) => relativePath(a.uri).localeCompare(relativePath(b.uri)));
    this.scheduleRefresh();
  }

  addSkipped(uri: vscode.Uri, reason: string): void {
    this.skipped.push({ kind: 'skipped', uri, reason });
    this.scheduleRefresh();
  }

  /** The results as plain data, for the integration tests. */
  snapshot(): ArchiveSearchSnapshot['archives'] {
    return this.archives.map((archive) => ({
      archive: archive.uri.fsPath,
      documents: [...archive.documents.values()].map((document) => ({ path: document.path, matches: document.matches.length })),
    }));
  }

  get isEmpty(): boolean {
    return this.archives.length === 0 && this.skipped.length === 0;
  }

  /** Results arrive archive by archive; redraw at most ten times a second. */
  private scheduleRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => this.flush(), 100);
  }

  flush(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.changed.fire(undefined);
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      return this.skipped.length > 0 ? [...this.archives, { kind: 'skippedGroup' }] : this.archives;
    }
    switch (node.kind) {
      case 'archive': return [...node.documents.values()];
      case 'document': return node.matches;
      case 'skippedGroup': return this.skipped;
      default: return [];
    }
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case 'archive': {
        const item = new vscode.TreeItem(path.basename(node.uri.path), vscode.TreeItemCollapsibleState.Expanded);
        const folder = path.posix.dirname(relativePath(node.uri));
        item.description = `${folder === '.' ? '' : `${folder} · `}${node.matchCount}${node.capped ? '+' : ''}`;
        item.tooltip = node.capped
          ? `${node.uri.fsPath}\nShowing the first ${node.matchCount} matches in this archive.`
          : node.uri.fsPath;
        item.resourceUri = node.uri;
        item.iconPath = new vscode.ThemeIcon('mdzip-logo');
        item.contextValue = 'mdzipSearchArchive';
        return item;
      }
      case 'document': {
        const item = new vscode.TreeItem(path.posix.basename(node.path), vscode.TreeItemCollapsibleState.Expanded);
        const folder = path.posix.dirname(node.path);
        item.description = `${folder === '.' ? '' : `${folder} · `}${node.matches.length}`;
        item.tooltip = node.path;
        item.iconPath = new vscode.ThemeIcon('mdzip-markdown');
        item.contextValue = 'mdzipSearchDocument';
        return item;
      }
      case 'match': {
        const { match } = node;
        const highlight = this.query && highlightRange(match.snippet, this.query.query, this.query.caseSensitive, this.query.regex);
        const item = new vscode.TreeItem(
          { label: match.snippet || ' ', highlights: highlight ? [highlight] : undefined },
          vscode.TreeItemCollapsibleState.None,
        );
        item.description = `${match.line}:${match.column}`;
        item.tooltip = `${node.document.path}, line ${match.line}, column ${match.column}`;
        item.contextValue = 'mdzipSearchMatch';
        item.command = { command: 'mdzip.openArchiveSearchResult', title: 'Open', arguments: [node] };
        return item;
      }
      case 'skippedGroup': {
        const item = new vscode.TreeItem(
          `${this.skipped.length} ${this.skipped.length === 1 ? 'archive' : 'archives'} couldn't be searched`,
          vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.iconPath = new vscode.ThemeIcon('warning');
        return item;
      }
      case 'skipped': {
        const item = new vscode.TreeItem(path.basename(node.uri.path), vscode.TreeItemCollapsibleState.None);
        item.description = node.reason;
        item.tooltip = `${node.uri.fsPath}\n${node.reason}`;
        item.resourceUri = node.uri;
        return item;
      }
    }
  }
}

function relativePath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, vscode.workspace.workspaceFolders !== undefined && vscode.workspace.workspaceFolders.length > 1)
    .replace(/\\/g, '/');
}

/** The archive search runs in the extension host, which reads archives with Node: it needs a path on its disk. */
function isSearchable(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' || uri.scheme === 'vscode-remote';
}

function summaryMessage(summary: ArchiveSearchSummary, foundArchives: number, archiveLimit: boolean, archive?: vscode.Uri): string {
  const matches = `${summary.matchCount} ${summary.matchCount === 1 ? 'result' : 'results'}`;
  const inArchives = archive
    ? `in ${path.basename(archive.path)}`
    : `in ${summary.archivesWithMatches} of ${foundArchives} ${foundArchives === 1 ? 'archive' : 'archives'}`;
  const notes: string[] = [];
  if (summary.cancelled) notes.push('cancelled');
  if (summary.limitReached) notes.push('result limit reached (mdzip.search.maxResults)');
  if (archiveLimit) notes.push('archive limit reached (mdzip.search.maxArchives)');
  return `${matches} ${inArchives}${notes.length > 0 ? ` — ${notes.join(', ')}` : ''}`;
}

async function askForQuery(previous: SearchQuery | undefined, archive?: vscode.Uri): Promise<SearchQuery | undefined> {
  const input = vscode.window.createInputBox();
  let caseSensitive = previous?.caseSensitive ?? false;
  let regex = previous?.regex ?? false;
  const buttons = (): vscode.QuickInputButton[] => [
    { iconPath: new vscode.ThemeIcon(caseSensitive ? 'case-sensitive' : 'preserve-case'), tooltip: caseSensitive ? 'Match Case (on)' : 'Match Case (off)' },
    { iconPath: new vscode.ThemeIcon(regex ? 'regex' : 'symbol-string'), tooltip: regex ? 'Use Regular Expression (on)' : 'Use Regular Expression (off)' },
  ];
  input.title = archive ? `Search in ${path.basename(archive.path)}` : 'Search MDZip Archives';
  input.placeholder = archive
    ? 'Text to find in the Markdown documents of this archive'
    : 'Text to find in the Markdown documents of every .mdz in the workspace';
  input.value = previous?.query ?? '';
  input.buttons = buttons();
  const validate = (): void => {
    input.validationMessage = input.value ? queryError(input.value, regex) : undefined;
  };
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: SearchQuery | undefined): void => {
      if (done) return;
      done = true;
      resolve(result);
      input.dispose();
    };
    input.onDidTriggerButton((button) => {
      if (button === input.buttons[0]) caseSensitive = !caseSensitive;
      else regex = !regex;
      input.buttons = buttons();
      validate();
    });
    input.onDidChangeValue(validate);
    input.onDidAccept(() => {
      if (queryError(input.value, regex)) { validate(); return; }
      finish({ query: input.value, caseSensitive, regex, archive });
    });
    input.onDidHide(() => finish(undefined));
    input.show();
  });
}

export function registerArchiveSearch(context: vscode.ExtensionContext): void {
  const results = new ArchiveSearchResults();
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: results, showCollapseAll: true });
  let current: vscode.CancellationTokenSource | undefined;
  snapshotSearch = () => ({ message: view.message, archives: results.snapshot() });

  const setContext = (key: string, value: boolean): Thenable<unknown> =>
    vscode.commands.executeCommand('setContext', key, value);

  const run = async (query: SearchQuery): Promise<void> => {
    current?.cancel();
    const cancellation = new vscode.CancellationTokenSource();
    current = cancellation;
    const token = cancellation.token;
    results.reset(query);
    view.message = query.archive ? undefined : 'Finding archives…';
    await setContext('mdzip.archiveSearch.visible', true);
    await setContext('mdzip.archiveSearch.running', true);
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);

    const config = vscode.workspace.getConfiguration('mdzip.search');
    const maxArchives = Math.max(1, config.get<number>('maxArchives', DEFAULT_MAX_ARCHIVES));
    const maxResults = Math.max(1, config.get<number>('maxResults', DEFAULT_MAX_RESULTS));
    try {
      await vscode.window.withProgress({ location: { viewId: VIEW_ID } }, async () => {
        // Search in This Archive searches the one archive, wherever it is and
        // whatever the exclude settings say.
        const found = query.archive
          ? [query.archive]
          : await vscode.workspace.findFiles(ARCHIVE_GLOB, excludeGlob(
            vscode.workspace.getConfiguration('files').get<Record<string, unknown>>('exclude'),
            vscode.workspace.getConfiguration('search').get<Record<string, unknown>>('exclude'),
          ), maxArchives + 1, token);
        if (token.isCancellationRequested) return;
        const archiveLimit = found.length > maxArchives;
        const uris = found.slice(0, maxArchives).sort((a, b) => relativePath(a).localeCompare(relativePath(b)));
        const byPath = new Map<string, vscode.Uri>();
        for (const uri of uris) {
          if (isSearchable(uri)) byPath.set(uri.fsPath, uri);
          else results.addSkipped(uri, `Not on a disk the extension can read (${uri.scheme}:)`);
        }
        if (uris.length === 0) {
          view.message = 'No .mdz files in this workspace (outside search.exclude).';
          return;
        }
        view.message = `Searching ${uris.length} ${uris.length === 1 ? 'archive' : 'archives'}…`;
        const summary = await searchArchives(
          [...byPath.keys()],
          // One archive gets as many matches as the search tool returns (1000)
          // instead of a share of the list.
          { ...query, maxResults, maxResultsPerArchive: query.archive ? maxResults : undefined },
          {
            onArchive: (archivePath, matches, capped) => results.addArchive(byPath.get(archivePath)!, matches, capped),
            onSkipped: (archivePath, reason) => results.addSkipped(byPath.get(archivePath)!, reason),
          },
          () => token.isCancellationRequested,
        );
        if (current === cancellation) {
          results.flush();
          view.message = summaryMessage(summary, uris.length, archiveLimit, query.archive);
        }
      });
    } catch (error) {
      if (current === cancellation) view.message = `Search failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      if (current === cancellation) {
        current = undefined;
        await setContext('mdzip.archiveSearch.running', false);
      }
      cancellation.dispose();
    }
  };

  const openInEditor = async (node: MatchNode | DocumentNode): Promise<void> => {
    const document = node.kind === 'match' ? node.document : node;
    let anchor: string | undefined;
    if (node.kind === 'match') {
      try {
        const archive = await MdzArchiveCore.open(new Uint8Array(await readArchiveBytes(document.archive.uri)));
        anchor = headingAnchorBeforeLine(await archive.readText(document.path), node.match.line);
      } catch {
        // Open the document at its top.
      }
    }
    await MdzEditorProvider.revealEntry(document.archive.uri, document.path, anchor);
  };

  context.subscriptions.push(
    view,
    { dispose: () => current?.cancel() },
    vscode.commands.registerCommand('mdzip.searchArchives', async (arg?: Partial<SearchQuery>) => {
      // A query passed in (tests, keybindings with args) runs without the input box.
      const query = typeof arg?.query === 'string'
        ? { query: arg.query, caseSensitive: arg.caseSensitive ?? false, regex: arg.regex ?? false }
        : await askForQuery(results.query);
      if (!query) return;
      const problem = queryError(query.query, query.regex);
      if (problem) { void vscode.window.showErrorMessage(`Search MDZip Archives: ${problem}`); return; }
      await run(query);
    }),
    vscode.commands.registerCommand('mdzip.searchArchive', async (target?: unknown, arg?: Partial<SearchQuery>) => {
      const archive = archiveFor(target);
      if (!archive) {
        void vscode.window.showInformationMessage('Search in This Archive: open an .mdz in the MDZip editor first, or right-click one in the Explorer.');
        return;
      }
      if (!isSearchable(archive)) {
        void vscode.window.showErrorMessage(`Search in This Archive: ${path.basename(archive.path)} isn't on a disk the extension can read (${archive.scheme}:).`);
        return;
      }
      // A query passed in (tests) runs without the input box. The explorer
      // passes the selected files as the second argument, which has no query.
      const query = typeof arg?.query === 'string'
        ? { query: arg.query, caseSensitive: arg.caseSensitive ?? false, regex: arg.regex ?? false, archive }
        : await askForQuery(results.query, archive);
      if (!query) return;
      await run(query);
    }),
    vscode.commands.registerCommand('mdzip.refreshArchiveSearch', async () => {
      if (results.query) await run(results.query);
    }),
    vscode.commands.registerCommand('mdzip.cancelArchiveSearch', () => current?.cancel()),
    vscode.commands.registerCommand('mdzip.clearArchiveSearch', async () => {
      current?.cancel();
      results.reset(undefined);
      view.message = undefined;
      await setContext('mdzip.archiveSearch.visible', false);
    }),
    vscode.commands.registerCommand('mdzip.openArchiveSearchResult', (node?: MatchNode | DocumentNode) => {
      const target = node ?? (view.selection[0] as MatchNode | DocumentNode | undefined);
      if (target?.kind === 'match' || target?.kind === 'document') return openInEditor(target);
      return undefined;
    }),
    vscode.commands.registerCommand('mdzip.openArchiveSearchResultAsText', async (node?: MatchNode | DocumentNode) => {
      const target = node ?? (view.selection[0] as MatchNode | DocumentNode | undefined);
      if (target?.kind !== 'match' && target?.kind !== 'document') return;
      const document = target.kind === 'match' ? target.document : target;
      const position = target.kind === 'match'
        ? new vscode.Position(target.match.line - 1, target.match.column - 1)
        : new vscode.Position(0, 0);
      await vscode.commands.executeCommand(
        'vscode.openWith',
        archiveEntryUri(document.archive.uri, document.path),
        'default',
        { selection: new vscode.Range(position, position) },
      );
    }),
  );
}
