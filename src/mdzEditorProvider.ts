import * as vscode from 'vscode';
import * as path from 'path';
import { MdzDocument, MdzDiskConflictError } from './mdzDocument';
import { MdzDiffPanel } from './mdzDiffPanel';
import { openMarkdownGitDiff } from './mdGitDiff';
import { newerRef } from './mdGitSource';
import { logInfo, logError } from './mdzLog';
import { readArchiveBytes } from './mdzBytes';
import { MdzArchiveCore } from '@mdzip/core-js';
import { openDocumentsInVscode, openEntryInVscodeEditor } from './openInVscodeEditor';
import { MdzStatsStatusBar } from './mdzStatsStatusBar';
import { offerWebImageDownload } from './webImages';
import { MARKDOWN_ICON_ID, MDZ_ICON_ID, parseStatsReport } from './mdzStats';
import {
  DEFAULT_IMAGE_SUBFOLDER,
  IMAGE_EXTENSIONS,
  MAX_LINKED_IMAGE_BYTES,
  imageMimeType,
  isImageFileName,
  encodeImageSrc,
  imageAltText,
  parseMarkdownImageCommit,
  parseMarkdownImageRequest,
  relativeImagePath,
  sanitizeImageFileName,
  uniqueImageFileName,
  validateImageSubfolder,
  type MarkdownImageRequest,
  type MarkdownImageResult,
} from './mdLinkedImage';
import {
  buildNewArchiveBytesWithTitle,
  displayTitleFromManifest,
  fileBaseNameFromPath,
  firstMarkdownHeading,
  suggestedTitleFromMarkdown,
  MdzipWorkspaceService,
  inferMdzipSourceFormat,
} from '@mdzip/editor';

// See the comment at its use in _buildWorkspaceEditorContentMessage.
const ARCHIVE_BYTES_TRANSFER_LIMIT = 32 * 1024 * 1024; // 32MB

/**
 * Custom editor provider for `.mdz` files.
 *
 * Implements VS Code's `CustomEditorProvider` to handle the full lifecycle:
 * open → display → edit → save → revert → close.
 */
export class MdzEditorProvider implements vscode.CustomEditorProvider<MdzDocument> {
  public static readonly VIEW_TYPE = 'mdzip.mdzEditor';
  public static readonly MARKDOWN_VIEW_TYPE = 'mdzip.mdEditor';
  private static readonly _nextOpenModes = new Map<string, EditorMode[]>();
  private static readonly _nextOpenLayouts = new Map<string, LayoutMode[]>();
  private static _instance: MdzEditorProvider | undefined;
  private readonly _panelsByDocument = new Map<string, Set<vscode.WebviewPanel>>();
  private readonly _documentsByUri = new Map<string, MdzDocument>();
  private readonly _modeByWebview = new WeakMap<vscode.Webview, EditorMode>();
  private readonly _isMarkdownEditorByWebview = new WeakMap<vscode.Webview, boolean>();
  private readonly _splitLayoutUris = new Set<string>();
  private readonly _pendingMarkdownGitDiffs = new Map<string, PendingMarkdownGitDiff>();
  private readonly _pendingMdzGitDiffs = new Map<string, PendingMdzGitDiff>();

  /** Hint that the next open for this URI should start in source edit mode. */
  public static markNextOpenInEdit(uri: vscode.Uri): void {
    MdzEditorProvider.enqueueInitialModes(uri, ['edit']);
  }

  /** Hint that the next open for this URI should start in preview mode. */
  public static markNextOpenInPreview(uri: vscode.Uri): void {
    MdzEditorProvider.enqueueInitialModes(uri, ['preview']);
  }

  /** Hint that the next open for this URI should start in split mode. */
  public static markNextOpenInSplit(uri: vscode.Uri): void {
    MdzEditorProvider.enqueueInitialLayouts(uri, ['split']);
  }

  /** Queue one or more initial modes for upcoming editor resolves on a URI. */
  public static enqueueInitialModes(uri: vscode.Uri, modes: EditorMode[]): void {
    const key = uri.toString();
    const existing = MdzEditorProvider._nextOpenModes.get(key) ?? [];
    MdzEditorProvider._nextOpenModes.set(key, [...existing, ...modes]);
  }

  /** Queue one or more initial layouts for upcoming editor resolves on a URI. */
  public static enqueueInitialLayouts(uri: vscode.Uri, layouts: LayoutMode[]): void {
    const key = uri.toString();
    const existing = MdzEditorProvider._nextOpenLayouts.get(key) ?? [];
    MdzEditorProvider._nextOpenLayouts.set(key, [...existing, ...layouts]);
  }

  /**
   * Shows `entryPath` of an archive in the MDZip editor, at `anchor` when
   * given (a Search MDZip Archives result). Uses an open editor on the
   * archive, or opens one and shows the document once it has loaded.
   */
  public static async revealEntry(uri: vscode.Uri, entryPath: string, anchor?: string): Promise<void> {
    const message = { type: 'revealEntry' as const, path: entryPath, anchor };
    const panel = [...(MdzEditorProvider._instance?._panelsByDocument.get(uri.toString()) ?? [])]
      .find((candidate) => candidate.viewType === MdzEditorProvider.VIEW_TYPE);
    if (panel) {
      panel.reveal(panel.viewColumn);
      await postToWebviewSafely(panel, message);
      return;
    }
    MdzEditorProvider._pendingReveals.set(uri.toString(), message);
    await MdzEditorProvider.openInMdzipEditor(uri);
  }

  /**
   * Opens an archive in the MDZip editor even when mdzip.openDocumentsIn is
   * "vscode" (which turns an .mdz opened from the Explorer into its entry point
   * in VS Code's editor): the extension's own "in the MDZip editor" actions.
   */
  public static async openInMdzipEditor(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    MdzEditorProvider._explicitOpens.add(key);
    // An already-open editor is only revealed, so the mark must not outlive this open.
    setTimeout(() => MdzEditorProvider._explicitOpens.delete(key), 10_000);
    await vscode.commands.executeCommand('vscode.openWith', uri, MdzEditorProvider.VIEW_TYPE);
  }

  private static readonly _explicitOpens = new Set<string>();

  private static readonly _pendingReveals = new Map<string, { type: 'revealEntry'; path: string; anchor?: string }>();

  // The document each open archive shows in its MDZip editor, so the MDZip
  // Contents view can select it (as Obsidian's archive pane does).
  private static readonly _currentEntries = new Map<string, string>();
  private static readonly _currentEntryEmitter = new vscode.EventEmitter<{ uri: vscode.Uri; path: string }>();
  public static readonly onDidChangeCurrentEntry = MdzEditorProvider._currentEntryEmitter.event;

  /** The entry the MDZip editor on `uri` shows, if one is open and has loaded. */
  public static currentEntry(uri: vscode.Uri): string | undefined {
    return MdzEditorProvider._currentEntries.get(uri.toString());
  }

  /**
   * mdzip.openDocumentsIn "vscode": an .mdz opened from the Explorer (or with
   * vscode.open) shows its entry point in VS Code's editor for .md instead.
   * Not for the extension's own MDZip-editor opens (openInMdzipEditor,
   * revealEntry), a second pane, or an archive without an entry point.
   */
  private _openInVscodeInstead(document: MdzDocument, webviewPanel: vscode.WebviewPanel): boolean {
    const key = document.uri.toString();
    if (!openDocumentsInVscode() || document.uri.scheme !== 'file' || document.sourceFormat !== 'mdz') return false;
    if (MdzEditorProvider._explicitOpens.delete(key) || MdzEditorProvider._pendingReveals.has(key)) return false;
    if (MdzEditorProvider._nextOpenModes.has(key) || (this._panelsByDocument.get(key)?.size ?? 0) > 0) return false;
    // The panel is closed only after resolveCustomEditor has returned: closing
    // it while VS Code is still opening it fails the open with "OverlayWebview
    // has been disposed". Until then it stays blank.
    webviewPanel.webview.html = '<!DOCTYPE html><html><body></body></html>';
    const viewColumn = webviewPanel.viewColumn;
    void (async () => {
      let entryPoint: string | null = null;
      try {
        const core = await MdzArchiveCore.open(new Uint8Array(await readArchiveBytes(document.uri)));
        entryPoint = await core.resolveEntryPoint();
      } catch {
        // Unreadable or no entry point: the MDZip editor shows why.
      }
      webviewPanel.dispose();
      if (entryPoint) await openEntryInVscodeEditor(document.uri, entryPoint, { viewColumn });
      else await MdzEditorProvider.openInMdzipEditor(document.uri);
    })().catch((error) => logError('Failed to open the archive in VS Code\'s editor', error));
    return true;
  }

  /** Close all open MDZip custom-editor panes for a given URI. */
  public static async closeAllEditorsForUri(uri: vscode.Uri): Promise<void> {
    await MdzEditorProvider._instance?._closeAllEditorsForUri(uri);
  }

  /** Open two panes for a URI, one Edit and one Preview. */
  public static async openSideBySideForUri(uri: vscode.Uri): Promise<void> {
    await MdzEditorProvider._instance?._openSideBySideForUri(uri);
  }

  private static consumeInitialMode(uri: vscode.Uri): EditorMode | undefined {
    const key = uri.toString();
    const queue = MdzEditorProvider._nextOpenModes.get(key);
    if (!queue || queue.length === 0) {
      return undefined;
    }

    const nextMode = queue.shift();
    if (!nextMode || queue.length === 0) {
      MdzEditorProvider._nextOpenModes.delete(key);
    } else {
      MdzEditorProvider._nextOpenModes.set(key, queue);
    }
    return nextMode;
  }

  private static consumeInitialLayout(uri: vscode.Uri): LayoutMode | undefined {
    const key = uri.toString();
    const queue = MdzEditorProvider._nextOpenLayouts.get(key);
    if (!queue || queue.length === 0) {
      return undefined;
    }

    const nextLayout = queue.shift();
    if (!nextLayout || queue.length === 0) {
      MdzEditorProvider._nextOpenLayouts.delete(key);
    } else {
      MdzEditorProvider._nextOpenLayouts.set(key, queue);
    }
    return nextLayout;
  }

  /** Register the provider and return a disposable. */
  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new MdzEditorProvider(context);
    MdzEditorProvider._instance = provider;
    const registrationOptions = {
      webviewOptions: {
        enableFindWidget: true,
        retainContextWhenHidden: true,
      },
      supportsMultipleEditorsPerDocument: true,
    };

    const registrations = [
      vscode.window.registerCustomEditorProvider(
        MdzEditorProvider.VIEW_TYPE,
        provider,
        registrationOptions
      ),
      vscode.window.registerCustomEditorProvider(
        MdzEditorProvider.MARKDOWN_VIEW_TYPE,
        provider,
        registrationOptions
      ),
    ];

