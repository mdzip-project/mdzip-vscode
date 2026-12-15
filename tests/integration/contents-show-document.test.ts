import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');

// A click on a document in the MDZip Contents view shows it in the archive's
// own MDZip editor (one tab per archive, as in Obsidian), and the editor
// reports the document it shows so the view can select it.

interface MdzipTestApi {
  currentEntry(uri: vscode.Uri): string | undefined;
}

async function waitFor<T>(read: () => T, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    value = read();
  }
  return value;
}

function mdzTabs(archive: vscode.Uri): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => {
    const uri = (tab.input as { uri?: vscode.Uri } | undefined)?.uri;
    return uri?.toString() === archive.toString() || uri?.scheme === 'mdzip-entry';
  });
}

function mdzipTabsFor(archive: vscode.Uri): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) =>
    tab.input instanceof vscode.TabInputCustom && tab.input.uri.toString() === archive.toString());
}

suite('MDZip Contents: show a document in the archive\'s editor', () => {
  let tmpDir: string;
  let api: MdzipTestApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<MdzipTestApi>('mdzip-project.mdzip-vscode');
    assert.ok(ext, 'Extension not found');
    api = ext.isActive ? ext.exports : await ext.activate();
  });

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdzip-contents-show-'));
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('opens the archive once, switches documents in it, and reports the one shown', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'project' }));
    zip.file('index.md', '# Index\n\n[Two](chapters/two.md)\n');
    zip.file('chapters/two.md', '# Two\n');
    const archive = vscode.Uri.file(path.join(tmpDir, 'show.mdz'));
    fs.writeFileSync(archive.fsPath, await zip.generateAsync({ type: 'nodebuffer' }));

    // Not open yet: opens the archive, then shows the document once it has loaded.
    await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'chapters/two.md');
    assert.strictEqual(await waitFor(() => api.currentEntry(archive), (p) => p === 'chapters/two.md'), 'chapters/two.md');

    // Open: the same tab switches to the entry point.
    await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'index.md');
    assert.strictEqual(await waitFor(() => api.currentEntry(archive), (p) => p === 'index.md'), 'index.md');
    // manifest.json shows in the same tab too (the editor's manifest form).
    await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'manifest.json');
    assert.strictEqual(await waitFor(() => api.currentEntry(archive), (p) => p === 'manifest.json'), 'manifest.json');
    assert.strictEqual(mdzTabs(archive).length, 1, 'one tab for the archive, no separate entry tab');
  });

  test('with mdzip.openDocumentsIn set to vscode, a document opens in VS Code\'s editor', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'project' }));
    zip.file('index.md', '# Index\n');
    zip.file('chapters/two.md', '# Two\n');
    const archive = vscode.Uri.file(path.join(tmpDir, 'vscode.mdz'));
    fs.writeFileSync(archive.fsPath, await zip.generateAsync({ type: 'nodebuffer' }));
    const config = vscode.workspace.getConfiguration('mdzip');
    await config.update('openDocumentsIn', 'vscode', vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'chapters/two.md');
      const editor = await waitFor(() => vscode.window.activeTextEditor, (e) => e?.document.uri.scheme === 'mdzip-entry');
      assert.ok(editor, 'a text editor opened');
      assert.ok(editor.document.uri.path.endsWith('/vscode.mdz/chapters/two.md'), editor.document.uri.toString());
      assert.strictEqual(editor.document.getText(), '# Two\n');
      const archiveTabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
        .filter((tab) => (tab.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === archive.toString());
      assert.strictEqual(archiveTabs.length, 0, 'no MDZip editor tab for the archive');
    } finally {
      await config.update('openDocumentsIn', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('with mdzip.openDocumentsIn set to vscode, an .mdz opened like the Explorer does shows its entry point in VS Code\'s editor', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'chapters/start.md', mode: 'project' }));
    zip.file('chapters/start.md', '# Start\n');
    zip.file('other.md', '# Other\n');
    const archive = vscode.Uri.file(path.join(tmpDir, 'explorer.mdz'));
    fs.writeFileSync(archive.fsPath, await zip.generateAsync({ type: 'nodebuffer' }));
    const config = vscode.workspace.getConfiguration('mdzip');
    await config.update('openDocumentsIn', 'vscode', vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('vscode.open', archive);
      const editor = await waitFor(() => vscode.window.activeTextEditor, (e) => e?.document.uri.scheme === 'mdzip-entry');
      assert.ok(editor, 'the entry point opened in a text editor');
      assert.ok(editor.document.uri.path.endsWith('/explorer.mdz/chapters/start.md'), editor.document.uri.toString());
      assert.strictEqual(mdzipTabsFor(archive).length, 0, 'no MDZip editor tab');

      // manifest.json still shows in the MDZip editor's form.
      await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'manifest.json');
      assert.strictEqual(await waitFor(() => api.currentEntry(archive), (p) => p === 'manifest.json'), 'manifest.json');
      assert.strictEqual(mdzipTabsFor(archive).length, 1, 'the MDZip editor opened for manifest.json');
    } finally {
      await config.update('openDocumentsIn', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('with mdzip.openDocumentsIn set to an installed editor\'s id, a document opens in it; an unknown id falls back to text', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'project' }));
    zip.file('index.md', '# Index\n');
    zip.file('two.md', '# Two\n');
    const archive = vscode.Uri.file(path.join(tmpDir, 'chosen.mdz'));
    fs.writeFileSync(archive.fsPath, await zip.generateAsync({ type: 'nodebuffer' }));
    const config = vscode.workspace.getConfiguration('mdzip');
    // VS Code's own preview is a custom editor every install has.
    await config.update('openDocumentsIn', 'vscode.markdown.preview.editor', vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'index.md');
      const input = await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input, (i) => i instanceof vscode.TabInputCustom);
      assert.ok(input instanceof vscode.TabInputCustom);
      assert.strictEqual(input.viewType, 'vscode.markdown.preview.editor');
      assert.ok(input.uri.path.endsWith('/chosen.mdz/index.md'), input.uri.toString());

      await config.update('openDocumentsIn', 'nobody.editor', vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'two.md');
      const editor = await waitFor(() => vscode.window.activeTextEditor, (e) => e?.document.uri.path.endsWith('/two.md') === true);
      assert.ok(editor, 'the text editor opened');
    } finally {
      await config.update('openDocumentsIn', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test('with .md associated with MDZip\'s Markdown editor, vscode still opens the text editor', async () => {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'project' }));
    zip.file('index.md', '# Index\n');
    const archive = vscode.Uri.file(path.join(tmpDir, 'assoc.mdz'));
    fs.writeFileSync(archive.fsPath, await zip.generateAsync({ type: 'nodebuffer' }));
    const config = vscode.workspace.getConfiguration('mdzip');
    const workbench = vscode.workspace.getConfiguration('workbench');
    await config.update('openDocumentsIn', 'vscode', vscode.ConfigurationTarget.Global);
    await workbench.update('editorAssociations', { '*.md': 'mdzip.mdEditor' }, vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('mdzip.contents.showDocument', archive, 'index.md');
      const editor = await waitFor(() => vscode.window.activeTextEditor, (e) => e?.document.uri.scheme === 'mdzip-entry');
      assert.ok(editor, 'a text editor opened, not the MDZip Markdown editor');
      assert.ok(editor.document.uri.path.endsWith('/assoc.mdz/index.md'), editor.document.uri.toString());
    } finally {
      await config.update('openDocumentsIn', undefined, vscode.ConfigurationTarget.Global);
      await workbench.update('editorAssociations', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
