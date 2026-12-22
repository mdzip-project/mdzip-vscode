'use strict';
// Tests for MDZip: Download Web Images... (webImages.ts, webImageText.ts):
// the offer, the write into the .mdz, the failure list and Undo. Runs in Node
// with a mocked vscode API and a fake fetcher (no network).
// Built by: npm run bundle:test-web-images

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');

global.__vscodeMockFiles = new Map();
global.__vscodeMockExecutedCommands = global.__vscodeMockExecutedCommands ?? [];
global.__vscodeMockRegisteredCommands = global.__vscodeMockRegisteredCommands ?? new Map();

const vscode = require('./vscode-mock.cjs');
const { offerWebImageDownload, webImageChoiceItems, webImageChoiceFrom } = require('../dist/test/webImages.cjs');
const text = require('../dist/test/webImageText.cjs');

const ARCHIVE = '/work/doc.mdz';
const archiveUri = vscode.Uri.file(ARCHIVE);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const MANIFEST = { spec: { name: 'mdzip', version: '1.2.0' }, title: 'Doc', entryPoint: 'index.md', mode: 'document' };

async function seed(markdown) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(MANIFEST));
  zip.file('index.md', markdown);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  global.__vscodeMockFiles.set(ARCHIVE, bytes);
  global.__vscodeMockTouch(ARCHIVE);
  return bytes;
}

async function entry(name) {
  return (await JSZip.loadAsync(global.__vscodeMockFiles.get(ARCHIVE))).file(name)?.async('string');
}

const fetched = [];
async function fetcher(url) {
  fetched.push(url);
  return url.endsWith('missing.png') ? { ok: false, reason: 'not-found', status: 404 } : { ok: true, bytes: PNG };
}

/** Answers the offer's picker with the items whose keys are given. */
function pick(...keys) {
  return ({ items }) => items.filter((item) => keys.includes(item.key));
}

const prompts = (kind) => global.__vscodeMockPrompts.filter((prompt) => prompt.kind === kind);

beforeEach(() => {
  global.__vscodeMockPrompts = [];
  global.__vscodeMockAnswers = [];
  fetched.length = 0;
});

test('says there is nothing to download, and contacts nothing', async () => {
  await seed('# Doc\n\n![local](images/a.png)\n\n![badge](https://img.shields.io/badge/x-y-green)\n');
  await offerWebImageDownload(archiveUri, { fetcher });
  assert.equal(fetched.length, 0);
  assert.equal(prompts('quickPick').length, 0);
  assert.match(prompts('info')[0].message, /no images from the web to download \(status badges stay links\)/);
});

test('quiet: says nothing when there is nothing to download', async () => {
  await seed('# Doc\n');
  await offerWebImageDownload(archiveUri, { fetcher, quiet: true });
  assert.equal(global.__vscodeMockPrompts.length, 0);
});

test('downloads nothing when the offer is dismissed or unticked', async () => {
  const before = await seed('# Doc\n\n![a](https://e.example/a.png)\n');
  global.__vscodeMockAnswers.push(undefined);
  await offerWebImageDownload(archiveUri, { fetcher });
  global.__vscodeMockAnswers.push(pick('recordWebImageSources'));
  await offerWebImageDownload(archiveUri, { fetcher });
  assert.equal(fetched.length, 0);
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), before);
});