    return vscode.Disposable.from(
      ...registrations,
      provider._statsBar,
      // Open editors follow a page width changed in Settings (or by another editor's menu).
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('mdzip.previewWidth')) {
          provider._broadcastPreviewWidth();
        }
      }),
      new vscode.Disposable(() => {
        if (MdzEditorProvider._instance === provider) {
          MdzEditorProvider._instance = undefined;
        }
      })
    );
  }

  private readonly _statsBar = new MdzStatsStatusBar([
    { viewType: MdzEditorProvider.VIEW_TYPE, iconId: MDZ_ICON_ID },
    { viewType: MdzEditorProvider.MARKDOWN_VIEW_TYPE, iconId: MARKDOWN_ICON_ID },
  ]);

  private constructor(private readonly context: vscode.ExtensionContext) {}

  /** The editor page width from the mdzip.previewWidth setting. */
  private static _previewWidthMessage(): { type: 'setPreviewWidth'; width: string } {
    return { type: 'setPreviewWidth', width: vscode.workspace.getConfiguration('mdzip').get<string>('previewWidth', 'default') };
  }

  /** Sends the current page width setting to every open editor. */
  private _broadcastPreviewWidth(): void {
    const message = MdzEditorProvider._previewWidthMessage();
    for (const panels of this._panelsByDocument.values()) {
      for (const panel of panels) {
        void postToWebviewSafely(panel, message);
      }
    }
  }

  // -------------------------------------------------------------------------
  // CustomEditorProvider interface
  // -------------------------------------------------------------------------

  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<MdzDocument>
  >();
  public readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  public async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<MdzDocument> {
    const doc = await MdzDocument.create(uri);
    this._documentsByUri.set(uri.toString(), doc);
    doc.onDidChangeOnDisk(() => {
      void this._promptChangedOnDisk(doc);
    });
    return doc;
  }

  /**
   * The file changed on disk (another program, the MCP server, an AI agent)
   * while the editor has unsaved changes. Ask instead of letting a later save
   * silently overwrite it.
   */
  private async _promptChangedOnDisk(document: MdzDocument): Promise<void> {
    const name = path.posix.basename(document.uri.path);
    const reload = 'Reload from Disk';
    const keep = 'Keep My Changes';
    const choice = await vscode.window.showWarningMessage(
      `${name} changed on disk while it has unsaved changes in the MDZip editor. ` +
      'Reload it (discarding your changes), or keep your changes and replace the file when you save?',
      reload,
      keep
    );
    if (!document.changedOnDisk) {
      return; // Saved, reverted or reloaded meanwhile.
    }
    if (choice === reload) {
      await this._revertInEditor(document);
    } else if (choice === keep) {
      await document.keepChangesOverDisk();
    }
  }

  /** Revert through VS Code, so the editor's unsaved-changes state clears too. */
  private async _revertInEditor(document: MdzDocument): Promise<void> {
    const panel = [...(this._panelsByDocument.get(document.uri.toString()) ?? [])][0];
    if (!panel) {
      await document.revert();
      return;
    }
    panel.reveal(panel.viewColumn, false);
    await vscode.commands.executeCommand('workbench.action.files.revert', document.uri);
  }

  /**
   * Save to the document's own file. If the file changed on disk since it was
   * read, ask: overwrite it, or reload it (discarding the unsaved changes).
   * Cancelling leaves the document unsaved.
   */
  private async _saveCheckingDisk(document: MdzDocument): Promise<void> {
    try {
      await document.save();
      return;
    } catch (error) {
      if (!(error instanceof MdzDiskConflictError)) {
        throw error;
      }
    }
    const name = path.posix.basename(document.uri.path);
    const overwrite = 'Overwrite';
    const reload = 'Reload from Disk';
    const choice = await vscode.window.showWarningMessage(
      `${name} changed on disk since you opened it, probably in another program or by an AI agent. ` +
      'Saving now would replace that change.',
      { modal: true, detail: 'Reload from Disk discards your unsaved changes in the MDZip editor.' },
      overwrite,
      reload
    );
    if (choice === overwrite) {
      await document.save({ overwrite: true });
    } else if (choice === reload) {
      // Returning normally tells VS Code the document is clean, which it now is.
      await document.revert();
    } else {
      throw new vscode.CancellationError();
    }
  }

  // ── Test API surface ──────────────────────────────────────────────────────

  /**
   * Whether an open MDZip editor for this archive has unsaved changes. The
   * archive-entry file system refuses to write into such an archive: the
   * editor's next save would overwrite the change.
   */
  public static isDocumentDirty(uri: vscode.Uri): boolean {
    return MdzEditorProvider._instance?._documentsByUri.get(uri.toString())?.isDirty ?? false;
  }

  /** Whether a document is currently open for this URI. Used by tests. */
  public static hasDocumentForUri(uri: vscode.Uri): boolean {
    return MdzEditorProvider._instance?._documentsByUri.has(uri.toString()) ?? false;
  }

  /**
   * Simulate what the workspaceChanged message handler does: store webview bytes,
   * mark dirty, and fire the custom document change event. Used by integration tests
   * to bypass the async webview message pipeline.
   */
  public static simulateWebviewChange(uri: vscode.Uri, bytes: Uint8Array): void {
    const instance = MdzEditorProvider._instance;
    if (!instance) {
      return;
    }
    const doc = instance._documentsByUri.get(uri.toString());
    if (!doc) {
      return;
    }
    doc.updateFromWebview(bytes);
    doc.markDirty();
    instance._onDidChangeCustomDocument.fire({
      document: doc,
      undo: () => { /* no-op */ },
      redo: () => { /* no-op */ },
    });
  }

  /** Simulate the manifestChanged message handler (a rename). Used by integration tests. */
  public static async simulateManifestChange(uri: vscode.Uri, manifest: unknown): Promise<void> {
    const instance = MdzEditorProvider._instance;
    const doc = instance?._documentsByUri.get(uri.toString());
    if (!instance || !doc) {
      return;
    }
    await doc.applyManifest(manifest);
    doc.markDirty();
    instance._onDidChangeCustomDocument.fire({ document: doc, undo: () => { /* no-op */ }, redo: () => { /* no-op */ } });
  }

  /** The open document's current Markdown. Used by integration tests. */
  public static documentMarkdown(uri: vscode.Uri): string | undefined {
    return MdzEditorProvider._instance?._documentsByUri.get(uri.toString())?.currentMarkdown;
  }

  /** The open document's title from its manifest, as the editor shows it. */
  public static documentTitle(uri: vscode.Uri): Promise<string | undefined> {
    return MdzEditorProvider._instance?._documentsByUri.get(uri.toString())?.resolveManifestTitle() ?? Promise.resolve(undefined);
  }

  /** Paths of the assets sent to the webview with their bytes. Used by integration tests. */
  public static async documentImagePaths(uri: vscode.Uri): Promise<string[] | undefined> {
    const doc = MdzEditorProvider._instance?._documentsByUri.get(uri.toString());
    if (!doc) return undefined;
    const workspace = await doc.getSerializedWorkspace() as { assets?: { path: string; dataUri?: string; mimeType?: string }[] };
    // Only assets the editor can use: a data: URI and a mimeType (its asset cache needs both).
    return (workspace.assets ?? [])
      .filter((a) => typeof a.dataUri === 'string' && a.dataUri.startsWith('data:') && typeof a.mimeType === 'string' && a.mimeType.startsWith('image/'))
      .map((a) => a.path).sort();
  }

  public async resolveCustomEditor(
    document: MdzDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    if (
      webviewPanel.viewType === MdzEditorProvider.VIEW_TYPE
      && document.uri.scheme === 'git'
      && this._redirectMdzGitDiff(document, webviewPanel)
    ) {
      return;
    }

    if (
      webviewPanel.viewType === MdzEditorProvider.MARKDOWN_VIEW_TYPE
      && (document.uri.scheme === 'git' || document.uri.scheme === 'gitlens')
      && this._redirectMarkdownGitDiff(document.uri, webviewPanel)
    ) {
      return;
    }

    if (webviewPanel.viewType === MdzEditorProvider.VIEW_TYPE && this._openInVscodeInstead(document, webviewPanel)) {
      return;
    }

    if (!this._trackPanel(document.uri, webviewPanel)) {
      webviewPanel.dispose();
      vscode.window.showInformationMessage(
        'MDZip keeps at most two panes per document (one Edit, one Preview).'
      );
      return;
    }

    // The toolbar itself reflects read-only mode (save/title buttons disabled,
    // "Edit" relabeled "Raw markdown"), but that's easy to miss — unlike VS
    // Code's built-in text editor, custom editors get no automatic lock icon
    // on the tab, and there's no API to add one (webviewPanel has no
    // "readonly" flag VS Code's own chrome would react to — confirmed: its
    // Save button/menu item stay enabled regardless, since that's generic
    // per-editor-type UI, not something CustomEditorProvider can opt into).
    // The one thing we *can* control directly is the tab's own title text —
    // so mark it there too, not just the toast.
    this._applyTabTitle(document, webviewPanel);
    if (document.readOnly && this._panelsByDocument.get(document.uri.toString())?.size === 1) {
      vscode.window.showInformationMessage(
        `"${path.posix.basename(document.uri.path)}" is read-only on disk — opened in read-only mode.`
      );
    }

    const initialMode: EditorMode =
      MdzEditorProvider.consumeInitialMode(document.uri) ??
      (document.isNewDocument ? 'edit' : this._suggestInitialMode(document.uri));
    const initialLayout = MdzEditorProvider.consumeInitialLayout(document.uri);
    if (initialLayout === 'split') {
      this._splitLayoutUris.add(document.uri.toString());
    }
    this._modeByWebview.set(webviewPanel.webview, initialMode);
    this._isMarkdownEditorByWebview.set(
      webviewPanel.webview,
      webviewPanel.viewType === MdzEditorProvider.MARKDOWN_VIEW_TYPE
    );

    webviewPanel.webview.options = {
      enableScripts: true,
      // Omitting this defaults to the extension's own directory plus the
      // current workspace folders — which breaks relative-path assets
      // (images, etc.) for a plain .md/.mdz file opened outside any
      // workspace folder that contains it (e.g. via "Open File" rather than
      // "Open Folder"), since the file's own directory then isn't covered.
      // Keep the defaults (extension dir + workspace folders) and add the
      // document's own containing directory explicitly.
      localResourceRoots: [
        this.context.extensionUri,
        vscode.Uri.joinPath(document.uri, '..'),
        ...(vscode.workspace.workspaceFolders?.map((folder) => folder.uri) ?? []),
      ],
    };

    // Handle messages from the webview
    let convertSaveTimer: ReturnType<typeof setTimeout> | null = null;
    // Linked images staged by 'markdownImageRequest', written on 'markdownImageCommit'.
    const pendingImageWrites = new Map<number, PendingImageWrite>();
    // Build the payload once (expensive), but re-post it on every call. A
    // postMessage sent before the webview's script has registered its
    // message listener (e.g. resolveCustomEditor's eager first send, below)
    // is silently dropped — the webview retries 'ready' every 250ms as a
    // safety net, so each 'ready' must trigger a real re-send, not just
    // await an already-resolved promise.
    let initialContentPayload: Promise<OpenWorkspaceDirectMessage | undefined> | null = null;
    const sendInitialContent = async (): Promise<void> => {
      if (!initialContentPayload) {
        initialContentPayload = this._buildWorkspaceEditorContentMessage(webviewPanel.webview, document);
      }
      const message = await initialContentPayload;
      if (message) {
        await postToWebviewSafely(webviewPanel, message);
        await postToWebviewSafely(webviewPanel, MdzEditorProvider._previewWidthMessage());
      }
    };
    webviewPanel.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
      switch (message.type) {
        case 'edit':
          if (typeof message.markdown !== 'string') {
            return;
          }
          document.edit(message.markdown);
          this._onDidChangeCustomDocument.fire({
            document,
            undo: () => {
              /* no-op for now */
            },
            redo: () => {
              /* no-op for now */
            },
          });
          break;

        case 'workspaceChanged':
          if (!isWorkspaceSnapshotMessage(message)) {
            return;
          }
          document.updateFromWebview(base64ToBytes(message.archiveBase64));
          if (message.dirty) {
            document.markDirty();
            this._onDidChangeCustomDocument.fire({
              document,
              undo: () => {
                /* no-op for now */
              },
              redo: () => {
                /* no-op for now */
              },
            });
          }
          // The library converted the workspace to .mdz. Auto-save after a short
          // debounce so both onChanged events (convertToMdz + insertImageFile)
          // settle before writeFile runs. By save time _latestWebviewBytes has
          // the final bytes including the pasted image.
          if (message.sourceFormat === 'mdz' && document.sourceFormat === 'markdown') {
            document.markConvertedToMdz();
            if (convertSaveTimer) { clearTimeout(convertSaveTimer); }
            convertSaveTimer = setTimeout(() => {
              convertSaveTimer = null;
              void vscode.commands.executeCommand('workbench.action.files.save');
            }, 300);
          }
          break;

        case 'workspaceSaved':
          await vscode.commands.executeCommand('workbench.action.files.save');
          break;

        case 'workspaceFailed':
          if (typeof message.message === 'string') {
            vscode.window.showErrorMessage(message.message);
          }
          break;

        case 'markdownImageRequest': {
          const request = parseMarkdownImageRequest(message);
          const requestId = typeof message.requestId === 'number' ? message.requestId : undefined;
          if (!request) {
            // Always answer a well-formed id, or the webview waits forever.
            if (requestId !== undefined) {
              void webviewPanel.webview.postMessage({
                type: 'markdownImageResult',
                requestId,
                result: { action: 'error', message: 'That image could not be added (it may be too large).' } satisfies MarkdownImageResult,
              });
            }
            break;
          }
          let result: MarkdownImageResult;
          try {
            pendingImageWrites.delete(request.requestId);
            result = await this._handleMarkdownImageRequest(document, request, (write) => {
              pendingImageWrites.set(request.requestId, write);
            });
          } catch (error) {
            result = { action: 'error', message: `Could not add the image: ${error instanceof Error ? error.message : String(error)}` };
          }
          void webviewPanel.webview.postMessage({ type: 'markdownImageResult', requestId: request.requestId, result });
          break;
        }

        case 'markdownImageCommit': {
          const commit = parseMarkdownImageCommit(message);
          if (!commit) {
            break;
          }
          const pending = pendingImageWrites.get(commit.requestId);
          pendingImageWrites.delete(commit.requestId);
          let reply: { ok: boolean; message?: string } = { ok: true };
          if (commit.commit && pending) {
            try {
              if (await this._uriExists(pending.fileUri)) {
                reply = { ok: false, message: 'A file with that name appeared in the meantime; try again.' };
              } else {
                await vscode.workspace.fs.createDirectory(pending.directory);
                await vscode.workspace.fs.writeFile(pending.fileUri, pending.bytes);
              }
            } catch (error) {
              reply = { ok: false, message: `Could not save the image: ${error instanceof Error ? error.message : String(error)}` };
            }
          }
          void webviewPanel.webview.postMessage({ type: 'markdownImageCommitted', requestId: commit.requestId, ...reply });
          break;
        }

        case 'pasteImage':
          if (typeof message.archivePath !== 'string' || typeof message.base64Data !== 'string') {
            return;
          }
          if (document.sourceFormat === 'markdown') {
            await this._promptToConvertMarkdownForEmbeddedImage(document, {
              archivePath: message.archivePath,
              base64Data: message.base64Data,
            });
            return;
          }
          await document.addImageAsset(message.archivePath, message.base64Data);
          await this._broadcastDocumentContent(document);
          this._onDidChangeCustomDocument.fire({
            document,
            undo: () => {
              /* no-op for now */
            },
            redo: () => {
              /* no-op for now */
            },
          });
          break;

        case 'setTitle':
          if (typeof message.title !== 'string') {
            return;
          }
          if (document.sourceFormat === 'markdown') {
            vscode.window.showInformationMessage(
              'Package titles are stored in .mdz manifests. Use "MDZip: Convert .md To .mdz" to set a package title.'
            );
            return;
          }
          try {
            await document.setTitle(message.title);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Unable to update manifest title: ${detail}`);
            await this._sendWorkspaceEditorContent(webviewPanel.webview, document);
            return;
          }
          await this._sendWorkspaceEditorContent(webviewPanel.webview, document);
          this._onDidChangeCustomDocument.fire({
            document,
            undo: () => {
              /* no-op for now */
            },
            redo: () => {
              /* no-op for now */
            },
          });
          break;

        case 'removeOrphanedAsset':
          if (typeof message.path !== 'string') {
            return;
          }
          if (document.sourceFormat === 'markdown') {
            return;
          }
          try {
            const removeLabel = 'Remove Asset';
            const selection = await vscode.window.showWarningMessage(
              `Remove orphaned asset "${message.path}" from this archive?`,
              { modal: true },
              removeLabel
            );
            if (selection !== removeLabel) {
              return;
            }
            const removed = await document.removeOrphanedAsset(message.path);
            if (!removed) {
              vscode.window.showInformationMessage(
                'That asset is no longer orphaned or could not be removed.'
              );
              await this._broadcastDocumentContent(document);
              return;
            }
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Unable to remove orphaned asset: ${detail}`);
            await this._broadcastDocumentContent(document);
            return;
          }
          await this._broadcastDocumentContent(document);
          vscode.window.showInformationMessage(
            'Removed orphaned asset. Save the archive to keep the change.'
          );
          this._onDidChangeCustomDocument.fire({
            document,
            undo: () => {
              /* no-op for now */
            },
            redo: () => {
              /* no-op for now */
            },
          });
          break;

        case 'openPath':
          if (typeof message.path !== 'string') {
            return;
          }
          if (document.isDirty) {
            vscode.window.showWarningMessage(
              'Save or revert current edits before opening another file from the contents tree.'
            );
            return;
          }
          if (!(await document.openPath(message.path))) {
            vscode.window.showInformationMessage('That archive entry could not be opened.');
            return;
          }

          if (document.currentPathType === 'binary') {
            await this._openArchivePathWithDefaultViewer(document, message.path);
          }
          break;

        case 'currentDocument':
          if (typeof message.path !== 'string' || document.sourceFormat !== 'mdz') return;
          if (MdzEditorProvider._currentEntries.get(document.uri.toString()) === message.path) return;
          MdzEditorProvider._currentEntries.set(document.uri.toString(), message.path);
          MdzEditorProvider._currentEntryEmitter.fire({ uri: document.uri, path: message.path });
          break;

        case 'documentStats': {
          const report = parseStatsReport(message.report);
          if (report) {
            this._statsBar.update(document.uri.toString(), report);
          }
          break;
        }

        case 'openExternalLink':
          if (typeof message.href !== 'string') {
            return;
          }
          await this._openWorkspaceRelativeLink(document.uri, message.href);
          break;

        case 'readDroppedUris': {
          // Files Shift+dragged from VS Code's Explorer onto the file tree arrive
          // as URIs only; read them here and send the bytes back. Folders, files
          // that can't be read and files over the size limit are skipped.
          if (typeof message.requestId !== 'number' || !Array.isArray(message.uris)) {
            return;
          }
          const MAX_DROPPED_FILE_BYTES = 100 * 1024 * 1024;
          const files: Array<{ name: string; base64: string }> = [];
          const skipped: string[] = [];
          for (const raw of message.uris) {
            if (typeof raw !== 'string') continue;
            let uri: vscode.Uri;
            try {
              uri = vscode.Uri.parse(raw, true);
            } catch {
              continue;
            }
            const name = uri.path.split('/').pop() || '';
            try {
              const stat = await vscode.workspace.fs.stat(uri);
              if (stat.type & vscode.FileType.Directory || !name) {
                skipped.push(`${name || raw} (a folder)`);
                continue;
              }
              if (stat.size > MAX_DROPPED_FILE_BYTES) {
                skipped.push(`${name} (over 100 MB)`);
                continue;
              }
              const bytes = await vscode.workspace.fs.readFile(uri);
              files.push({ name, base64: Buffer.from(bytes).toString('base64') });
            } catch (error) {
              logError(`Failed to read dropped file ${raw}`, error);
              skipped.push(name || raw);
            }
          }
          if (skipped.length > 0) {
            void vscode.window.showWarningMessage(`Not added to the archive: ${skipped.join(', ')}.`);
          }
          void postToWebviewSafely(webviewPanel, { type: 'droppedFiles', requestId: message.requestId, files });
          break;
        }

        case 'openArchiveEntry': {
          // "Open in VS Code Editor" from the file tree: the file opens through the
          // mdzip-entry file system (archiveEntryFs.ts), in whatever editor VS Code
          // has for its type. With unsaved changes the file may not be on disk yet,
          // and a save from the other editor would be refused, so save first.
          if (typeof message.path !== 'string') {
            return;
          }
          if (document.isDirty) {
            const name = document.uri.path.split('/').pop() ?? 'This archive';
            const choice = await vscode.window.showWarningMessage(
              `${name} has unsaved changes. Save them before opening ${message.path.split('/').pop()} in another editor?`,
              { modal: true },
              'Save and Open'
            );
            if (choice !== 'Save and Open') {
              return;
            }
            await vscode.commands.executeCommand('workbench.action.files.save');
            if (document.isDirty) {
              return;
            }
          }
          await vscode.commands.executeCommand('mdzip.openArchiveEntry', document.uri, message.path);
          break;
        }

        case 'previewWidthChanged': {
          // A pick in the editor's page width menu: save it as the setting,
          // which every open editor then follows (onDidChangeConfiguration).
          const width = message.width;
          const config = vscode.workspace.getConfiguration('mdzip');
          if (width && ['narrow', 'default', 'wide', 'full'].includes(width) && config.get('previewWidth') !== width) {
            await config.update('previewWidth', width, vscode.ConfigurationTarget.Global);
          }
          break;
        }

        case 'modeChanged':
          if (message.mode !== 'edit' && message.mode !== 'preview') {
            return;
          }
          this._modeByWebview.set(webviewPanel.webview, message.mode);
          await this._ensureUniqueModes(document.uri, webviewPanel.webview, message.mode);
          break;

        case 'setLayout':
          if (message.layout !== 'preview' && message.layout !== 'edit' && message.layout !== 'split') {
            return;
          }
          await this._setLayoutForUri(document.uri, webviewPanel, message.layout);
          break;

        case 'scrollSync':
          if (typeof message.ratio !== 'number') {
            return;
          }
          await this._broadcastScrollSync(document.uri, webviewPanel.webview, message.ratio);
          break;

        case 'openSideBySide':
          await this._openSideBySideForUri(document.uri);
          break;

        case 'manifestChanged':
          // Manifest-only edit from the webview (onManifestChanged path): no
          // bytes were built there. Patch manifest.json into the real archive
          // bytes here — incremental, no document reads.
          try {
            await document.applyManifest(message.manifest ?? null);
          } catch (error) {
            logError('Failed to apply manifest change', error);
            vscode.window.showErrorMessage(
              `MDZip: failed to apply manifest change: ${error instanceof Error ? error.message : String(error)}`
            );
            return;
          }
          document.markDirty();
          this._onDidChangeCustomDocument.fire({
            document,
            undo: () => {
              /* no-op for now */
            },
            redo: () => {
              /* no-op for now */
            },
          });
          break;

        case 'readDocumentText': {
          // On-demand text for a lazy document (large archives keep document
          // text on the host side; see getSerializedWorkspace).
          if (typeof message.requestId !== 'number' || typeof message.path !== 'string') {
            return;
          }
          let text = '';
          try {
            const bytes = await document.readPathBytes(message.path);
            text = bytes ? new TextDecoder('utf-8').decode(bytes) : '';
          } catch (error) {
            logError(`Failed to read document text for ${message.path}`, error);
          }
          void postToWebviewSafely(webviewPanel, {
            type: 'documentText',
            requestId: message.requestId,
            text,
          } satisfies DocumentTextMessage);
          break;
        }

        case 'remoteImages':
          // The bar the webview shows when it blocked images from the web.
          if (message.action === 'settings') {
            await vscode.commands.executeCommand('workbench.action.openSettings', 'mdzip.remoteImages');
            return;
          }
          if (message.action !== 'show' && message.action !== 'always') return;
          if (message.action === 'always') {
            await vscode.workspace.getConfiguration('mdzip').update('remoteImages', true, vscode.ConfigurationTarget.Global);
            // Say where it's stored, so it isn't a magic switch.
            void vscode.window
              .showInformationMessage('Images from the web now show in MDZip editors. To turn this off, clear the MDZip: Remote Images setting.', 'Open Setting')
              .then((choice) => {
                if (choice === 'Open Setting') void vscode.commands.executeCommand('workbench.action.openSettings', 'mdzip.remoteImages');
              });
          }
          if (document.isDirty) {
            // Reloading the page re-reads the document; don't risk unsaved edits.
            void vscode.window.showInformationMessage(
              message.action === 'always'
                ? 'Web images will show in editors opened from now on. Save this document and reopen it to see them here.'
                : 'Save this document first, then choose Show Images again.'
            );
            return;
          }
          // The page's Content-Security-Policy is fixed when it loads, so load it again allowing https: images.
          initialContentPayload = null;
          webviewPanel.webview.html = this._buildWebviewHtml(webviewPanel.webview, document, true);
          break;

        case 'ready':
          // Webview is ready — send initial content
          await sendInitialContent();
          {
            const reveal = MdzEditorProvider._pendingReveals.get(document.uri.toString());
            if (reveal && webviewPanel.viewType === MdzEditorProvider.VIEW_TYPE) {
              MdzEditorProvider._pendingReveals.delete(document.uri.toString());
              await postToWebviewSafely(webviewPanel, reveal);
            }
          }
          break;
      }
    });

    // When the document changes externally (revert), refresh the webview
    const changeSubscription = document.onDidChange(async (event) => {
      if (event.reason !== 'reload') {
        return;
      }
      // revert()/reloadFromDiskIfClean() re-check document.readOnly — reflect
      // any change (e.g. the read-only attribute got cleared while open) here too.
      this._applyTabTitle(document, webviewPanel);
      await this._sendWorkspaceEditorContent(webviewPanel.webview, document);
    });
    webviewPanel.onDidDispose(() => {
      changeSubscription.dispose();
      this._untrackPanel(document.uri, webviewPanel);
      const key = document.uri.toString();
      const remaining = this._panelsByDocument.get(key);
      if (!remaining || remaining.size === 0) {
        this._splitLayoutUris.delete(key);
        this._statsBar.forget(key);
      }
      void this._broadcastLayoutState(document.uri);
    });

    webviewPanel.webview.html = this._buildWebviewHtml(webviewPanel.webview, document);
    // Send content asynchronously so webview renders immediately
    sendInitialContent().catch(error => {
      logError('Error sending workspace content', error);
    });
  }

  public async saveCustomDocument(
    document: MdzDocument,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    try {
      if (document.sourceFormat === 'markdown' && document.isConvertedToMdz) {
        await this._handleMarkdownConvertedToMdz(document);
        return;
      }
      await this._saveCheckingDisk(document);
    } catch (error) {
      showFriendlySaveError(error, document.uri);
      throw error; // Re-throw: vscode needs the rejection to keep the doc marked dirty.
    }
  }

  public async saveCustomDocumentAs(
    document: MdzDocument,
    destination: vscode.Uri,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    try {
      if (destination.toString() === document.uri.toString()) {
        await this._saveCheckingDisk(document);
        return;
      }
      await document.saveAs(destination);
    } catch (error) {
      showFriendlySaveError(error, destination);
      throw error;
    }
    if (document.sourceFormat !== 'markdown' && /\.mdz(\.zip)?$/i.test(destination.path)) {
      // As MDZip Studio does after Save As: offer to copy the copy's web images
      // into it (quiet when it has none). Not awaited, so the save finishes first.
      void offerWebImageDownload(destination, { quiet: true });
    }
  }

  public async revertCustomDocument(
    document: MdzDocument,
    _cancellation: vscode.CancellationToken
  ): Promise<void> {
    await document.revert();
  }

  public async backupCustomDocument(
    document: MdzDocument,
    context: vscode.CustomDocumentBackupContext,
    _cancellation: vscode.CancellationToken
  ): Promise<vscode.CustomDocumentBackup> {
    return document.backup(context.destination);
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /** Send the current document content to the webview. */
  private async _sendDocumentContent(
    webview: vscode.Webview,
    document: MdzDocument,
    initialMode?: EditorMode
  ): Promise<void> {
    const content = document.content;
    // Convert image Map to a plain object for JSON serialisation
    const images: Record<string, string> = {};
    for (const [k, v] of content.images) {
      images[k] = v;
    }
    const fileBaseName = fileBaseNameFromPath(document.uri.path);
    const headingFallback = firstMarkdownHeading(document.currentMarkdown);
    const suggestedTitle = suggestedTitleFromMarkdown(document.currentMarkdown, fileBaseName);
    const manifestTitle = await document.resolveManifestTitle();
    const displayTitle = displayTitleFromManifest(manifestTitle, fileBaseName);
    const orphanedAssetPaths = await document.findCurrentOrphanedAssetPaths();

    await webview.postMessage({
      type: 'load',
      markdown: document.currentMarkdown,
      sourceFormat: document.sourceFormat,
      isMdzFile: document.uri.path.toLowerCase().endsWith('.mdz'),
      isMarkdownEditor: this._isMarkdownEditorByWebview.get(webview) === true,
      entryPoint: content.entryPoint,
      currentPath: document.currentMarkdownPath,
      currentPathType: document.currentPathType,
      manifest: content.manifest,
      displayTitle,
      fileBaseName,
      headingFallback,
      suggestedTitle,
      images,
      paths: content.paths,
      orphanedAssetPaths,
      initialMode,
      layout: this._layoutModeForUri(document.uri, webview),
    } satisfies LoadMessage);
  }

  /** Build the message for the shared browser editor runtime, without sending it. */
  private async _buildWorkspaceEditorContentMessage(
    webview: vscode.Webview,
    document: MdzDocument
  ): Promise<OpenWorkspaceDirectMessage | undefined> {
    try {
      const fileName = path.posix.basename(document.uri.path);
      const layout = this._layoutModeForUri(document.uri, webview);

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timeout serializing workspace')), 10000)
      );
      const workspace = await Promise.race([
        document.getSerializedWorkspace(),
        timeoutPromise,
      ]);

      // Ship the backing archive bytes when it's safe to. Without them,
      // image paste and other asset mutations rebuild the full workspace in
      // the webview instead of patching incrementally — on large archives
      // that can complete with a stale text snapshot after the user has
      // continued editing, but that's the existing, known tradeoff for
      // archives over the cutoff below (not something introduced here).
      //
      // Sent as a raw ArrayBuffer (see OpenWorkspaceDirectMessage), not
      // base64 text and not the Uint8Array itself — per vscode's own
      // Webview.postMessage docs, only a bare ArrayBuffer gets the
      // efficient, correctly-recreated transfer on 1.57+; a Uint8Array (or
      // any other TypedArray) still gets "very inefficiently serialized"
      // and arrives as a plain object, not a typed array.
      //
      // Cutoff: verified against the real 153MB books.mdz test archive that
      // even the "efficient" ArrayBuffer path isn't actually safe at that
      // size in practice — vscode's real postMessage implementation (at
      // least on the build tested against) falls back to JSON.stringify-ing
      // a Buffer.toJSON() of it internally for a message this large, which
      // throws "RangeError: Invalid array length" trying to materialize a
      // 150-million-element array, repeats on every later postMessage call
      // in that webview's life, and eventually took down the whole
      // extension host (had to be restarted). ARCHIVE_BYTES_TRANSFER_LIMIT
      // is a conservative cutoff comfortably below that failure and above
      // realistic everyday archive sizes — not a precisely measured ceiling
      // (couldn't safely bisect the real threshold against a live crash).
      const rawArchiveBytes = document.sourceFormat === 'mdz' ? document.currentArchiveBytes() : undefined;
      if (rawArchiveBytes && rawArchiveBytes.length > ARCHIVE_BYTES_TRANSFER_LIMIT) {
        logInfo(
          `Archive is ${(rawArchiveBytes.length / 1024 / 1024).toFixed(1)}MB, over the ` +
          `${(ARCHIVE_BYTES_TRANSFER_LIMIT / 1024 / 1024).toFixed(0)}MB postMessage transfer limit — ` +
          'skipping incremental-patch bytes; asset mutations will rebuild the full workspace instead.'
        );
      }
      const archiveBytes = rawArchiveBytes
        && rawArchiveBytes.length > 0
        && rawArchiveBytes.length <= ARCHIVE_BYTES_TRANSFER_LIMIT
        ? (rawArchiveBytes.buffer as ArrayBuffer).slice(rawArchiveBytes.byteOffset, rawArchiveBytes.byteOffset + rawArchiveBytes.byteLength)
        : undefined;

      return {
        type: 'openWorkspaceDirect',
        workspace: JSON.stringify(workspace),
        archiveBytes,
        sourceFormat: document.sourceFormat,
        fileName,
        layout,
        readOnly: document.readOnly,
        navigationPane: vscode.workspace.getConfiguration('mdzip').get<boolean>('navigationPane', false),
      } satisfies OpenWorkspaceDirectMessage;
    } catch (error) {
      logError('Failed to build workspace content', error);
      return undefined;
    }
  }

  /** Send document content to the shared browser editor runtime. */
  private async _sendWorkspaceEditorContent(
    webview: vscode.Webview,
    document: MdzDocument
  ): Promise<void> {
    const message = await this._buildWorkspaceEditorContentMessage(webview, document);
    if (message) {
      await webview.postMessage(message);
    }
  }

  /** Marks the tab's own title text when the document is read-only — see the comment at the call sites. */
  private _applyTabTitle(document: MdzDocument, webviewPanel: vscode.WebviewPanel): void {
    const baseName = path.posix.basename(document.uri.path);
    webviewPanel.title = document.readOnly ? `${baseName} (Read-only)` : baseName;
  }

  /** Build the HTML for the webview panel. */
  private _buildWebviewHtml(webview: vscode.Webview, _document: MdzDocument, allowRemoteImages = false): string {
    const mediaDir = path.join(this.context.extensionPath, 'media');
    const scriptUri = webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir, 'editor.bundle.js')));
    // Off-main-thread archive parsing (see webviewEditor.ts's worker wiring) — the
    // webview constructs the actual Worker itself, this just tells it where the
    // pre-bundled worker script lives under the webview's resource origin.
    const workerUri = webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir, 'mdz-archive.worker.js')));
    const nonce = getNonce();
    // Remote images (https: only, like VS Code's Markdown preview) only if the user turned
    // them on (off by default: loading one tells its server the document was opened). Read once per editor: a settings change applies to editors opened after it.
    // `allowRemoteImages`: Show Images on the blocked-images bar, for this tab only.
    const remoteImages = allowRemoteImages || vscode.workspace.getConfiguration('mdzip').get<boolean>('remoteImages', false) ? ' https:' : '';

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none';
                 img-src data: blob: ${webview.cspSource}${remoteImages};
                 style-src ${webview.cspSource} 'unsafe-inline';
                 script-src 'nonce-${nonce}';
                 worker-src ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MDZip Editor</title>
  <style>
    html, body { height: 100%; margin: 0; }
    body { position: relative; }
    #mdzip-loading {
      position: absolute;
      inset: 0;
      z-index: 100;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--vscode-editor-background, #1e1e1e);
      color: var(--vscode-descriptionForeground, rgba(204, 204, 204, 0.6));
      font-size: 13px;
      font-family: var(--vscode-font-family, sans-serif);
      pointer-events: none;
    }
    #mdzip-editor-root { height: 100%; }
  </style>
