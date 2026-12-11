import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');

// A Markdown document opened from inside an archive (mdzip-entry:, the MDZip
// Contents view) in the MDZip Markdown editor gets its relative images from the
// archive (#37 follow-up: pictures showed as broken).

interface MdzipTestApi {
  hasDocument(uri: vscode.Uri): boolean;
  documentImagePaths(uri: vscode.Uri): Promise<string[] | undefined>;
}

async function waitFor<T>(read: () => T | Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    value = await read();
  }
  return value;
}

suite('Images of a document inside an archive', () => {
  let tmpDir: string;
  let api: MdzipTestApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<MdzipTestApi>('mdzip-project.mdzip-vscode');
    assert.ok(ext, 'Extension not found');
    api = ext.isActive ? ext.exports : await ext.activate();
  });

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdzip-entry-images-'));
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('Markdown and <img> references resolve to the archive\'s entries', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'document' }));
    zip.file('index.md', '# T\n\n![a](images/a.png)\n\n<table><tr><td><img src="covers/b%20c.jpg" width="110"></td></tr></table>\n');
    zip.file('images/a.png', png);
    zip.file('covers/b c.jpg', png);
    const archivePath = path.join(tmpDir, 'pics.mdz');
    fs.writeFileSync(archivePath, await zip.generateAsync({ type: 'nodebuffer' }));

    await vscode.commands.executeCommand('mdzip.openArchiveEntry', vscode.Uri.file(archivePath), 'index.md');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined;
    assert.ok(input?.uri, 'no tab opened');
    const entry = input.uri;
    assert.strictEqual(entry.scheme, 'mdzip-entry');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('vscode.openWith', entry, 'mdzip.mdEditor');
    await waitFor(() => api.hasDocument(entry), (v) => v);
    assert.ok(api.hasDocument(entry), 'the Markdown editor did not open the entry');
    assert.deepStrictEqual(await api.documentImagePaths(entry), ['covers/b c.jpg', 'images/a.png']);
  });
});
