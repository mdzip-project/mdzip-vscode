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
});
