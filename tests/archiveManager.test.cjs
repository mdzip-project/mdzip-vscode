'use strict';
// Tests for the archive manager in the MDZip Contents view (archiveManager.ts, mdzip-vscode#37).
// Runs in Node with a mocked vscode API. The bundle at dist/test/archiveManager.cjs
// is built by: npm run bundle:test-archive-manager

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');

global.__vscodeMockFiles = new Map();

const vscode = require('./vscode-mock.cjs');
const { ArchiveManager, folderOf, outermost } = require('../dist/test/archiveManager.cjs');

const ARCHIVE = '/work/book.mdz';
const archiveUri = vscode.Uri.file(ARCHIVE);

const MANIFEST = { spec: { name: 'mdzip', version: '1.2.0' }, title: 'Book', entryPoint: 'index.md', mode: 'project' };

async function seed(files, path = ARCHIVE) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) {
    if (name.endsWith('/')) zip.folder(name.slice(0, -1));
    else zip.file(name, content);
  }
  global.__vscodeMockFiles.set(path, await zip.generateAsync({ type: 'uint8array' }));
  global.__vscodeMockTouch(path);
}

async function read(path = ARCHIVE) {
  return JSZip.loadAsync(global.__vscodeMockFiles.get(path));
}

async function paths(path = ARCHIVE) {
  return Object.keys((await read(path)).files).sort();
}

async function text(entry, path = ARCHIVE) {
  return (await read(path)).file(entry)?.async('string');
}

async function manifest() {
  return JSON.parse(await text('manifest.json'));
}

const node = (path, kind) => ({ name: path.split('/').pop(), path, kind, children: [] });
const el = (path, kind = 'document') => ({ archiveUri, node: node(path, kind) });

let refreshed = 0;
let revealed = [];
const provider = { activeArchive: archiveUri, refresh: () => { refreshed += 1; } };
const manager = new ArchiveManager(provider, async (_archive, path) => { revealed.push(path); });

const answer = (...values) => { global.__vscodeMockAnswers = values; };
const prompts = (kind) => (global.__vscodeMockPrompts ?? []).filter((p) => p.kind === kind);

beforeEach(async () => {
  global.__vscodeMockPrompts = [];
  global.__vscodeMockAnswers = [];
  global.__vscodeMockStatusMessages = [];
  global.__vscodeMockExecutedCommands.length = 0;
  global.__vscodeMockReadOnlyFiles = new Set();
  refreshed = 0;
  revealed = [];
  await seed({
    'manifest.json': JSON.stringify(MANIFEST, null, 2),
    'index.md': '# Book\n\nSee [chapter one](chapters/one.md) and ![cover](images/cover.png).\n',
    'chapters/one.md': '# One\n\nBack to [the start](../index.md).\n',
    'chapters/two.md': '# Two\n',
    'images/cover.png': 'PNG',
    'notes/': '',
  });
});

// ── Helpers ────────────────────────────────────────────────────────────────

test('folderOf: a folder is itself, a file its parent, nothing the top', () => {
  assert.equal(folderOf(undefined), '');
  assert.equal(folderOf(el('chapters', 'folder')), 'chapters');
  assert.equal(folderOf(el('chapters/one.md')), 'chapters');
  assert.equal(folderOf(el('index.md')), '');
});

test('outermost drops items inside a selected folder', () => {
  const items = [el('chapters', 'folder'), el('chapters/one.md'), el('index.md')];
  assert.deepEqual(outermost(items).map((i) => i.node.path), ['chapters', 'index.md']);
});

// ── New document and folder ─────────────────────────────────────────────────