</head>
<body>
  <div id="mdzip-loading">Loading…</div>
  <main id="mdzip-editor-root"></main>
  <script nonce="${nonce}">window.__MDZIP_WORKER_URL__ = ${JSON.stringify(workerUri.toString())}; window.__MDZIP_APP_NAME__ = ${JSON.stringify(vscode.env.appName).replace(/</g, '\\u003c')};</script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  private async _broadcastScrollSync(
    uri: vscode.Uri,
    origin: vscode.Webview,
    ratio: number
  ): Promise<void> {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size <= 1) {
      return;
    }

    const bounded = Math.max(0, Math.min(1, ratio));
    const payload = {
      type: 'scrollSync',
      ratio: bounded,
    } satisfies ScrollSyncMessage;

    const tasks: Promise<boolean>[] = [];
    for (const panel of set) {
      if (panel.webview === origin) {
        continue;
      }
      tasks.push(postToWebviewSafely(panel, payload));
    }

    await Promise.all(tasks);
  }

  private async _broadcastDocumentContent(document: MdzDocument): Promise<void> {
    const key = document.uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      return;
    }

    const tasks: Promise<void>[] = [];
    for (const panel of set) {
      tasks.push(this._sendDocumentContent(panel.webview, document));
    }

    await Promise.all(tasks);
  }

  private _trackPanel(uri: vscode.Uri, panel: vscode.WebviewPanel): boolean {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key) ?? new Set<vscode.WebviewPanel>();

    if (!set.has(panel) && set.size >= 2) {
      return false;
    }

    set.add(panel);
    this._panelsByDocument.set(key, set);
    return true;
  }

  private _untrackPanel(uri: vscode.Uri, panel: vscode.WebviewPanel): void {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set) {
      return;
    }
    set.delete(panel);
    if (set.size === 0) {
      this._panelsByDocument.delete(key);
      this._documentsByUri.delete(key);
      MdzEditorProvider._currentEntries.delete(key);
    }
  }

  private _suggestInitialMode(uri: vscode.Uri): EditorMode {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      return 'preview';
    }

    let hasEdit = false;
    let hasPreview = false;
    for (const panel of set) {
      const mode = this._modeByWebview.get(panel.webview);
      if (mode === 'edit') {
        hasEdit = true;
      } else if (mode === 'preview') {
        hasPreview = true;
      }
    }

    // First resolve for a newly tracked panel has no mode yet.
    if (!hasEdit && !hasPreview) {
      return 'preview';
    }

    if (!hasEdit) {
      return 'edit';
    }
    if (!hasPreview) {
      return 'preview';
    }
    return 'preview';
  }

  private async _ensureUniqueModes(
    uri: vscode.Uri,
    origin: vscode.Webview,
    mode: EditorMode
  ): Promise<void> {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size <= 1) {
      return;
    }

    for (const panel of set) {
      if (panel.webview === origin) {
        continue;
      }
      const otherMode = this._modeByWebview.get(panel.webview);
      if (otherMode !== mode) {
        continue;
      }

      const forcedMode: EditorMode = mode === 'edit' ? 'preview' : 'edit';
      this._modeByWebview.set(panel.webview, forcedMode);
      await postToWebviewSafely(panel, {
        type: 'setMode',
        mode: forcedMode,
      } satisfies SetModeMessage);
    }
  }

  private async _closeAllEditorsForUri(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      return;
    }

    for (const panel of [...set]) {
      panel.dispose();
    }
  }

  private _layoutModeForUri(uri: vscode.Uri, webview?: vscode.Webview): LayoutMode {
    const key = uri.toString();
    if (this._splitLayoutUris.has(key)) {
      return 'split';
    }
    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      return 'preview';
    }

    const panel = [...set][0];
    if (webview && panel.webview !== webview) {
      return this._modeByWebview.get(webview) ?? 'preview';
    }
    return this._modeByWebview.get(panel.webview) ?? 'preview';
  }

  private async _broadcastLayoutState(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      return;
    }

    const layout = this._layoutModeForUri(uri);
    const payload = {
      type: 'layoutState',
      layout,
    } satisfies LayoutStateMessage;

    const tasks: Promise<boolean>[] = [];
    for (const panel of set) {
      tasks.push(postToWebviewSafely(panel, payload));
    }
    await Promise.all(tasks);
  }

  private async _setLayoutForUri(
    uri: vscode.Uri,
    originPanel: vscode.WebviewPanel,
    layout: LayoutMode
  ): Promise<void> {
    const key = uri.toString();

    if (layout === 'split') {
      // Close any extra panels; the single webview renders split internally.
      const set = this._panelsByDocument.get(key);
      if (set) {
        for (const panel of [...set]) {
          if (panel !== originPanel) {
            panel.dispose();
          }
        }
      }
      this._splitLayoutUris.add(key);
      await postToWebviewSafely(originPanel, {
        type: 'layoutState',
        layout: 'split',
      } satisfies LayoutStateMessage);
      return;
    }

    // Leaving split mode.
    this._splitLayoutUris.delete(key);

    const set = this._panelsByDocument.get(key);
    if (!set || set.size === 0) {
      MdzEditorProvider.enqueueInitialModes(uri, [layout]);
      await vscode.commands.executeCommand('vscode.openWith', uri, MdzEditorProvider.VIEW_TYPE, {
        viewColumn: vscode.ViewColumn.Active,
        preserveFocus: false,
      });
      return;
    }

    for (const panel of [...set]) {
      if (panel === originPanel) {
        continue;
      }
      panel.dispose();
    }

    this._modeByWebview.set(originPanel.webview, layout);
    await postToWebviewSafely(originPanel, {
      type: 'setMode',
      mode: layout,
    } satisfies SetModeMessage);
    await this._broadcastLayoutState(uri);
  }

  private async _openSideBySideForUri(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    const set = this._panelsByDocument.get(key);

    // If one pane is already open, keep it and only open the opposite mode beside it.
    if (set && set.size === 1) {
      const [existingPanel] = [...set];
      const existingMode = this._modeByWebview.get(existingPanel.webview) ?? 'preview';
      const oppositeMode: EditorMode = existingMode === 'edit' ? 'preview' : 'edit';

      await postToWebviewSafely(existingPanel, {
        type: 'layoutState',
        layout: 'split',
      } satisfies LayoutStateMessage);
      MdzEditorProvider.enqueueInitialModes(uri, [oppositeMode]);
      await vscode.commands.executeCommand('vscode.openWith', uri, MdzEditorProvider.VIEW_TYPE, {
        viewColumn: vscode.ViewColumn.Beside,
        preserveFocus: true,
      });
      return;
    }

    // If two panes already exist, just enforce one-edit/one-preview and avoid opening tabs.
    if (set && set.size >= 2) {
      const panels = [...set];
      const first = panels[0];
      const firstMode = this._modeByWebview.get(first.webview) ?? 'preview';
      const desiredOtherMode: EditorMode = firstMode === 'edit' ? 'preview' : 'edit';

      for (let i = 1; i < panels.length; i++) {
        const panel = panels[i];
        const mode = this._modeByWebview.get(panel.webview);
        if (mode === desiredOtherMode) {
          continue;
        }
        this._modeByWebview.set(panel.webview, desiredOtherMode);
        await postToWebviewSafely(panel, {
          type: 'setMode',
          mode: desiredOtherMode,
        } satisfies SetModeMessage);
      }
      await this._broadcastLayoutState(uri);
      return;
    }

    // No open pane for this URI yet: open a standard pair.
    MdzEditorProvider.enqueueInitialModes(uri, ['edit', 'preview']);
    await vscode.commands.executeCommand('vscode.openWith', uri, MdzEditorProvider.VIEW_TYPE, {
      viewColumn: vscode.ViewColumn.Active,
      preserveFocus: false,
    });
    await vscode.commands.executeCommand('vscode.openWith', uri, MdzEditorProvider.VIEW_TYPE, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    });
    await this._broadcastLayoutState(uri);
  }

  private async _handleMarkdownConvertedToMdz(document: MdzDocument): Promise<void> {
    const mdzBytes = document.latestWebviewBytes;
    if (!mdzBytes) {
      await this._saveCheckingDisk(document);
      return;
    }

    const targetUri = this._markdownConversionTargetUri(document.uri);

    if (await this._uriExists(targetUri)) {
      const overwriteLabel = 'Overwrite .mdz';
      const selection = await vscode.window.showWarningMessage(
        `${path.posix.basename(targetUri.path)} already exists. Overwrite it with the converted archive?`,
        { modal: true },
        overwriteLabel
      );
      if (selection !== overwriteLabel) {
        // User declined — revert the .md to its clean original state.
        await document.revert();
        return;
      }
    }

    // Write the original markdown text back to the .md file.
    // saveCustomDocument returning successfully clears VS Code's dirty indicator;
    // writing the original content ensures the on-disk file is consistent.
    const mdBytes = new TextEncoder().encode(document.currentMarkdown);
    await vscode.workspace.fs.writeFile(document.uri, mdBytes);

    // Write the converted .mdz archive to its target path.
    await vscode.workspace.fs.writeFile(targetUri, mdzBytes);

    // Reset the in-memory document state back to clean markdown.
    // resetAfterMdzConversion suppresses the file-watcher reload and calls revert(),
    // which fires onDidChange(reload) so the .md webview reloads to original markdown.
    await document.resetAfterMdzConversion();

    MdzEditorProvider.markNextOpenInSplit(targetUri);
    await MdzEditorProvider.openInMdzipEditor(targetUri);
    // The new .mdz may use images from the web: offer to copy them in (quiet if
    // none). Not awaited: this can run inside the .md's save.
    void offerWebImageDownload(targetUri, { quiet: true });
  }

  /**
   * A git or GitLens version of an .md that opened in another MDZip editor
   * (Compare Changes, as one side of a diff): open the comparison in its place.
   */
  public static redirectMarkdownRevision(uri: vscode.Uri, webviewPanel: vscode.WebviewPanel): boolean {
    const provider = MdzEditorProvider._instance;
    return Boolean(
      provider
      && (uri.scheme === 'git' || uri.scheme === 'gitlens')
      && provider._redirectMarkdownGitDiff(uri, webviewPanel)
    );
  }

  private _redirectMarkdownGitDiff(
    uri: vscode.Uri,
    webviewPanel: vscode.WebviewPanel
  ): boolean {
    const gitInput = parseRevisionInput(uri);
    if (!gitInput || !/\.md$/i.test(gitInput.path)) {
      return false;
    }

    const key = normalizeFileSystemPath(gitInput.path);
    let pending = this._pendingMarkdownGitDiffs.get(key);
    if (!pending) {
      pending = {
        filePath: gitInput.path,
        inputs: new Map(),
        panels: new Set(),
      };
      this._pendingMarkdownGitDiffs.set(key, pending);
    }

    pending.inputs.set(uri.toString(), { uri, ref: gitInput.ref, path: gitInput.path });
    pending.panels.add(webviewPanel);
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    pending.timer = setTimeout(() => {
      void this._openRenderedMarkdownGitDiff(key);
    }, 200);
    return true;
  }

  /**
   * A git diff of an .md that opened in the MDZip Markdown editor: show it in
   * the MDZip diff panel, rendered (its # button gives the source diff).
   * VS Code opens one custom editor per side; both arrive here and are
   * collected first.
   */
  private async _openRenderedMarkdownGitDiff(key: string): Promise<void> {
    const pending = this._pendingMarkdownGitDiffs.get(key);
    if (!pending) {
      return;
    }
    this._pendingMarkdownGitDiffs.delete(key);

    for (const panel of pending.panels) {
      panel.dispose();
    }
    for (const input of pending.inputs.values()) {
      this._documentsByUri.delete(input.uri.toString());
    }

    // Working changes: index ('~') vs the file. Staged: HEAD vs index (''),
    // so the '' side is the newer one. Two commits (GitLens "Open Changes
    // with Revision"): the newer commit. A lone git side is compared with
    // the working tree, or with HEAD when it's the index.
    const inputs = [...pending.inputs.values()];
    let newer = inputs.find(input => input.ref === '');
    if (!newer && inputs.length === 2) {
      try {
        const newest = await newerRef(vscode.Uri.file(pending.filePath), inputs[0].ref, inputs[1].ref);
        newer = inputs.find(input => input.ref === newest);
      } catch {
        newer = inputs[1];
      }
    }
    const older = inputs.find(input => input !== newer);
    const onlyInput = inputs.length === 1 ? inputs[0] : undefined;
    const beforeRef = onlyInput?.ref === '' ? 'HEAD' : (older?.ref ?? 'HEAD');
    const afterRef = newer?.ref;
    const beforeFilePath = older && older.path !== pending.filePath ? older.path : undefined;

    // Close the diff tab VS Code opened (its git side was just disposed), in
    // whichever group it is: when VS Code restores editors at startup it
    // needn't be the active one.
    await new Promise(resolve => setTimeout(resolve, 0));
    const fileName = path.basename(pending.filePath).toLowerCase();
    const leftovers = vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .filter(tab => {
        if (tab.input instanceof vscode.TabInputTextDiff) {
          return normalizeFileSystemPath(tab.input.modified.fsPath) === key;
        }
        return tab.input === undefined && tab.label.toLowerCase().includes(fileName);
      });
    if (leftovers.length) {
      await vscode.window.tabGroups.close(leftovers);
    }

    try {
      await openMarkdownGitDiff(this.context.extensionUri, {
        filePath: pending.filePath,
        beforeFilePath,
        beforeRef,
        afterRef,
      });
    } catch (error) {
      // Don't leave a half-open diff: fall back to VS Code's text diff.
      logError('Rendered Markdown diff failed; opening the text diff', error);
      const leftUri = older?.uri
        ?? (onlyInput?.uri.scheme === 'git' ? gitUriWithRef(onlyInput.uri, 'HEAD') : undefined);
      const rightUri = newer?.uri ?? vscode.Uri.file(pending.filePath);
      if (!leftUri) return;
      try {
        // The default override keeps it in the text diff editor, not ours.
        await vscode.commands.executeCommand(
          '_workbench.diff',
          leftUri,
          rightUri,
          `${path.basename(pending.filePath)} (Changes)`,
          [vscode.ViewColumn.Active, { preview: true, override: 'default' }]
        );
      } catch (fallbackError) {
        const message = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        vscode.window.showErrorMessage(`Unable to open the Markdown diff: ${message}`);
      }
    }
  }

  private _redirectMdzGitDiff(
    document: MdzDocument,
    webviewPanel: vscode.WebviewPanel
  ): boolean {
    const gitInput = parseGitInput(document.uri);
    if (!gitInput || !/\.mdz$/i.test(gitInput.path)) {
      return false;
    }

    const key = normalizeFileSystemPath(gitInput.path);
    if (MdzDiffPanel.hasForFilePath(gitInput.path)) {
      webviewPanel.dispose();
      this._documentsByUri.delete(document.uri.toString());
      MdzDiffPanel.revealForFilePath(gitInput.path);
      return true;
    }

    let pending = this._pendingMdzGitDiffs.get(key);
    if (!pending) {
      pending = {
        filePath: gitInput.path,
        inputs: new Map(),
      };
      this._pendingMdzGitDiffs.set(key, pending);
    }

    pending.inputs.set(document.uri.toString(), {
      uri: document.uri,
      ref: gitInput.ref,
      bytes: document.currentArchiveBytes(),
    });
    webviewPanel.dispose();
    this._documentsByUri.delete(document.uri.toString());
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    pending.timer = setTimeout(() => {
      void this._openMdzGitDiff(key);
    }, 25);
    return true;
  }

  private async _openMdzGitDiff(key: string): Promise<void> {
    const pending = this._pendingMdzGitDiffs.get(key);
    if (!pending) {
      return;
    }
    this._pendingMdzGitDiffs.delete(key);

    for (const input of pending.inputs.values()) {
      this._documentsByUri.delete(input.uri.toString());
    }

    const inputs = [...pending.inputs.values()];
    const workingInput = inputs.find(input => input.ref === '');
    const baseInput = inputs.find(input => input !== workingInput);
    const onlyInput = inputs.length === 1 ? inputs[0] : undefined;

    const beforeUri = onlyInput?.ref === ''
      ? gitUriWithRef(onlyInput.uri, 'HEAD')
      : baseInput?.uri ?? onlyInput?.uri;
    const afterUri = workingInput?.uri ?? vscode.Uri.file(pending.filePath);
    if (!beforeUri) {
      return;
    }

    const [beforeBytes, afterBytes] = await Promise.all([
      baseInput?.bytes ?? (onlyInput?.ref !== '' ? onlyInput?.bytes : readUriBytes(beforeUri)),
      workingInput?.bytes ?? (onlyInput?.ref === '' ? onlyInput.bytes : readUriBytes(afterUri)),
    ]);
    const beforeRef = baseInput?.ref || (onlyInput?.ref !== '' ? onlyInput?.ref : 'HEAD') || 'HEAD';

    try {
      await MdzDiffPanel.open({
        title: `${path.basename(pending.filePath)}: Archive Contents`,
        resourceUri: vscode.Uri.file(pending.filePath),
        before: {
          label: beforeRef,
          uri: beforeUri,
          bytes: beforeBytes,
          missingMessage: `The ${beforeRef} archive revision is not readable.`,
        },
        after: {
          label: 'Working Tree',
          uri: afterUri,
          bytes: afterBytes,
          missingMessage: 'The working-copy archive is not readable.',
        },
      }, this.context.extensionUri);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`Unable to open the MDZip archive diff: ${message}`);
    }
  }

  // An image pasted/inserted into a plain .md (mdzip-vscode#14): let the user
  // keep the file as .md with a linked image, or convert to .mdz as before.
  // Returns what the webview should do; all prompts and the file write happen
  // here because the webview has no filesystem access.
  private async _handleMarkdownImageRequest(
    document: MdzDocument,
    request: MarkdownImageRequest,
    stage: (write: PendingImageWrite) => void
  ): Promise<MarkdownImageResult> {
    // Linked images need a folder on disk to write into.
    if (document.sourceFormat !== 'markdown' || document.uri.scheme !== 'file') {
      return { action: 'builtin' };
    }

    type Choice = vscode.QuickPickItem & { id: 'existing' | 'same' | 'subfolder' | 'convert' };
    // Pasting already has the image in hand, so the choices are about where it
    // goes. The toolbar's Insert Image has nothing yet, so it can also point at
    // a file that's already on disk, and the copy choices start by picking one.
    const picking = request.kind === 'image-picker';
    const choices: Choice[] = picking
      ? [
          { id: 'existing', label: 'Link to an existing image', description: 'Pick a file in this folder or a subfolder; nothing is copied' },
          { id: 'same', label: 'Copy an image next to the document', description: 'Pick a file, copy it here, then link to it' },
          { id: 'subfolder', label: 'Copy an image into a subfolder', description: `Pick a file, copy it into ${DEFAULT_IMAGE_SUBFOLDER}/, then link to it` },
          { id: 'convert', label: 'Convert to .mdz and embed an image', description: 'Pick a file and pack it into a portable MDZip document' },
        ]
      : [
          { id: 'same', label: 'Save beside the document', description: 'Keep as .md, link to the image' },
          { id: 'subfolder', label: 'Save in a subfolder', description: `Keep as .md, link to ${DEFAULT_IMAGE_SUBFOLDER}/…` },
          { id: 'convert', label: 'Convert to .mdz', description: 'Embed the image in a portable MDZip document' },
        ];
    const choice = await vscode.window.showQuickPick<Choice>(
      choices,
      { title: 'Add image', placeHolder: picking ? 'What should happen to the image?' : 'Where should the image go?' }
    );
    if (!choice) {
      return { action: 'cancel' };
    }
    if (choice.id === 'existing') {
      return this._linkExistingImage(document);
    }
    if (choice.id === 'convert') {
      return { action: 'convert' };
    }

    let subfolder = '';
    if (choice.id === 'subfolder') {
      const entered = await vscode.window.showInputBox({
        title: 'Image subfolder',
        prompt: 'Folder next to the document to save the image in',
        value: DEFAULT_IMAGE_SUBFOLDER,
        validateInput: (value) => validateImageSubfolder(value),
      });
      if (entered === undefined) {
        return { action: 'cancel' };
      }
      subfolder = entered.trim();
    }

    let fileName: string;
    let bytes: Uint8Array;
    if (request.kind === 'image-file') {
      fileName = sanitizeImageFileName(request.fileName ?? 'image');
      bytes = Uint8Array.from(Buffer.from(request.base64Data ?? '', 'base64'));
    } else {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Insert image',
        filters: { Images: IMAGE_EXTENSIONS },
      });
      if (!picked?.[0]) {
        return { action: 'cancel' };
      }
      fileName = sanitizeImageFileName(path.posix.basename(picked[0].path));
      bytes = await vscode.workspace.fs.readFile(picked[0]);
    }
    if (bytes.length === 0) {
      return { action: 'error', message: 'The image is empty.' };
    }
    if (bytes.length > MAX_LINKED_IMAGE_BYTES) {
      return { action: 'error', message: 'The image is too large to add (limit 25 MB).' };
    }
    if (!isImageFileName(fileName)) {
      // Clipboard images can arrive without an extension; the type is unknown, so don't guess.
      return { action: 'error', message: 'Choose a PNG, JPEG, GIF, WebP, SVG, BMP or AVIF image.' };
    }

    const documentDirectory = vscode.Uri.joinPath(document.uri, '..');
    const targetDirectory = subfolder ? vscode.Uri.joinPath(documentDirectory, subfolder) : documentDirectory;
    const finalName = await uniqueImageFileName(fileName, (candidate) =>
      this._uriExists(vscode.Uri.joinPath(targetDirectory, candidate))
    );
    // Written only when the webview commits, after the insert dialog.
    stage({ directory: targetDirectory, fileUri: vscode.Uri.joinPath(targetDirectory, finalName), bytes });

    const relativePath = subfolder ? `${subfolder}/${finalName}` : finalName;
    return {
      action: 'prepared',
      relativePath,
      src: encodeImageSrc(relativePath),
      fileName: finalName,
      altText: imageAltText(finalName),
      dataUri: `data:${imageMimeType(finalName)};base64,${Buffer.from(bytes).toString('base64')}`,
    };
  }

  // Points at an image already on disk inside the document's folder tree — no
  // copy. (The preview can only show images under the document's folder, so a
  // file elsewhere is refused with a pointer to the copy choices.)
  private async _linkExistingImage(document: MdzDocument): Promise<MarkdownImageResult> {
    const documentDirectory = vscode.Uri.joinPath(document.uri, '..');
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Insert image',
      defaultUri: documentDirectory,
      filters: { Images: IMAGE_EXTENSIONS },
    });
    if (!picked?.[0]) {
      return { action: 'cancel' };
    }
    const relativePath = relativeImagePath(documentDirectory.path, picked[0].path);
    if (!relativePath) {
      return {
        action: 'error',
        message: 'That image is outside the document folder, so it cannot be linked in place. Move it inside, or use "Save beside the document" to copy it.',
      };
    }
    const fileName = path.posix.basename(relativePath);
    if (!isImageFileName(fileName)) {
      return { action: 'error', message: 'Choose a PNG, JPEG, GIF, WebP, SVG, BMP or AVIF image.' };
    }
    const bytes = await vscode.workspace.fs.readFile(picked[0]);
    if (bytes.length === 0 || bytes.length > MAX_LINKED_IMAGE_BYTES) {
      return { action: 'error', message: bytes.length === 0 ? 'The image is empty.' : 'The image is too large to add (limit 25 MB).' };
    }
    return {
      action: 'prepared',
      relativePath,
      src: encodeImageSrc(relativePath),
      fileName,
      altText: imageAltText(fileName),
      dataUri: `data:${imageMimeType(fileName)};base64,${Buffer.from(bytes).toString('base64')}`,
    };
  }

  private async _promptToConvertMarkdownForEmbeddedImage(
    document: MdzDocument,
    message: { archivePath: string; base64Data: string }
  ): Promise<void> {
    const convertLabel = 'Convert to .mdz';
    const overwriteLabel = 'Overwrite .mdz';
    const targetUri = this._markdownConversionTargetUri(document.uri);

    const selection = await vscode.window.showInformationMessage(
      'Embed pasted images by converting this markdown file to .mdz. The new .mdz will open with the image packaged inside.',
      { modal: true },
      convertLabel
    );
    if (selection !== convertLabel) {
      return;
    }

    if (await this._uriExists(targetUri)) {
      const overwriteSelection = await vscode.window.showWarningMessage(
        `${path.posix.basename(targetUri.path)} already exists. Overwrite it with a new converted archive?`,
        { modal: true },
        overwriteLabel
      );
      if (overwriteSelection !== overwriteLabel) {
        return;
      }
    }

    const imageBytes = Uint8Array.from(Buffer.from(message.base64Data, 'base64'));
    const title = suggestedTitleFromMarkdown(
      document.currentMarkdown,
      fileBaseNameFromPath(targetUri.path)
    );
    const archiveBytes = await buildNewArchiveBytesWithTitle(document.currentMarkdown, title, [
      {
        archivePath: message.archivePath,
        fileBytes: imageBytes,
      },
    ]);

    await vscode.workspace.fs.writeFile(targetUri, archiveBytes);
    MdzEditorProvider.markNextOpenInSplit(targetUri);
    await MdzEditorProvider.openInMdzipEditor(targetUri);
    // The new .mdz may use images from the web: offer to copy them in (quiet if
    // none). Not awaited: this can run inside the .md's save.
    void offerWebImageDownload(targetUri, { quiet: true });
  }

  private _markdownConversionTargetUri(uri: vscode.Uri): vscode.Uri {
    return uri.with({ path: uri.path.replace(/\.md$/i, '.mdz') });
  }

  private async _uriExists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  private async _openArchivePathWithDefaultViewer(
    document: MdzDocument,
    archivePath: string
  ): Promise<boolean> {
    const normalizedPath = archivePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedPath) {
      return false;
    }

    const bytes = await document.readPathBytes(normalizedPath);
    if (!bytes) {
      return false;
    }

    const tempUri = await this._writeArchiveEntryToTemp(document.uri, normalizedPath, bytes);
    await vscode.commands.executeCommand('vscode.open', tempUri, {
      preview: true,
    });
    return true;
  }

  // Mirrors VS Code's built-in Markdown preview: a link that doesn't resolve
  // to another document inside this archive (see @mdzip/editor's
  // onUnresolvedLinkClick) is resolved against the .mdz/.md file's own
  // on-disk directory, not any archive-internal path structure — an .mdz
  // document's internal folder layout doesn't correspond to anything real on
  // disk. A file opens (Markdown forced into this extension's own preview
  // mode, matching how the built-in previewer keeps you in preview as you
  // click through linked docs; anything else via its default editor); a
  // folder reveals in the Explorer; anything that resolves to neither is
  // left inert. Archive-to-archive (.mdz) links are intentionally not
  // special-cased here — out of scope (mdzip-vscode#13).
  private async _openWorkspaceRelativeLink(documentUri: vscode.Uri, href: string): Promise<void> {
    const decoded = decodeWorkspaceLinkHref(href);
    if (!decoded) {
      return;
    }

    const baseDir = vscode.Uri.joinPath(documentUri, '..');
    const targetUri = decoded.startsWith('/') ? vscode.Uri.file(decoded) : vscode.Uri.joinPath(baseDir, decoded);

    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(targetUri);
    } catch {
      return; // Doesn't resolve to anything on disk — inert, matching current behavior.
    }

    if (stat.type === vscode.FileType.Directory) {
      await vscode.commands.executeCommand('revealInExplorer', targetUri);
      return;
    }

    if (/\.md$/i.test(targetUri.path)) {
      MdzEditorProvider.markNextOpenInPreview(targetUri);
      await vscode.commands.executeCommand('vscode.openWith', targetUri, MdzEditorProvider.MARKDOWN_VIEW_TYPE);
      return;
    }

    await vscode.commands.executeCommand('vscode.open', targetUri);
  }

  private async _writeArchiveEntryToTemp(
    documentUri: vscode.Uri,
    archivePath: string,
    fileBytes: Uint8Array
  ): Promise<vscode.Uri> {
    const docKey = Buffer.from(documentUri.toString()).toString('base64url');
    const rootDir = vscode.Uri.joinPath(this.context.globalStorageUri, 'archive-open', docKey);
    const segments = archivePath.split('/').filter(Boolean).map((segment) => sanitizePathSegment(segment));
    const fileName = segments.pop() ?? 'entry.bin';

    let fileDir = rootDir;
    for (const segment of segments) {
      fileDir = vscode.Uri.joinPath(fileDir, segment);
    }

    await vscode.workspace.fs.createDirectory(fileDir);
    const fileUri = vscode.Uri.joinPath(fileDir, fileName);
    await vscode.workspace.fs.writeFile(fileUri, fileBytes);
    return fileUri;
  }
}

