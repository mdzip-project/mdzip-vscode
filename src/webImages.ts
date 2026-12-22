import * as vscode from 'vscode';
import * as path from 'path';
import {
  downloadWebImagesIntoArchive,
  scanArchiveWebImages,
  type MdzipWebImageDownloadResult,
  type MdzipWebImageFetcher,
} from '@mdzip/editor';
import { MdzEditorProvider } from './mdzEditorProvider';
import { webImageFetcher } from './webImageFetch';
import {
  badgesNote,
  imageCount,
  noWebImagesMessage,
  webImageFailureLines,
  webImageFailureText,
  webImageResultSummary,
} from './webImageText';
import { logInfo } from './mdzLog';

// Images from the web, copied into the .mdz (MDZip Studio 1.10.0, studio#45).
// Finding and rewriting the images is @mdzip/editor's; the download is
// webImageFetch.ts's. This is the VS Code side: the offer, the progress, the
// write and the list of images that couldn't be copied. Nothing is downloaded
// until the user says so, and nothing is extracted: the archive is changed in
// memory and written back whole.

export const WEB_IMAGES_HINT = "Downloading contacts those websites. Only copy images you're allowed to share.";

/** "Note where each one came from": on by default, then as last chosen in this window. */
let recordSourcesChoice = true;

export interface WebImageChoice {
  download: boolean;
  recordSources: boolean;
}

export type WebImageChoiceKey = 'downloadWebImages' | 'recordWebImageSources';

/** The two checkbox lines of the offer (also added to Convert .md To .mdz's picker). */
export function webImageChoiceItems(
  count: number,
  badges: number,
  downloadPicked = true
): (vscode.QuickPickItem & { key: WebImageChoiceKey })[] {
  const badgeLine = badgesNote(badges);
  return [
    {
      key: 'downloadWebImages',
      label: `$(cloud-download) Download ${count === 1 ? 'its image' : `its ${imageCount(count)}`} from the web into the file`,
      detail: badgeLine ? `${WEB_IMAGES_HINT} ${badgeLine}` : WEB_IMAGES_HINT,
      picked: downloadPicked,
    },
    {
      key: 'recordWebImageSources',
      label: '$(note) Note where each one came from',
      detail: "Records each image's web address and the date in the file's manifest.",
      picked: recordSourcesChoice,
    },
  ];
}

/** Reads the two lines' state from a picker's selected keys, and remembers the note choice. */
export function webImageChoiceFrom(selectedKeys: ReadonlySet<string>): WebImageChoice {
  const choice = {
    download: selectedKeys.has('downloadWebImages'),
    recordSources: selectedKeys.has('recordWebImageSources'),
  };
  if (choice.download) recordSourcesChoice = choice.recordSources;
  return choice;
}

let defaultFetcher: MdzipWebImageFetcher | undefined;
function fetcherForExtension(): MdzipWebImageFetcher {
  if (!defaultFetcher) {
    const version = vscode.extensions?.getExtension?.('mdzip-project.mdzip-vscode')?.packageJSON?.version;
    defaultFetcher = webImageFetcher({ userAgent: version ? `MDZip-VSCode/${version}` : 'MDZip-VSCode' });
  }
  return defaultFetcher;
}

/**
 * Downloads `bytes`' web images into it, with a cancellable progress
 * notification. Resolves the new archive (or the same bytes, canceled).
 */
export async function downloadWebImagesWithProgress(
  bytes: Uint8Array,
  name: string,
  recordSources: boolean,
  fetcher: MdzipWebImageFetcher = fetcherForExtension()
): Promise<MdzipWebImageDownloadResult> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Downloading images into ${name}`, cancellable: true },
    async (progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      let reported = 0;
      try {
        return await downloadWebImagesIntoArchive(bytes, fetcher, {
          recordSources,
          signal: controller.signal,
          onProgress: ({ done, total }) => {
            const increment = total ? ((done - reported) / total) * 100 : 0;
            reported = done;
            progress.report({ message: `${done < total ? done + 1 : total} of ${total}`, increment });
          },
        });
      } finally {
        subscription.dispose();
      }
    }
  );
}

/**
 * Says how it went. A full success is a notification; when images failed, a
 * dialog lists each one and why (they keep their web links). `undo`, when
 * given and something was added, is offered as a button.
 */
export async function showWebImageResult(
  result: MdzipWebImageDownloadResult,
  name: string,
  undo?: () => Promise<void>
): Promise<void> {
  if (result.canceled) {
    void vscode.window.showInformationMessage(`Download canceled. ${name} wasn't changed.`);
    return;
  }
  const summary = webImageResultSummary(result);
  const undoLabel = 'Undo';
  const buttons = undo && result.added.length ? [undoLabel] : [];
  let choice: string | undefined;
  if (!result.failed.length) {
    choice = await vscode.window.showInformationMessage(`${name}: ${summary}`, ...buttons);
  } else {
    logInfo(`Download Web Images, ${name}: ${summary}\n${result.failed.map((item) => `  ${item.url}: ${webImageFailureText(item.reason, item.status)}`).join('\n')}`);
    choice = await vscode.window.showWarningMessage(
      summary,
      { modal: true, detail: webImageFailureLines(result.failed, 15).map((line) => `• ${line}`).join('\n') },
      ...buttons
    );
  }
  if (choice === undoLabel && undo) await undo();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