test('New Document adds a Markdown file with a heading in the folder clicked and opens it', async () => {
  answer('chapters/Three');
  await manager.newDocument(el('chapters', 'folder'));
  const box = prompts('inputBox')[0];
  assert.equal(box.value, 'chapters/Untitled.md');
  assert.deepEqual(box.valueSelection, ['chapters/'.length, 'chapters/Untitled'.length]);
  assert.equal(box.validateInput('chapters/one'), 'chapters/one.md is already in the archive.');
  assert.equal(await text('chapters/Three.md'), '# Three\n\n');
  // Opens the archive in the MDZip editor, which then shows the new document.
  const opened = global.__vscodeMockExecutedCommands.find(([c]) => c === 'vscode.openWith');
  assert.ok(opened, 'opens the new document');
  assert.match(opened[1].path, /\/book\.mdz$/);
  assert.deepEqual(revealed, ['chapters/Three.md']);
  assert.equal(refreshed, 1);
});

test('New Document from the title bar starts at the top; cancelling changes nothing', async () => {
  const before = global.__vscodeMockFiles.get(ARCHIVE);
  answer(undefined);
  await manager.newDocument(undefined);
  assert.equal(prompts('inputBox')[0].value, 'Untitled.md');
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), before);
});

test('New Folder adds an empty folder (a directory entry)', async () => {
  answer('drafts');
  await manager.newFolder(undefined);
  assert.ok((await paths()).includes('drafts/'));
  assert.equal(prompts('inputBox')[0].validateInput('notes'), 'The folder notes already exists.');
});

// ── Rename and move ─────────────────────────────────────────────────────────

test('Rename keeps the extension when left off and updates links to it', async () => {
  answer('chapters/first');
  await manager.rename(el('chapters/one.md'));
  const box = prompts('inputBox')[0];
  // The name without its extension is selected.
  assert.deepEqual(box.valueSelection, ['chapters/'.length, 'chapters/one'.length]);
  const all = await paths();
  assert.ok(all.includes('chapters/first.md'));
  assert.ok(!all.includes('chapters/one.md'));
  assert.match(await text('index.md'), /\(chapters\/first\.md\)/);
  assert.match(global.__vscodeMockStatusMessages[0], /Updated links in 1 document/);
});

test('Renaming the entry point updates manifest.json and keeps its other fields', async () => {
  answer('start');
  await manager.rename(el('index.md'));
  const m = await manifest();
  assert.equal(m.entryPoint, 'start.md');
  assert.equal(m.title, 'Book');
  assert.match(await text('chapters/one.md'), /\(\.\.\/start\.md\)/);
});

test('Move to... moves into the folder picked; a moved document\'s own links are rebased', async () => {
  answer((p) => p.items.find((i) => i.folder === 'notes'));
  await manager.moveTo(el('chapters/one.md'));
  const picks = prompts('quickPick')[0].items.map((i) => i.folder);
  assert.ok(!picks.includes('chapters'), 'not the folder it is in');
  assert.ok(picks.includes(''), 'the top of the archive');
  assert.ok((await paths()).includes('notes/one.md'));
  assert.match(await text('notes/one.md'), /\(\.\.\/index\.md\)/);
  assert.match(await text('index.md'), /\(notes\/one\.md\)/);
});

test('A folder can\'t be moved into itself; manifest.json can\'t be moved', async () => {
  answer((p) => p.items.find((i) => i.folder === ''));
  await manager.moveTo(el('chapters', 'folder'));
  assert.ok(!prompts('quickPick')[0].items.some((i) => i.folder === 'chapters'));

  global.__vscodeMockPrompts = [];
  await manager.moveTo(el('manifest.json', 'manifest'));
  assert.equal(prompts('quickPick').length, 0);
});

test('Dragging items onto a folder moves them; onto a file, into that file\'s folder', async () => {
  const dt = new vscode.DataTransfer();
  manager.handleDrag([el('chapters/two.md'), el('images/cover.png', 'image')], dt);
  await manager.handleDrop(el('notes/x.md'), dt); // a file in notes/: drop goes to notes
  const all = await paths();
  assert.ok(all.includes('notes/two.md'));
  assert.ok(all.includes('notes/cover.png'));
  assert.match(await text('index.md'), /\(notes\/cover\.png\)/);
});