// ---------------------------------------------------------------------------
// Message types
// ---------------------------------------------------------------------------

interface PendingImageWrite {
  directory: vscode.Uri;
  fileUri: vscode.Uri;
  bytes: Uint8Array;
}

interface WebviewMessage {
  type:
    | 'ready'
    | 'edit'
    | 'pasteImage'
    | 'markdownImageRequest'
    | 'markdownImageCommit'
    | 'setTitle'
    | 'removeOrphanedAsset'
    | 'openPath'
    | 'openExternalLink'
    | 'documentStats'
    | 'currentDocument'
    | 'scrollSync'
    | 'modeChanged'
    | 'openSideBySide'
    | 'setLayout'
    | 'workspaceChanged'
    | 'workspaceSaved'
    | 'workspaceFailed'
    | 'readDocumentText'
    | 'manifestChanged'
    | 'previewWidthChanged'
    | 'openArchiveEntry'
    | 'readDroppedUris'
    | 'remoteImages';
  /** remoteImages: which button on the blocked-images bar. */
  action?: 'show' | 'always' | 'settings';
  markdown?: string;
  uris?: unknown;
  requestId?: number;
  manifest?: unknown;
  archivePath?: string;
  archiveBase64?: string;
  base64Data?: string;
  kind?: string;
  fileName?: string;
  commit?: boolean;
  currentText?: string;
  currentPath?: string;
  currentPathType?: 'markdown' | 'text' | 'image' | 'binary';
  sourceFormat?: 'mdz' | 'markdown';
  dirty?: boolean;
  message?: string;
  title?: string;
  path?: string;
  href?: string;
  report?: unknown;
  ratio?: number;
  mode?: EditorMode;
  layout?: LayoutMode;
  width?: string;
}