export interface OfferWebImagesOptions {
  /** Say nothing when there's nothing to offer (after convert, pack and Save As). */
  quiet?: boolean;
  /** For tests. */
  fetcher?: MdzipWebImageFetcher;
}

/**
 * MDZip: Download Web Images... on a saved .mdz, and the offer after a document
 * becomes one: counts its web images (contacting nothing), asks, downloads,
 * writes the archive back, and lists what couldn't be copied, with Undo.
 */
export async function offerWebImageDownload(uri: vscode.Uri, options: OfferWebImagesOptions = {}): Promise<void> {
  const { quiet = false } = options;
  const name = path.posix.basename(uri.path);
  if (vscode.workspace.fs.isWritableFileSystem(uri.scheme) === false) {
    if (!quiet) void vscode.window.showWarningMessage(`${name} can't be changed here, so images can't be downloaded into it.`);
    return;
  }
  if (MdzEditorProvider.isDocumentDirty(uri)) {
    if (quiet) return;
    const saveLabel = 'Save and Continue';
    const selection = await vscode.window.showWarningMessage(
      `${name} has unsaved changes. Save them before downloading its web images?`,
      { modal: true },
      saveLabel
    );
    if (selection !== saveLabel) return;
    await MdzEditorProvider.openInMdzipEditor(uri);
    await vscode.commands.executeCommand('workbench.action.files.save');
    if (MdzEditorProvider.isDocumentDirty(uri)) return;
  }

  let bytes: Uint8Array;
  let scan: Awaited<ReturnType<typeof scanArchiveWebImages>>;
  try {
    bytes = await vscode.workspace.fs.readFile(uri);
    scan = await scanArchiveWebImages(bytes);
  } catch (error) {
    if (!quiet) void vscode.window.showErrorMessage(`Couldn't read ${name}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!scan.urls.length) {
    if (!quiet) void vscode.window.showInformationMessage(noWebImagesMessage(scan.badges.length));
    return;
  }

  const selected = await vscode.window.showQuickPick(webImageChoiceItems(scan.urls.length, scan.badges.length), {
    title: `Images from the web in ${name}`,
    placeHolder: `${name} uses ${imageCount(scan.urls.length)} from the web, so it isn't self-contained. Enter downloads them, Esc is not now.`,
    canPickMany: true,
    ignoreFocusOut: true,
  });
  if (!selected) return;
  const choice = webImageChoiceFrom(new Set(selected.map((item) => item.key)));
  if (!choice.download) return;

  const result = await downloadWebImagesWithProgress(bytes, name, choice.recordSources, options.fetcher);
  if (result.canceled || !result.added.length) {
    await showWebImageResult(result, name);
    return;
  }

  // The download took a while: write only if the archive is as it was.
  try {
    const now = await vscode.workspace.fs.readFile(uri);
    if (!sameBytes(now, bytes) || MdzEditorProvider.isDocumentDirty(uri)) {
      void vscode.window.showWarningMessage(`${name} changed while its images downloaded, so it wasn't changed. Try again.`);
      return;
    }
    await vscode.workspace.fs.writeFile(uri, result.bytes);
  } catch (error) {
    void vscode.window.showErrorMessage(`Couldn't save the images into ${name}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  await showWebImageResult(result, name, async () => {
    const now = await Promise.resolve(vscode.workspace.fs.readFile(uri)).catch(() => undefined);
    if (!now || !sameBytes(now, result.bytes) || MdzEditorProvider.isDocumentDirty(uri)) {
      void vscode.window.showWarningMessage(`${name} has changed since the images were added, so the download wasn't undone.`);
      return;
    }
    await vscode.workspace.fs.writeFile(uri, bytes);
    void vscode.window.showInformationMessage(`Undid the image download. ${name} is as it was.`);
  });
}

/** MDZip: Download Web Images... */
export function registerWebImageCommands(
  context: vscode.ExtensionContext,
  resolveMdz: (resource: unknown, pickerTitle: string) => Promise<vscode.Uri | undefined>
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('mdzip.downloadWebImages', async (resource?: unknown) => {
      // A .md has no archive to put images in: convert it, with the download offered there.
      if (resource instanceof vscode.Uri && /\.md$/i.test(resource.path)) {
        await vscode.commands.executeCommand('mdzip.convertMarkdownToMdz', resource);
        return;
      }
      const uri = await resolveMdz(resource, 'Select .mdz file to download web images into');
      if (uri) await offerWebImageDownload(uri);
    })
  );
}