test('Dropping an item on its own folder does nothing', async () => {
  const before = global.__vscodeMockFiles.get(ARCHIVE);
  const dt = new vscode.DataTransfer();
  manager.handleDrag([el('chapters/two.md')], dt);
  await manager.handleDrop(el('chapters', 'folder'), dt);
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), before);
});

// ── Add files ────────────────────────────────────────────────────────────────

test('Files dragged in from the Explorer are added to the folder dropped on', async () => {
  global.__vscodeMockFiles.set('/work/pic.png', new Uint8Array([1, 2, 3]));
  const dt = new vscode.DataTransfer();
  dt.set('text/uri-list', new vscode.DataTransferItem('file:///work/pic.png\r\n'));
  // The mock's Uri.parse keeps the path.
  await manager.handleDrop(el('images', 'folder'), dt);
  const bytes = await (await read()).file('images/pic.png').async('uint8array');
  assert.deepEqual([...bytes], [1, 2, 3]);
});

test('Adding a file that is already there asks first, and keeps it when refused', async () => {
  global.__vscodeMockFiles.set('/work/cover.png', new Uint8Array([9]));
  answer(undefined); // dismiss the Replace prompt
  await manager.addUris(archiveUri, 'images', [vscode.Uri.file('/work/cover.png')]);
  assert.match(prompts('warning')[0].message, /Replace 1 file already in book\.mdz/);
  assert.equal(await text('images/cover.png'), 'PNG');

  answer('Replace');
  await manager.addUris(archiveUri, 'images', [vscode.Uri.file('/work/cover.png')]);
  assert.deepEqual([...(await (await read()).file('images/cover.png').async('uint8array'))], [9]);
});

test('A file named manifest.json can\'t be added at the top', async () => {
  global.__vscodeMockFiles.set('/work/manifest.json', new Uint8Array([123, 125]));
  await manager.addUris(archiveUri, '', [vscode.Uri.file('/work/manifest.json')]);
  assert.match(prompts('error')[0].message, /replace the archive's own/);
  assert.equal((await manifest()).title, 'Book');
});

// ── Delete ───────────────────────────────────────────────────────────────────

test('Delete asks first, says which documents link to it, and removes it', async () => {
  answer('Delete');
  await manager.delete(el('chapters/one.md'));
  const warning = prompts('warning')[0];
  assert.equal(warning.message, 'Delete chapters/one.md from book.mdz?');
  assert.match(warning.rest[0].detail, /Linked from index\.md/);
  assert.ok(warning.rest[0].modal);
  assert.ok(!(await paths()).includes('chapters/one.md'));
});

test('Deleting a folder removes everything in it; cancelling keeps it', async () => {
  answer(undefined);
  await manager.delete(el('chapters', 'folder'));
  assert.ok((await paths()).includes('chapters/two.md'));

  answer('Delete');
  await manager.delete(el('chapters', 'folder'));
  assert.ok(!(await paths()).some((p) => p.startsWith('chapters/')));
});

test('Deleting a selection of several items deletes them all', async () => {
  answer('Delete');
  const selection = [el('chapters/two.md'), el('images/cover.png', 'image')];
  await manager.delete(selection[0], selection);
  assert.equal(prompts('warning')[0].message, 'Delete 2 items from book.mdz?');
  const all = await paths();
  assert.ok(!all.includes('chapters/two.md'));
  assert.ok(!all.includes('images/cover.png'));
});

test('The entry point can\'t be deleted', async () => {
  await manager.delete(el('index.md'));
  assert.match(prompts('error')[0].message, /index\.md is the entry point/);
  assert.ok((await paths()).includes('index.md'));
});

// ── Entry point, copy path, read-only ────────────────────────────────────────

test('Make Entry Point records the document in manifest.json', async () => {
  await manager.setEntryPoint(el('chapters/two.md'));
  assert.equal((await manifest()).entryPoint, 'chapters/two.md');
});

test('Copy Path copies the archive paths of the selection', async () => {
  const selection = [el('chapters/one.md'), el('images', 'folder')];
  await manager.copyPath(selection[1], selection);
  assert.equal(global.__vscodeMockClipboard, 'chapters/one.md\nimages');
});

test('A read-only archive isn\'t changed', async () => {
  global.__vscodeMockReadOnlyFiles.add(ARCHIVE);
  const before = global.__vscodeMockFiles.get(ARCHIVE);
  await manager.setEntryPoint(el('chapters/two.md'));
  assert.match(prompts('error')[0].message, /book\.mdz is read-only/);
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), before);
  assert.equal(refreshed, 0);
});