interface LoadMessage {
  type: 'load';
  markdown: string;
  sourceFormat: 'mdz' | 'markdown';
  isMdzFile: boolean;
  isMarkdownEditor: boolean;
  entryPoint: string;
  currentPath: string;
  currentPathType: 'markdown' | 'text' | 'image' | 'binary';
  manifest: unknown;
  displayTitle: string;
  fileBaseName: string;
  headingFallback?: string;
  suggestedTitle: string;
  images: Record<string, string>;
  paths: Array<{ path: string; isMarkdown: boolean; isImage: boolean }>;
  orphanedAssetPaths: string[];
  initialMode?: EditorMode;
  layout: LayoutMode;
}

interface OpenWorkspaceMessage {
  type: 'openWorkspace';
  bytesBase64: string;
  sourceFormat: 'mdz' | 'markdown';
  fileName: string;
  layout: LayoutMode;
}

interface OpenWorkspaceDirectMessage {
  type: 'openWorkspaceDirect';
  workspace: string; // JSON-serialized workspace with pre-resolved asset dataUri fields
  // Raw archive bytes for incremental patching, as a bare ArrayBuffer — see
  // the fuller comment at the construction site in
  // _buildWorkspaceEditorContentMessage for why it's an ArrayBuffer
  // specifically (not base64 text, not a Uint8Array).
  archiveBytes?: ArrayBuffer;
  sourceFormat: 'mdz' | 'markdown';
  fileName: string;
  layout: LayoutMode;
  // True when the file's OS permission bit is read-only (see MdzDocument.readOnly).
  // The webview opens with mode: 'read-only' when set, instead of silently
  // accepting edits that only fail with a raw EPERM at save time.
  readOnly: boolean;
  // The mdzip.navigationPane setting: show the editor's own contents pane.
  navigationPane: boolean;
}

