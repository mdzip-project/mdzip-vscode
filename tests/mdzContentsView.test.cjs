'use strict';
// Tests for the MDZip Contents view (mdzContentsView.ts, mdzip-vscode#23).
// Runs in Node with a mocked vscode API — no Extension Development Host needed.
// The bundle at dist/test/mdzContentsView.cjs is built by: npm run bundle:test-contents-view

const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');

global.__vscodeMockFiles = new Map();

const vscode = require('./vscode-mock.cjs');
const {
  buildContentsTree,
  archiveOfTabInput,
  MdzContentsProvider,
  registerContentsView,
  CONTENTS_CONTEXT_KEY,
} = require('../dist/test/mdzContentsView.cjs');

// ── Helpers ────────────────────────────────────────────────────────────────

const entry = (path, extra = {}) => ({
  path,
  isMarkdown: /\.(md|markdown)$/i.test(path),
  isImage: /\.(png|jpe?g|gif|svg|webp)$/i.test(path),
  isDirectory: path.endsWith('/'),
  ...extra,
});

const names = (nodes) => nodes.map((n) => n.name);

async function archiveBytes(files) {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(files)) zip.file(path, text);
  return zip.generateAsync({ type: 'uint8array' });
}

async function seedArchive(path, files) {
  global.__vscodeMockFiles.set(path, await archiveBytes(files));
  global.__vscodeMockTouch(path);
}

const MDZ_EDITOR = 'mdzip.mdzEditor';
const editorTab = (path) => ({ input: new vscode.TabInputCustom(vscode.Uri.file(path), MDZ_EDITOR) });
const textTab = (uri) => ({ input: { uri } });

function setTabs(active, all) {
  global.__vscodeMockActiveTab = active;
  global.__vscodeMockAllTabs = all;
  global.__vscodeMockFireTabChange();
}

/** Resolves once the provider's onDidChangeTreeData fires. */
const nextChange = (provider) => new Promise((resolve) => {
  const sub = provider.onDidChangeTreeData(() => { sub.dispose(); resolve(); });
});

// ── buildContentsTree ──────────────────────────────────────────────────────

test('folders come first, then files, in natural order', () => {
  const tree = buildContentsTree(
    [entry('b.md'), entry('chapter10.md'), entry('chapter2.md'), entry('images/a.png'), entry('A.md')],
    null
  );
  assert.deepEqual(names(tree), ['images', 'A.md', 'b.md', 'chapter2.md', 'chapter10.md']);
  assert.equal(tree[0].kind, 'folder');
  assert.deepEqual(names(tree[0].children), ['a.png']);
  assert.equal(tree[0].children[0].path, 'images/a.png');
  assert.equal(tree[0].children[0].kind, 'image');
});

test('the entry point is pinned first and marked', () => {
  const tree = buildContentsTree([entry('appendix.md'), entry('assets/x.png'), entry('index.md')], 'index.md');
  assert.deepEqual(names(tree), ['index.md', 'assets', 'appendix.md']);
  assert.equal(tree[0].entryPoint, true);
  assert.equal(tree[2].entryPoint, undefined);
});

test('an entry point inside a folder is marked but not moved', () => {
  const tree = buildContentsTree([entry('docs/main.md'), entry('readme.md')], 'docs/main.md');
  assert.deepEqual(names(tree), ['docs', 'readme.md']);
  assert.equal(tree[0].children[0].entryPoint, true);
});

test('directory entries make (possibly empty) folders, nested folders are created once', () => {
  const tree = buildContentsTree([entry('empty/'), entry('a/b/c.txt'), entry('a/b/'), entry('a/d.txt')], null);
  assert.deepEqual(names(tree), ['a', 'empty']);
  assert.deepEqual(names(tree[0].children), ['b', 'd.txt']);
  assert.deepEqual(names(tree[0].children[0].children), ['c.txt']);
  assert.deepEqual(tree[1].children, []);
  assert.equal(tree[1].path, 'empty');
});

test('kinds: manifest, document, image, other file; sizes are kept', () => {
  const tree = buildContentsTree(
    [entry('manifest.json', { byteSize: 12 }), entry('doc.md'), entry('pic.png'), entry('data.pdf')],
    null
  );
  const kind = Object.fromEntries(tree.map((n) => [n.name, n.kind]));
  assert.deepEqual(kind, { 'data.pdf': 'file', 'doc.md': 'document', 'manifest.json': 'manifest', 'pic.png': 'image' });
  assert.equal(tree.find((n) => n.name === 'manifest.json').size, 12);
});

// ── archiveOfTabInput ──────────────────────────────────────────────────────