// ── Extract ──────────────────────────────────────────────────────────────────

test('Extract writes a folder\'s files under the folder picked, keeping the folder', async () => {
  answer([vscode.Uri.file('/out')], undefined);
  await manager.extract(el('chapters', 'folder'));
  assert.equal(new TextDecoder().decode(global.__vscodeMockFiles.get('/out/chapters/two.md')), '# Two\n');
  assert.ok(global.__vscodeMockFiles.has('/out/chapters/one.md'));
});

// ── README.md and AGENTS.md, Open Entry Point ───────────────────────────────

test('Add README.md adds it at the root and shows it in the MDZip editor', async () => {
  await manager.addSupportFile('README');
  assert.equal(await text('README.md'), '# README\n');
  assert.equal((await manifest()).entryPoint, 'index.md');
  assert.ok(global.__vscodeMockExecutedCommands.some(([c, uri]) => c === 'vscode.openWith' && uri.path === ARCHIVE));
  assert.deepEqual(revealed, ['README.md']);
  assert.equal(refreshed, 1);
});

test('Open AGENTS.md shows the one already there (any case) without changing the archive', async () => {
  await seed({ 'manifest.json': JSON.stringify(MANIFEST), 'index.md': '# Book\n', 'agents.md': '# mine\n' });
  const before = global.__vscodeMockFiles.get(ARCHIVE);
  await manager.addSupportFile('AGENTS');
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), before);
  assert.equal(await text('agents.md'), '# mine\n');
  assert.deepEqual(revealed, ['agents.md']);
  assert.equal(refreshed, 0);
});

test('Adding README.md to an archive without a manifest pins its entry point in a new one', async () => {
  await seed({ 'story.md': '# Story\n' });
  await manager.addSupportFile('README');
  assert.deepEqual(await paths(), ['README.md', 'manifest.json', 'story.md']);
  assert.equal((await manifest()).entryPoint, 'story.md');
});

test('Open Entry Point shows the entry point in the MDZip editor', async () => {
  await manager.openEntryPoint();
  assert.ok(global.__vscodeMockExecutedCommands.some(([c, uri]) => c === 'vscode.openWith' && uri.path === ARCHIVE));
  assert.deepEqual(revealed, ['index.md']);
});

test('Remove Unused Image removes an image no document uses, after asking', async () => {
  await seed({ 'manifest.json': JSON.stringify(MANIFEST), 'index.md': '# Book\n\n![c](images/cover.png)\n', 'images/cover.png': 'PNG', 'images/spare.png': 'PNG' });
  answer('Remove');
  await manager.removeUnused(el('images/spare.png', 'image'));
  assert.equal(prompts('warning')[0].rest[0].modal, true);
  assert.ok(!(await paths()).includes('images/spare.png'));
  assert.ok((await paths()).includes('images/cover.png'));
});

test('Remove Unused Image keeps an image a document uses by now', async () => {
  await seed({ 'manifest.json': JSON.stringify(MANIFEST), 'index.md': '# Book\n\n![c](images/cover.png)\n', 'images/cover.png': 'PNG' });
  answer('Remove');
  await manager.removeUnused(el('images/cover.png', 'image'));
  assert.ok((await paths()).includes('images/cover.png'));
  assert.match(prompts('error')[0].message, /images\/cover\.png is used by a document now/);
});