test('the offer has the download and a "Note where each one came from" line, both ticked', async () => {
  await seed('# Doc\n\n![a](https://e.example/a.png)\n\n![b](https://e.example/b.png)\n\n![badge](https://img.shields.io/badge/x-y-green)\n');
  global.__vscodeMockAnswers.push(undefined);
  await offerWebImageDownload(archiveUri, { fetcher });
  const [offer] = prompts('quickPick');
  assert.equal(offer.canPickMany, true);
  assert.deepEqual(offer.items.map((item) => [item.key, item.picked]), [['downloadWebImages', true], ['recordWebImageSources', true]]);
  assert.match(offer.items[0].label, /Download its 2 images from the web into the file/);
  assert.match(offer.items[0].detail, /Only copy images you're allowed to share\. 1 status badge stays a link/);
  assert.equal(offer.items[1].label, '$(note) Note where each one came from');
});

test('copies the images in, notes their sources, lists what failed, and Undo puts it back', async () => {
  const before = await seed('# Doc\n\n![a](https://e.example/a.png)\n\n![gone](https://e.example/missing.png)\n');
  global.__vscodeMockAnswers.push(pick('downloadWebImages', 'recordWebImageSources'));
  global.__vscodeMockAnswers.push(undefined); // The result dialog: closed, not Undo.
  await offerWebImageDownload(archiveUri, { fetcher });

  assert.deepEqual(fetched.sort(), ['https://e.example/a.png', 'https://e.example/missing.png']);
  const markdown = await entry('index.md');
  assert.doesNotMatch(markdown, /https:\/\/e\.example\/a\.png/);
  assert.match(markdown, /\]\(images\/[^)]+\.png\)/);
  assert.match(markdown, /https:\/\/e\.example\/missing\.png/, 'a failed image keeps its link');
  const manifest = JSON.parse(await entry('manifest.json'));
  assert.deepEqual(Object.values(manifest.assetSources).map((source) => source.url), ['https://e.example/a.png']);

  const [result] = prompts('warning');
  assert.equal(result.message, "Added 1 image to the file. 1 couldn't be added and still loads from the web:");
  assert.equal(result.rest[0].modal, true);
  assert.equal(result.rest[0].detail, '• e.example/missing.png: not found (404)');
  assert.deepEqual(result.rest.slice(1), ['Undo']);

  // Again, this time choosing Undo: the file goes back to how it was.
  global.__vscodeMockFiles.set(ARCHIVE, before);
  global.__vscodeMockAnswers.push(pick('downloadWebImages', 'recordWebImageSources'), 'Undo');
  await offerWebImageDownload(archiveUri, { fetcher });
  assert.deepEqual(global.__vscodeMockFiles.get(ARCHIVE), before);
  assert.match(prompts('info').at(-1).message, /^Undid the image download\./);
});

test('without "Note where each one came from", records no sources', async () => {
  await seed('# Doc\n\n![a](https://e.example/a.png)\n');
  global.__vscodeMockAnswers.push(pick('downloadWebImages'));
  await offerWebImageDownload(archiveUri, { fetcher });
  const manifest = JSON.parse(await entry('manifest.json'));
  assert.equal(manifest.assetSources, undefined);
  assert.match(prompts('info').at(-1).message, /^doc\.mdz: Added 1 image to the file\.$/);
  // The choice is kept for the next offer in this window.
  assert.equal(webImageChoiceItems(1, 0)[1].picked, false);
  webImageChoiceFrom(new Set(['downloadWebImages', 'recordWebImageSources']));
  assert.equal(webImageChoiceItems(1, 0)[1].picked, true);
});

test("doesn't write when the file changed during the download", async () => {
  await seed('# Doc\n\n![a](https://e.example/a.png)\n');
  const changed = new Uint8Array([1, 2, 3]);
  global.__vscodeMockAnswers.push(pick('downloadWebImages', 'recordWebImageSources'));
  await offerWebImageDownload(archiveUri, {
    fetcher: async (url) => {
      global.__vscodeMockFiles.set(ARCHIVE, changed);
      return fetcher(url);
    },
  });
  assert.equal(global.__vscodeMockFiles.get(ARCHIVE), changed);
  assert.match(prompts('warning').at(-1).message, /changed while its images downloaded/);
});

test('text: summaries and reasons as Studio words them', () => {
  assert.equal(text.imageCount(1), '1 image');
  assert.equal(text.imageCount(3), '3 images');
  assert.equal(text.webImageResultSummary({ added: [], failed: [] }), 'There were no images to download.');
  assert.equal(text.webImageResultSummary({ added: [{}, {}], failed: [] }), 'Added 2 images to the file.');
  assert.equal(
    text.webImageResultSummary({ added: [], failed: [{}, {}] }),
    "No images were added. They couldn't be added and still load from the web:"
  );
  assert.equal(text.webImageFailureText('refused', 429), 'the website said too many requests (429); try again later');
  assert.equal(text.webImageFailureText('local-address'), 'on this computer or your local network');
  assert.equal(text.shortImageUrl('https://cdn.example/a/b.png?x=1'), 'cdn.example/a/b.png');
  const many = Array.from({ length: 4 }, (_, i) => ({ url: `https://e.example/${i}.png`, reason: 'timeout' }));
  assert.deepEqual(text.webImageFailureLines(many, 2), ['e.example/0.png: took too long', 'e.example/1.png: took too long', '…and 2 more']);
});