test('an MDZip editor tab shows its own archive', () => {
  const uri = vscode.Uri.file('/work/doc.mdz');
  assert.equal(archiveOfTabInput(new vscode.TabInputCustom(uri, MDZ_EDITOR)), uri);
});

test('a Markdown file in the MDZip editor, or any other file tab, is not an archive', () => {
  assert.equal(archiveOfTabInput(new vscode.TabInputCustom(vscode.Uri.file('/work/a.md'), 'mdzip.mdEditor')), undefined);
  assert.equal(archiveOfTabInput({ uri: vscode.Uri.file('/work/a.ts') }), undefined);
  assert.equal(archiveOfTabInput(undefined), undefined);
});

test('an mdzip-entry: tab (any editor) shows the archive it came from', async () => {
  // Build an entry URI the way the view does, so the archive id is known.
  await seedArchive('/work/entry.mdz', { 'index.md': '# Hi' });
  setTabs(editorTab('/work/entry.mdz'));
  const provider = new MdzContentsProvider();
  const [index] = await provider.getChildren();
  const entryUri = provider.getTreeItem(index).resourceUri;
  assert.equal(entryUri.scheme, 'mdzip-entry');
  assert.equal(archiveOfTabInput({ uri: entryUri }).toString(), vscode.Uri.file('/work/entry.mdz').toString());
  assert.equal(archiveOfTabInput(new vscode.TabInputCustom(entryUri, 'hediet.vscode-drawio')).path, '/work/entry.mdz');
  provider.dispose();
});

// ── MdzContentsProvider ────────────────────────────────────────────────────