interface DocumentTextMessage {
  type: 'documentText';
  requestId: number;
  text: string;
}

interface ScrollSyncMessage {
  type: 'scrollSync';
  ratio: number;
}

interface SetModeMessage {
  type: 'setMode';
  mode: EditorMode;
}

interface LayoutStateMessage {
  type: 'layoutState';
  layout: LayoutMode;
}

type EditorMode = 'preview' | 'edit';
type LayoutMode = EditorMode | 'split';

interface PendingMarkdownGitDiff {
  filePath: string;
  inputs: Map<string, { uri: vscode.Uri; ref: string; path: string }>;
  panels: Set<vscode.WebviewPanel>;
  timer?: ReturnType<typeof setTimeout>;
}

interface PendingMdzGitDiff {
  filePath: string;
  inputs: Map<string, { uri: vscode.Uri; ref: string; bytes: Uint8Array }>;
  timer?: ReturnType<typeof setTimeout>;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function parseGitInput(uri: vscode.Uri): { path: string; ref: string } | undefined {
  try {
    const query = JSON.parse(uri.query) as { path?: unknown; ref?: unknown };
    if (typeof query.path !== 'string' || typeof query.ref !== 'string') {
      return undefined;
    }
    return { path: query.path, ref: query.ref };
  } catch {
    return undefined;
  }
}

/**
 * A version of a file from VS Code's Git extension (`git:`, its ref in the
 * query: '' or '~' for the index) or from GitLens (`gitlens:`, its ref and
 * repository as hex-encoded JSON in the authority; the all-zero hash plus ':'
 * is the index). The working file itself isn't one.
 */
function parseRevisionInput(uri: vscode.Uri): { path: string; ref: string } | undefined {
  if (uri.scheme === 'git') return parseGitInput(uri);
  if (uri.scheme !== 'gitlens') return undefined;
  try {
    const meta = JSON.parse(Buffer.from(uri.authority, 'hex').toString('utf8')) as { ref?: unknown };
    if (typeof meta.ref !== 'string' || !meta.ref) return undefined;
    if (/^0{40}$/.test(meta.ref)) return undefined;
    const ref = /^0{40}:$/.test(meta.ref) ? '' : meta.ref;
    return { path: vscode.Uri.file(uri.path).fsPath, ref };
  } catch {
    return undefined;
  }
}

function normalizeFileSystemPath(filePath: string): string {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function gitUriWithRef(uri: vscode.Uri, ref: string): vscode.Uri {
  const query = JSON.parse(uri.query) as Record<string, unknown>;
  return uri.with({ query: JSON.stringify({ ...query, ref }) });
}

async function readUriBytes(uri: vscode.Uri): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readArchiveBytes(uri));
  } catch {
    return undefined;
  }
}

