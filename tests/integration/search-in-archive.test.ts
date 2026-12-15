import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('jszip');

// Search in This Archive (MDZip Contents title bar, an .mdz's Explorer menu)
// searches one archive's Markdown documents, wherever the archive is, and
// shows the matches in the MDZip Search view.

interface ArchiveSearchSnapshot {
  message: string | undefined;
  archives: Array<{ archive: string; documents: Array<{ path: string; matches: number }> }>;
}

interface MdzipTestApi {
  archiveSearchResults(): ArchiveSearchSnapshot | undefined;
}

async function writeArchive(file: string, files: Record<string, string>): Promise<vscode.Uri> {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'T', entryPoint: 'index.md', mode: 'project' }));
  for (const [name, text] of Object.entries(files)) zip.file(name, text);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return vscode.Uri.file(file);
}

suite('Search in This Archive', () => {
  let tmpDir: string;
  let api: MdzipTestApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<MdzipTestApi>('mdzip-project.mdzip-vscode');
    assert.ok(ext, 'Extension not found');
    api = ext.isActive ? ext.exports : await ext.activate();
  });

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdzip-search-archive-'));
  });

  teardown(async () => {
    await vscode.commands.executeCommand('mdzip.clearArchiveSearch');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('searches only the archive it was run on, every document in it', async () => {
    const a = await writeArchive(path.join(tmpDir, 'a.mdz'), {
      'index.md': '# Index\n\nA needle here.\n\nAnother needle.\n',
      'notes/n.md': '# Notes\n\nneedle\n',
      'notes/data.txt': 'needle in a text file, not a document\n',
    });
    const b = await writeArchive(path.join(tmpDir, 'b.mdz'), { 'index.md': '# B\n\nneedle\n' });

    // From the Explorer: the archive's URI.
    await vscode.commands.executeCommand('mdzip.searchArchive', a, { query: 'needle' });
    let snapshot = api.archiveSearchResults();
    assert.ok(snapshot, 'search view registered');
    assert.deepStrictEqual(snapshot.archives, [{
      archive: a.fsPath,
      documents: [{ path: 'index.md', matches: 2 }, { path: 'notes/n.md', matches: 1 }],
    }]);
    assert.strictEqual(snapshot.message, '3 results in a.mdz');

    // From the MDZip Contents view: an item carrying its archive.
    await vscode.commands.executeCommand('mdzip.searchArchive', { archiveUri: b }, { query: 'NEEDLE', caseSensitive: true });
    snapshot = api.archiveSearchResults();
    assert.deepStrictEqual(snapshot?.archives, []);
    assert.strictEqual(snapshot?.message, '0 results in b.mdz');

    // Search Again keeps it to the same archive.
    await vscode.commands.executeCommand('mdzip.searchArchive', { archiveUri: b }, { query: 'needle' });
    await vscode.commands.executeCommand('mdzip.refreshArchiveSearch');
    snapshot = api.archiveSearchResults();
    assert.deepStrictEqual(snapshot?.archives.map((x) => x.archive), [b.fsPath]);
  });

  test('with no archive given, uses the archive open in the MDZip editor', async () => {
    const a = await writeArchive(path.join(tmpDir, 'open.mdz'), { 'index.md': '# Open\n\nneedle\n' });
    await vscode.commands.executeCommand('vscode.openWith', a, 'mdzip.mdzEditor');
    await vscode.commands.executeCommand('mdzip.searchArchive', undefined, { query: 'needle' });
    const snapshot = api.archiveSearchResults();
    assert.deepStrictEqual(snapshot?.archives.map((x) => x.archive), [a.fsPath]);
    assert.strictEqual(snapshot?.message, '1 result in open.mdz');
  });
});
