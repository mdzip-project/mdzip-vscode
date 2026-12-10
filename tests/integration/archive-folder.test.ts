import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';

// An .mdz as a folder (MDZip: Open Archive as Folder, #7): the Explorer's file
// operations go through the mdzip-entry file system and patch the archive.

const FIXTURE = path.resolve(__dirname, '../../tests/integration/fixture/archive-entries.mdz');
// @mdzip/core-js is ESM-only; keep TypeScript from rewriting import() to require().
const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;

async function openArchive(archivePath: string): Promise<any> {
  const corePath = path.resolve(__dirname, '../../node_modules/@mdzip/core-js/dist/index.js');
  const { MdzArchiveCore } = await importEsm(pathToFileURL(corePath).href);
  return MdzArchiveCore.open(new Uint8Array(fs.readFileSync(archivePath)));
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

suite('MDZip archive opened as a folder', () => {
  let tmpDir: string;
  let archivePath: string;
  let archiveUri: vscode.Uri;
  let root: vscode.Uri;
  const at = (entryPath: string): vscode.Uri => root.with({ path: `${root.path}/${entryPath}` });

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension('mdzip-project.mdzip-vscode');
    assert.ok(ext, 'Extension not found');
    if (!ext.isActive) await ext.activate();
  });

  setup(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdzip-folder-'));
    archivePath = path.join(tmpDir, 'books.mdz');
    fs.copyFileSync(FIXTURE, archivePath);
    archiveUri = vscode.Uri.file(archivePath);
    // The extension makes entry URIs (they carry an id it registers for the archive), so get
    // one by opening an entry. Adding the folder to the workspace isn't tested here: in this
    // single-folder test window, VS Code restarts extensions to make it a workspace.
    await vscode.commands.executeCommand('mdzip.openArchiveEntry', archiveUri, 'index.md');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined;
    assert.ok(input?.uri, 'no tab opened');
    root = input.uri.with({ path: '/books.mdz' });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('lists the archive as a folder tree', async () => {
    const top = new Map(await vscode.workspace.fs.readDirectory(root));
    assert.strictEqual(top.get('index.md'), vscode.FileType.File);
    assert.strictEqual(top.get('files'), vscode.FileType.Directory);
    assert.strictEqual(top.get('diagrams'), vscode.FileType.Directory);
    const files = await vscode.workspace.fs.readDirectory(at('files'));
    assert.deepStrictEqual(files, [['settings.json', vscode.FileType.File]]);
  });

  test('a new empty folder shows until a file goes in, then is stored in the archive', async () => {
    await vscode.workspace.fs.createDirectory(at('chapters'));
    assert.strictEqual((await vscode.workspace.fs.stat(at('chapters'))).type, vscode.FileType.Directory);
    assert.ok(new Map(await vscode.workspace.fs.readDirectory(root)).has('chapters'));
    await vscode.workspace.fs.writeFile(at('chapters/one.md'), text('# One\n'));
    const archive = await openArchive(archivePath);
    assert.strictEqual(await archive.readText('chapters/one.md'), '# One\n');
  });

  test('deleting a file and a folder removes them from the archive', async () => {
    await vscode.workspace.fs.delete(at('files/settings.json'));
    await vscode.workspace.fs.delete(at('diagrams'), { recursive: true });
    const paths: string[] = (await openArchive(archivePath)).listPaths();
    assert.deepStrictEqual(paths.sort(), ['index.md', 'manifest.json']);
  });

  test('manifest.json cannot be deleted or moved', async () => {
    await assert.rejects(Promise.resolve(vscode.workspace.fs.delete(at('manifest.json'))), /describes the archive/);
    await assert.rejects(Promise.resolve(vscode.workspace.fs.rename(at('manifest.json'), at('files/manifest.json'))), /must stay at the root/);
  });

  test('renaming a folder moves every file in it, keeping the bytes', async () => {
    const before = await (await openArchive(archivePath)).readBytes('diagrams/linked.svg');
    await vscode.workspace.fs.rename(at('diagrams'), at('images/diagrams'));
    const archive = await openArchive(archivePath);
    assert.strictEqual(archive.hasEntry('diagrams/linked.svg'), false);
    assert.deepStrictEqual(Buffer.from(await archive.readBytes('images/diagrams/linked.svg')), Buffer.from(before));
  });

  test('renaming the entry point updates manifest.json', async () => {
    await vscode.workspace.fs.rename(at('index.md'), at('start.md'));
    const archive = await openArchive(archivePath);
    assert.strictEqual((await archive.readManifest()).entryPoint, 'start.md');
    assert.strictEqual(await archive.resolveEntryPoint(), 'start.md');
    assert.strictEqual((await archive.readManifest()).title, 'Entries', 'the other manifest fields are kept');
  });

  test('deleting the entry point is refused with a readable message', async () => {
    await assert.rejects(Promise.resolve(vscode.workspace.fs.delete(at('index.md'))), (error: Error) => !/ERR_/.test(error.message));
    assert.ok((await openArchive(archivePath)).hasEntry('index.md'));
  });

  test('renaming onto an existing file needs overwrite', async () => {
    await vscode.workspace.fs.writeFile(at('files/other.json'), text('{}\n'));
    await assert.rejects(Promise.resolve(vscode.workspace.fs.rename(at('files/other.json'), at('files/settings.json'))));
    await vscode.workspace.fs.rename(at('files/other.json'), at('files/settings.json'), { overwrite: true });
    const archive = await openArchive(archivePath);
    assert.strictEqual(await archive.readText('files/settings.json'), '{}\n');
    assert.strictEqual(archive.hasEntry('files/other.json'), false);
  });

  test('several quick writes all land', async () => {
    await Promise.all([1, 2, 3, 4, 5].map((n) => vscode.workspace.fs.writeFile(at(`notes/${n}.md`), text(`# ${n}\n`))));
    const archive = await openArchive(archivePath);
    for (const n of [1, 2, 3, 4, 5]) assert.strictEqual(await archive.readText(`notes/${n}.md`), `# ${n}\n`);
  });
});