test('lists the active archive, entry point first; a click shows a document in the archive\'s MDZip editor and opens any other file with vscode.open', async () => {
  await seedArchive('/work/doc.mdz', { 'index.md': '# Doc', 'images/cat.png': 'png', 'notes.md': 'n' });
  setTabs(editorTab('/work/doc.mdz'));
  const provider = new MdzContentsProvider();
  assert.equal(provider.activeArchive.path, '/work/doc.mdz');

  const roots = await provider.getChildren();
  assert.deepEqual(roots.map((e) => e.node.name), ['index.md', 'images', 'notes.md']);

  const indexItem = provider.getTreeItem(roots[0]);
  assert.equal(indexItem.label, 'index.md');
  assert.equal(indexItem.description, 'entry point');
  assert.equal(indexItem.collapsibleState, vscode.TreeItemCollapsibleState.None);
  assert.equal(indexItem.command.command, 'mdzip.contents.showDocument');
  assert.equal(indexItem.command.arguments[0].path, '/work/doc.mdz');
  assert.equal(indexItem.command.arguments[1], 'index.md');
  assert.equal(indexItem.resourceUri.scheme, 'mdzip-entry');
  assert.match(indexItem.resourceUri.path, /^\/doc\.mdz\/index\.md$/);

  const folderItem = provider.getTreeItem(roots[1]);
  assert.equal(folderItem.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
  assert.equal(folderItem.command, undefined);
  const children = await provider.getChildren(roots[1]);
  assert.deepEqual(children.map((e) => e.node.path), ['images/cat.png']);
  assert.match(provider.getTreeItem(children[0]).resourceUri.path, /^\/doc\.mdz\/images\/cat\.png$/);
  const imageItem = provider.getTreeItem(children[0]);
  assert.equal(imageItem.command.command, 'vscode.open');
  assert.equal(imageItem.command.arguments[0], imageItem.resourceUri);
  provider.dispose();
});

test('shows nothing when no archive tab is open', async () => {
  setTabs({ input: { uri: vscode.Uri.file('/work/a.ts') } });
  const provider = new MdzContentsProvider();
  assert.equal(provider.activeArchive, undefined);
  assert.deepEqual(await provider.getChildren(), []);
  provider.dispose();
});

test('follows the active tab, keeps the archive while its tab is open behind another file, then clears', async () => {
  await seedArchive('/work/one.mdz', { 'index.md': '1' });
  await seedArchive('/work/two.mdz', { 'index.md': '2', 'extra.md': 'x' });
  const one = editorTab('/work/one.mdz');
  setTabs(one);
  const provider = new MdzContentsProvider();
  const seen = [];
  provider.onDidChangeArchive((archive) => seen.push(archive?.path));

  const two = editorTab('/work/two.mdz');
  setTabs(two, [one, two]);
  assert.equal(provider.activeArchive.path, '/work/two.mdz');
  assert.deepEqual((await provider.getChildren()).map((e) => e.node.name), ['index.md', 'extra.md']);

  // A plain file in front, with two.mdz still open: keep showing it.
  const plain = textTab(vscode.Uri.file('/work/a.ts'));
  setTabs(plain, [one, two, plain]);
  assert.equal(provider.activeArchive.path, '/work/two.mdz');

  // two.mdz closed: nothing is shown.
  setTabs(plain, [one, plain]);
  assert.equal(provider.activeArchive, undefined);
  assert.deepEqual(seen, ['/work/two.mdz', undefined]);
  provider.dispose();
});

test('re-reads the archive when it changes on disk', async () => {
  global.__vscodeMockWatchers.length = 0;
  await seedArchive('/work/live.mdz', { 'index.md': 'a' });
  setTabs(editorTab('/work/live.mdz'));
  const provider = new MdzContentsProvider();
  assert.deepEqual((await provider.getChildren()).map((e) => e.node.name), ['index.md']);
  const watcher = global.__vscodeMockWatchers.find((w) => !w.disposed);
  assert.equal(watcher.pattern.pattern, 'live.mdz');
  assert.equal(watcher.pattern.base.path, '/work');

  await seedArchive('/work/live.mdz', { 'index.md': 'a', 'added.png': 'p' });
  const changed = nextChange(provider);
  global.__vscodeMockFireWatchers('change');
  await changed;
  assert.deepEqual((await provider.getChildren()).map((e) => e.node.name), ['index.md', 'added.png']);

  provider.dispose();
  assert.equal(watcher.disposed, true);
});

test('an unreadable archive shows a message instead of entries', async () => {
  global.__vscodeMockFiles.set('/work/broken.mdz', new TextEncoder().encode('not a zip'));
  setTabs(editorTab('/work/broken.mdz'));
  const messages = [];
  const provider = new MdzContentsProvider((m) => messages.push(m));
  assert.deepEqual(await provider.getChildren(), []);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Couldn't read this archive/);
  provider.dispose();
});

// ── registerContentsView ───────────────────────────────────────────────────

test('registers the view, sets the context key and names the archive', async () => {
  await seedArchive('/work/reg.mdz', { 'index.md': 'r' });
  global.__vscodeMockExecutedCommands.length = 0;
  global.__vscodeMockTreeViews = [];
  setTabs(editorTab('/work/reg.mdz'));
  const context = { subscriptions: [] };
  registerContentsView(context);

  const view = global.__vscodeMockTreeViews[0];
  assert.equal(view.id, 'mdzip.contents');
  assert.equal(view.description, 'reg.mdz');
  assert.deepEqual(global.__vscodeMockExecutedCommands.at(-1), ['setContext', CONTENTS_CONTEXT_KEY, true]);

  await vscode.commands.executeCommand('mdzip.contents.openArchive');
  const openWith = global.__vscodeMockExecutedCommands.find(([c]) => c === 'vscode.openWith');
  assert.equal(openWith[1].path, '/work/reg.mdz');
  assert.equal(openWith[2], MDZ_EDITOR);

  setTabs(textTab(vscode.Uri.file('/work/b.ts')), []);
  assert.equal(view.description, undefined);
  assert.deepEqual(global.__vscodeMockExecutedCommands.at(-1), ['setContext', CONTENTS_CONTEXT_KEY, false]);

  for (const d of context.subscriptions) d.dispose();
});

test('marks images no document uses as unused, and a click on manifest.json shows it in the MDZip editor', async () => {
  await seedArchive('/work/pics.mdz', {
    'manifest.json': JSON.stringify({ spec: { name: 'mdzip', version: '1.2.0' }, title: 'P', entryPoint: 'index.md', mode: 'project' }),
    'index.md': '# P\n\n[Other](other.md)\n',
    'other.md': '![used](images/used.png)\n',
    'images/used.png': 'png',
    'images/spare.png': 'png',
  });
  setTabs(editorTab('/work/pics.mdz'));
  const provider = new MdzContentsProvider();
  const marked = nextChange(provider);
  const roots = await provider.getChildren();
  await marked;
  const images = await provider.getChildren(roots.find((e) => e.node.path === 'images'));
  const item = (path) => provider.getTreeItem(images.find((e) => e.node.path === path));
  assert.equal(item('images/spare.png').description, 'unused');
  assert.equal(item('images/spare.png').contextValue, 'mdzipEntryUnused');
  // Used by a document other than the entry point: not unused.
  assert.equal(item('images/used.png').description, undefined);
  assert.equal(item('images/used.png').contextValue, 'mdzipEntryFile');

  const manifestItem = provider.getTreeItem(roots.find((e) => e.node.path === 'manifest.json'));
  assert.equal(manifestItem.contextValue, 'mdzipEntryManifest');
  assert.equal(manifestItem.command.command, 'mdzip.contents.showDocument');
  assert.equal(manifestItem.command.arguments[1], 'manifest.json');
  provider.dispose();
});
