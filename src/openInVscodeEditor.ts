import * as vscode from 'vscode';
import { archiveEntryUri } from './archiveEntryFs';
import { findMarkdownEditors, needsFileOnDisk, type MarkdownEditor } from './markdownEditors';

// The mdzip.openDocumentsIn setting: where an archive's documents open (a click
// in the MDZip Contents view, or an .mdz opened from the Explorer):
//   "mdzip"   the MDZip editor (the default)
//   "vscode"  the editor VS Code uses for .md files
//   "default" VS Code's text editor, as in workbench.editorAssociations
//   any other value is the id (viewType) of an installed custom editor

const MDZIP_MARKDOWN_VIEW_TYPE = 'mdzip.mdEditor';
const TEXT_EDITOR = 'default';
const CHOOSE_EDITOR_COMMAND = 'mdzip.chooseDocumentEditor';

function documentEditor(): string {
  return vscode.workspace.getConfiguration('mdzip').get<string>('openDocumentsIn', 'mdzip').trim() || 'mdzip';
}

/** True when an archive's documents open outside the MDZip editor. */
export function openDocumentsInVscode(): boolean {
  return documentEditor() !== 'mdzip';
}

/** The installed, enabled extensions' Markdown editors, and VS Code's own preview. */
export function installedMarkdownEditors(): MarkdownEditor[] {
  return findMarkdownEditors(vscode.extensions.all);
}

/**
 * True when VS Code's own pick for .md files won't do for an archive's document:
 * MDZip's Markdown editor, or one that needs a file on disk (set in
 * workbench.editorAssociations, or installed as the default for .md).
 */
function defaultEditorUnsuitable(): boolean {
  const associations = vscode.workspace.getConfiguration('workbench').get<Record<string, string>>('editorAssociations') ?? {};
  const associated = Object.entries(associations).filter(([pattern]) => /\.md$/i.test(pattern)).map(([, viewType]) => viewType);
  if (associated.length > 0) return associated.some((v) => v === MDZIP_MARKDOWN_VIEW_TYPE || needsFileOnDisk(v));
  return vscode.extensions.all.some((e) => {
    const editors: unknown = e.packageJSON?.contributes?.customEditors;
    return Array.isArray(editors) && editors.some((c) => needsFileOnDisk(c?.viewType) && c.priority !== 'option');
  });
}

function warnAndOfferChoice(message: string): void {
  void vscode.window.showWarningMessage(message, 'Choose Editor...')
    .then((choice) => choice && vscode.commands.executeCommand(CHOOSE_EDITOR_COMMAND));
}

/**
 * Opens a document of an archive in the editor mdzip.openDocumentsIn names.
 * VS Code's text editor stands in for one that is not installed or can't open
 * files inside an archive.
 */
export async function openEntryInVscodeEditor(archive: vscode.Uri, path: string, options?: vscode.TextDocumentShowOptions): Promise<void> {
  const uri = archiveEntryUri(archive, path);
  const openWith = (viewType: string): Thenable<unknown> => vscode.commands.executeCommand('vscode.openWith', uri, viewType, options);
  const viewType = documentEditor();
  if (viewType === TEXT_EDITOR) {
    await openWith(TEXT_EDITOR);
    return;
  }
  if (viewType === 'vscode') {
    if (defaultEditorUnsuitable()) await openWith(TEXT_EDITOR);
    else await vscode.commands.executeCommand('vscode.open', uri, options);
    return;
  }
  const editor = installedMarkdownEditors().find((e) => e.viewType === viewType);
  if (!editor) {
    await openWith(TEXT_EDITOR);
    warnAndOfferChoice(needsFileOnDisk(viewType)
      ? `The Markdown editor "${viewType}" can't open files inside an archive, so the document opened in the text editor.`
      : `The Markdown editor "${viewType}" in the mdzip.openDocumentsIn setting isn't installed or is disabled, so the document opened in the text editor.`);
    return;
  }
  await openWith(viewType);
  void warnIfNotTextDocument(uri, editor);
}

const checkedEditors = new Set<string>();

/**
 * An editor built on VS Code's text documents saves into the archive. One that
 * isn't may be reading and writing the disk itself, which its manifest doesn't
 * say, so warn (once per editor) when no text document turns up for the file.
 */
async function warnIfNotTextDocument(uri: vscode.Uri, editor: MarkdownEditor): Promise<void> {
  if (checkedEditors.has(editor.viewType)) return;
  checkedEditors.add(editor.viewType);
  const key = uri.toString();
  // The editor's extension may still be starting.
  for (let waited = 0; waited < 10_000; waited += 250) {
    if (vscode.workspace.textDocuments.some((d) => d.uri.toString() === key)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const open = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
    .some((t) => t.input instanceof vscode.TabInputCustom && t.input.uri.toString() === key);
  if (!open) {
    checkedEditors.delete(editor.viewType);
    return;
  }
  warnAndOfferChoice(`${editor.name} (${editor.extension}) doesn't use VS Code's text documents, so it may not show or save files inside an archive. Check the document before saving.`);
}

/** MDZip: Choose Editor for Archive Documents, also linked from the setting's description. */
async function chooseDocumentEditor(): Promise<void> {
  type Item = vscode.QuickPickItem & { value?: string };
  const current = documentEditor();
  const item = (value: string, label: string, detail: string): Item =>
    ({ value, label, detail, description: value === current ? 'current' : undefined });
  const items: Item[] = [
    item('mdzip', 'MDZip Editor', "The archive's MDZip editor tab"),
    item('vscode', 'VS Code Default', 'The editor VS Code uses for .md files'),
    item(TEXT_EDITOR, 'Text Editor', "VS Code's text editor"),
    { label: 'Installed Markdown editors', kind: vscode.QuickPickItemKind.Separator },
    ...installedMarkdownEditors().map((e) => item(e.viewType, e.name, e.extension)),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: "Open an Archive's Documents In",
    placeHolder: 'Select the editor for Markdown documents inside .mdz files',
    matchOnDetail: true,
  });
  if (!picked?.value) return;
  const config = vscode.workspace.getConfiguration('mdzip');
  // A workspace value would hide a user one, so change the one in effect.
  const target = config.inspect('openDocumentsIn')?.workspaceValue === undefined
    ? vscode.ConfigurationTarget.Global
    : vscode.ConfigurationTarget.Workspace;
  await config.update('openDocumentsIn', picked.value, target);
}

export function registerDocumentEditorPicker(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand(CHOOSE_EDITOR_COMMAND, chooseDocumentEditor));
}