/**
 * Posts a message to a panel's webview, swallowing "Webview is disposed"
 * failures. A tracked panel can close between being read out of
 * `_panelsByDocument` (or between scheduling a response and delivering it —
 * e.g. readDocumentText's real disk I/O gap) and this call; that's a race,
 * not a bug, and there's nowhere to deliver to at that point once it's
 * closed. Found via the extension host log: an unguarded
 * `webviewPanel.webview.postMessage()` in the readDocumentText handler threw
 * synchronously (accessing `.webview` on a disposed panel throws
 * "Webview is disposed") 4000+ times over one real test session before this.
 */
export async function postToWebviewSafely(panel: vscode.WebviewPanel, message: unknown): Promise<boolean> {
  try {
    return await panel.webview.postMessage(message);
  } catch {
    return false;
  }
}

export function getNonce(): string {
  return require('crypto').randomBytes(16).toString('hex');
}

/**
 * VS Code's default save-failure toast is just the raw thrown error (e.g.
 * "Failed to save 'x.mdz': Error: EPERM: operation not permitted, open
 * '...'") — technically accurate but doesn't tell the user *why* or what to
 * do. This adds a clearer message alongside it for the common permissions
 * case; the raw error/VS Code's own toast still surface too (caller re-throws).
 */
function showFriendlySaveError(error: unknown, uri: vscode.Uri): void {
  const code = (error as { code?: unknown } | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  const isPermissionError = code === 'EPERM' || code === 'EACCES'
    || /\bEPERM\b|\bEACCES\b|permission denied/i.test(message);
  if (!isPermissionError) {
    return;
  }
  const name = path.posix.basename(uri.path);
  vscode.window.showErrorMessage(
    `Can't save "${name}" — the file is read-only or otherwise not writable on disk. ` +
    'Clear its read-only attribute (or check permissions/source control) and try again.'
  );
}

function sanitizePathSegment(segment: string): string {
  return segment.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

// Strips a #fragment/?query suffix and percent-decodes an href from
// @mdzip/editor's onUnresolvedLinkClick, returning null for an empty (or
// fragment/query-only) result. Malformed percent-encoding falls back to the
// undecoded string rather than throwing, matching how browsers treat a bad
// escape in a normal navigation.
export function decodeWorkspaceLinkHref(href: string): string | null {
  const withoutHash = href.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    decoded = withoutQuery;
  }
  return decoded || null;
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'base64'));
}

function isWorkspaceSnapshotMessage(message: WebviewMessage): message is WebviewMessage & {
  archiveBase64: string;
  currentText: string;
  currentPath: string;
  currentPathType: 'markdown' | 'text' | 'image' | 'binary';
  sourceFormat: 'mdz' | 'markdown';
  dirty: boolean;
} {
  return typeof message.archiveBase64 === 'string'
    && typeof message.currentText === 'string'
    && typeof message.currentPath === 'string'
    && (message.currentPathType === 'markdown'
      || message.currentPathType === 'text'
      || message.currentPathType === 'image'
      || message.currentPathType === 'binary')
    && (message.sourceFormat === 'mdz' || message.sourceFormat === 'markdown')
    && typeof message.dirty === 'boolean';
}
