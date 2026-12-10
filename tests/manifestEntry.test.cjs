'use strict';
// Saving manifest.json from VS Code's JSON editor (src/manifestEntry.ts): the
// checks run before writing, and the exact-bytes ZIP entry replace.
// The bundle at dist/test/manifestEntry.cjs is built by: npm run bundle:test-manifest-entry

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { checkManifestEntryText, replaceZipEntry, ZipUnsupportedError } = require('../dist/test/manifestEntry.cjs');

const FIXTURE = path.join(__dirname, 'integration', 'fixture', 'archive-entries.mdz');
const PATHS = ['diagrams/linked.svg', 'files/settings.json', 'index.md', 'manifest.json'];
const core = () => import('@mdzip/core-js');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const utf8 = (text) => new TextEncoder().encode(text);

const manifest = (fields) => JSON.stringify({ spec: { name: 'mdzip-spec', version: '1.2.0' }, entryPoint: 'index.md', ...fields }, null, 2);

// ── checkManifestEntryText ────────────────────────────────────────────────

test('text that is not a JSON object is refused', () => {
  assert.match(checkManifestEntryText('{ "title": "x", }', PATHS).error, /not valid JSON/);
  assert.match(checkManifestEntryText('[1, 2]', PATHS).error, /JSON object/);
  assert.match(checkManifestEntryText('', PATHS).error, /not valid JSON/);
});

test('a valid manifest with custom fields gets no warnings', () => {
  const result = checkManifestEntryText(manifest({ title: 'T', 'x-review': { owner: 'kim', due: 3 }, tags: ['a'] }), PATHS);
  assert.deepEqual(result, { warnings: [] });
});

test('a UTF-8 byte order mark is accepted', () => {
  assert.deepEqual(checkManifestEntryText(`﻿${manifest({})}`, PATHS), { warnings: [] });
});

test('an invalid spec.version is critical', () => {
  const result = checkManifestEntryText(manifest({ spec: { version: 'one' } }), PATHS);
  assert.match(result.critical, /spec\.version 'one' is not a semantic version/);
  assert.equal(result.error, undefined);
});

test('an invalid entryPoint is critical', () => {
  assert.match(checkManifestEntryText(manifest({ entryPoint: 'files/settings.json' }), PATHS).critical, /entryPoint/);
  assert.match(checkManifestEntryText(manifest({ entryPoint: 42 }), PATHS).critical, /entryPoint/);
});

test('an entryPoint naming no file in the archive is critical', () => {
  assert.match(checkManifestEntryText(manifest({ entryPoint: 'missing.md' }), PATHS).critical, /"missing\.md" isn't a file in this archive/);
  assert.deepEqual(checkManifestEntryText(manifest({ entryPoint: './index.md' }), PATHS), { warnings: [] });
});

test('a bad descriptive field only warns', () => {
  const result = checkManifestEntryText(manifest({ title: 7, language: false }), PATHS);
  assert.equal(result.critical, undefined);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /"title", "language"/);
});

test('duplicate members and missing producer fields warn', () => {
  const result = checkManifestEntryText('{ "title": "a", "title": "b" }', PATHS);
  assert.equal(result.critical, undefined);
  assert.match(result.warnings.join('\n'), /"title" appears more than once/);
  assert.match(result.warnings.join('\n'), /spec\.version and entryPoint are missing/);
});

// ── replaceZipEntry ───────────────────────────────────────────────────────

test('replaces manifest.json with exactly the text given and keeps every other entry', async () => {
  const { MdzArchiveCore } = await core();
  const source = new Uint8Array(fs.readFileSync(FIXTURE));
  const before = await MdzArchiveCore.open(source);
  const text = '{\r\n  "spec": {"version": "1.2.0"},\r\n  "entryPoint": "index.md",\r\n  "x-custom": [1, {"deep": true}]   \r\n}';
  const next = replaceZipEntry(source, 'manifest.json', utf8(text));

  const after = await MdzArchiveCore.open(next);
  assert.deepEqual(after.listPaths(), before.listPaths());
  assert.equal(new TextDecoder().decode(await after.readBytes('manifest.json')), text);
  for (const p of before.listPaths()) {
    if (p === 'manifest.json') continue;
    assert.equal(sha(await after.readBytes(p)), sha(await before.readBytes(p)), p);
  }
  assert.deepEqual((await after.readManifest())['x-custom'], [1, { deep: true }]);
  assert.deepEqual(await MdzArchiveCore.validate(next), { isValid: true, errors: [], warnings: [] });
});

test('copies the other entries compressed data byte for byte', () => {
  const source = new Uint8Array(fs.readFileSync(FIXTURE));
  const next = Buffer.from(replaceZipEntry(source, 'manifest.json', utf8('{}')));
  // The fixture's index.md local record (header + data) appears unchanged in the output.
  const view = Buffer.from(source);
  const idx = view.indexOf(Buffer.from('index.md'));
  assert.ok(idx > 0);
  const recordStart = idx - 30;
  const compressedSize = view.readUInt32LE(recordStart + 18);
  const record = view.subarray(recordStart, recordStart + 30 + 'index.md'.length + view.readUInt16LE(recordStart + 28) + compressedSize);
  assert.ok(next.indexOf(record) >= 0);
});

test('custom fields survive a later save of another entry through core-js', async () => {
  const { MdzArchiveCore } = await core();
  const source = new Uint8Array(fs.readFileSync(FIXTURE));
  const withCustom = replaceZipEntry(source, 'manifest.json', utf8(manifest({ title: 'Custom', 'x-team': 'docs' })));
  const { blob } = await MdzArchiveCore.updateFiles(withCustom, [{ path: 'index.md', content: '# Changed\n' }]);
  const after = await MdzArchiveCore.open(new Uint8Array(await blob.arrayBuffer()));
  const read = await after.readManifest();
  assert.equal(read['x-team'], 'docs');
  assert.equal(read.title, 'Custom');
});

test('adds the entry when the archive has none', async () => {
  const { MdzArchiveCore } = await core();
  const source = new Uint8Array(fs.readFileSync(FIXTURE));
  const next = replaceZipEntry(source, 'notes.txt', utf8('hello'));
  const after = await MdzArchiveCore.open(next);
  assert.deepEqual(after.listPaths(), [...PATHS, 'notes.txt'].sort());
  assert.equal(new TextDecoder().decode(await after.readBytes('notes.txt')), 'hello');
});

test('refuses bytes that are not a ZIP', () => {
  assert.throws(() => replaceZipEntry(utf8('not a zip at all, just text'), 'manifest.json', utf8('{}')), ZipUnsupportedError);
});
