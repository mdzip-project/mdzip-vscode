import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLinkSpans, linkedEntries, noteLinkTarget, rebaseIntoArchive, relativePath, resolveRef, rewriteForArchive, rewriteLinks } from '../src/linkRewrite';

const files = ['index.md', 'docs/guide.md', 'docs/setup.md', 'images/logo.png', 'docs/images/shot.png', 'My Notes.md'];

/** Rewrite `markdown`, written in `doc`, after the given moves. */
function after(markdown: string, doc: string, moves: Record<string, string>): string {
  const map = new Map(Object.entries(moves));
  return rewriteLinks(markdown, {
    from: doc,
    to: map.get(doc) ?? doc,
    moves: map,
    before: { files },
    after: { files: files.map((f) => map.get(f) ?? f) },
  });
}

test('finds link destinations in every syntax, skipping code', () => {
  const md = [
    '[a](docs/guide.md "title") ![b](<images/logo.png>)',
    '[[setup#Install|alias]] ![[shot.png]]',
    '[ref]: docs/setup.md',
    '<a href="docs/guide.md">x</a> <img src=\'images/logo.png\'>',
    '`[no](inline.md)`',
    '```',
    '[no](fenced.md)',
    '```',
  ].join('\n');
  const dests = findLinkSpans(md).map((s) => md.slice(s.start, s.end));
  assert.deepEqual(dests, [
    'docs/guide.md',
    'images/logo.png',
    'setup#Install',
    'shot.png',
    'docs/setup.md',
    'docs/guide.md',
    'images/logo.png',
  ]);
});

test('resolves like the view: path, then .md, then document name; outside the archive', () => {
  const index = { files };
  assert.deepEqual(resolveRef('docs/guide.md', 'setup.md', index), { kind: 'entry', path: 'docs/setup.md' });
  assert.deepEqual(resolveRef('docs/guide.md', 'setup', index), { kind: 'entry', path: 'docs/setup.md' });
  assert.deepEqual(resolveRef('index.md', 'setup', index), { kind: 'entry', path: 'docs/setup.md' });
  assert.deepEqual(resolveRef('docs/guide.md', '../../Notes.md', index), { kind: 'outside', path: '../Notes.md' });
  assert.equal(resolveRef('index.md', 'missing.md', index), null);
});

test('links to a moved file follow it', () => {
  assert.equal(
    after('See [setup](docs/setup.md#install) and ![](images/logo.png).', 'index.md', {
      'docs/setup.md': 'guides/install.md',
      'images/logo.png': 'assets/logo.png',
    }),
    'See [setup](guides/install.md#install) and ![](assets/logo.png).'
  );
});

test("a moved document's own relative links are re-based", () => {
  assert.equal(
    after('[s](setup.md) ![](images/shot.png) [home](../index.md)', 'docs/guide.md', { 'docs/guide.md': 'guide.md' }),
    '[s](docs/setup.md) ![](docs/images/shot.png) [home](index.md)'
  );
});

test('links that leave the archive keep pointing at the same file', () => {
  assert.equal(after('[n](../Notes.md)', 'index.md', { 'index.md': 'a/b/index.md' }), '[n](../../../Notes.md)');
  assert.equal(after('[n](../../Notes.md)', 'docs/guide.md', { 'docs/guide.md': 'guide.md' }), '[n](../Notes.md)');
});

test('bare wikilinks stay bare while the name still finds the file', () => {
  assert.equal(after('[[setup]] [[setup#Install|Install]]', 'index.md', { 'docs/setup.md': 'other/setup.md' }), '[[setup]] [[setup#Install|Install]]');
  assert.equal(after('[[setup|Setup]]', 'index.md', { 'docs/setup.md': 'docs/install.md' }), '[[install|Setup]]');
  assert.equal(after('![[images/logo.png]]', 'index.md', { 'images/logo.png': 'assets/logo.png' }), '![[assets/logo.png]]');
  // Only documents are found by name inside an archive, so this didn't resolve and is left alone.
  assert.equal(after('![[logo.png]]', 'index.md', { 'images/logo.png': 'assets/logo.png' }), '![[logo.png]]');
});

test('Markdown links that resolve by path keep doing so; ones that relied on name lookup may keep relying on it', () => {
  assert.equal(after('[s](setup.md)', 'docs/guide.md', { 'docs/guide.md': 'guide.md' }), '[s](docs/setup.md)');
  assert.equal(after('[s](setup)', 'index.md', { 'index.md': 'a/index.md' }), '[s](setup)');
});

test('extensionless links stay extensionless', () => {
  assert.equal(after('[s](docs/setup)', 'index.md', { 'docs/setup.md': 'setup.md' }), '[s](setup)');
});

test('names with spaces: percent-encoded in Markdown links, as-is in angle brackets and wikilinks', () => {
  assert.equal(after('[n](My%20Notes.md)', 'index.md', { 'My Notes.md': 'docs/My Notes.md' }), '[n](docs/My%20Notes.md)');
  assert.equal(after('[n](<My Notes.md>)', 'index.md', { 'My Notes.md': 'docs/My Notes.md' }), '[n](<docs/My Notes.md>)');
  assert.equal(after('[[My Notes]]', 'docs/guide.md', { 'My Notes.md': 'old/My Notes.md' }), '[[My Notes]]');
});

test('HTML and reference links are rewritten; unresolved, external and code links are not', () => {
  const md = '<img src="images/logo.png">\n[r]: images/logo.png\n[x](missing.md) [w](https://x.org/images/logo.png) `![](images/logo.png)`';
  assert.equal(
    after(md, 'index.md', { 'images/logo.png': 'img/logo.png' }),
    '<img src="img/logo.png">\n[r]: img/logo.png\n[x](missing.md) [w](https://x.org/images/logo.png) `![](images/logo.png)`'
  );
});

test('unchanged text comes back as the same string', () => {
  const md = '[a](docs/guide.md)';
  assert.equal(after(md, 'index.md', { 'images/logo.png': 'x.png' }), md);
});

test('linked entries and relative paths', () => {
  assert.deepEqual(linkedEntries('[a](docs/guide.md) [[setup]] [b](nope.md)', 'index.md', { files }).sort(), [
    'docs/guide.md',
    'docs/setup.md',
  ]);
  assert.equal(relativePath('docs/a', 'docs/b/x.md'), '../b/x.md');
  assert.equal(relativePath('', 'x.md'), 'x.md');
});

// ---- rebaseIntoArchive: a note's text moving into an archive next to it ----

const vault = ['People/Ada Lovelace.md', 'People/Grace Hopper.md', 'Archives/Field Guide.mdz', 'Notes/Ideas.md', 'img/a b.png'];
const lookup = {
  exists: (p: string) => vault.includes(p),
  // Obsidian-style: an exact vault path, then the shortest name (with or without .md).
  find: (link: string) =>
    vault.find((f) => f === link || f === `${link}.md`) ??
    vault.find((f) => f.endsWith(`/${link}`) || f.endsWith(`/${link}.md`)) ??
    null,
};
const rebase = (md: string, skip?: Set<string>) => rebaseIntoArchive(md, 'People', lookup, skip);

test('rebase: a relative link gets one more ../, as written', () => {
  assert.equal(
    rebase('The [Field Guide](../Archives/Field%20Guide.mdz) mentions her.'),
    'The [Field Guide](../../Archives/Field%20Guide.mdz) mentions her.'
  );
  assert.equal(rebase('[Grace](Grace%20Hopper.md#early-life)'), '[Grace](../Grace%20Hopper.md#early-life)');
  assert.equal(rebase('[guide](../Archives/Field%20Guide.mdz/docs/history.md)'), '[guide](../../Archives/Field%20Guide.mdz/docs/history.md)');
});

test('rebase: links found by vault path or name are written out relative', () => {
  assert.equal(rebase('[ideas](Notes/Ideas.md)'), '[ideas](../../Notes/Ideas.md)');
  assert.equal(rebase('[ideas](Ideas)'), '[ideas](../../Notes/Ideas.md)');
  assert.equal(rebase('[g](Field%20Guide.mdz/docs/x.md)'), '[g](../../Archives/Field%20Guide.mdz/docs/x.md)');
  assert.equal(rebase('![pic](<img/a b.png>)'), '![pic](<../../img/a b.png>)');
});

test('rebase: wikilinks, URLs, fragments, skipped and unresolved links stay as written', () => {
  const md = '[[Grace Hopper]] [x](https://example.com) [top](#intro) ![i](images/p.png) [gone](Missing.md) `[c](Grace%20Hopper.md)`';
  assert.equal(rebase(md, new Set(['images/p.png'])), md);
});

test('rebase: HTML href and src', () => {
  assert.equal(rebase('<a href="Grace%20Hopper.md">G</a>'), '<a href="../Grace%20Hopper.md">G</a>');
});

// ---- rewriteForArchive: notes and attachments copied into an archive ----

const files2 = ['People/Ada Lovelace.md', 'People/notes.pdf', 'Docs/Report Q1.pdf', 'Audio/clip.mp3', 'Archives/Field Guide.mdz', 'Notes/Ideas.md'];
const lookup2 = {
  exists: (p: string) => files2.includes(p),
  find: (link: string) => files2.find((f) => f === link || f.endsWith(`/${link}`) || f.endsWith(`/${link}.md`)) ?? null,
};
// Attachments go in by type; Ideas.md is a linked note under notes/; Ada stays outside.
const copies: Record<string, string> = {
  'People/notes.pdf': 'pdf/notes.pdf',
  'Docs/Report Q1.pdf': 'pdf/Report Q1.pdf',
  'Audio/clip.mp3': 'audio/clip.mp3',
  'Notes/Ideas.md': 'notes/Notes/Ideas.md',
};
const at = (docPath: string, noteDir = 'People') => ({
  noteDir,
  docPath,
  archiveDir: 'People',
  lookup: lookup2,
  place: (p: string) => copies[p] ?? null,
  rootPaths: new Set(['images/x.png']),
});

test('noteLinkTarget: relative to the note first, then by lookup', () => {
  assert.equal(noteLinkTarget('notes.pdf', 'People', lookup2), 'People/notes.pdf');
  assert.equal(noteLinkTarget('../Docs/Report Q1.pdf', 'People', lookup2), 'Docs/Report Q1.pdf');
  assert.equal(noteLinkTarget('clip.mp3', 'People', lookup2), 'Audio/clip.mp3');
  assert.equal(noteLinkTarget('nope.pdf', 'People', lookup2), null);
});

test('rewriteForArchive at the root: copies in every syntax, outside links re-based', () => {
  const md = [
    '[report](../Docs/Report%20Q1.pdf#page=2)',
    '[[Report Q1.pdf|again]]',
    '![[clip.mp3]]',
    '[local](<notes.pdf>)',
    '[ideas](../Notes/Ideas.md) [[Ideas#Plan|plan]]',
    '[Ada](Ada%20Lovelace.md) [[Ada Lovelace]] [FG](../Archives/Field%20Guide.mdz/docs/x.md)',
    '![pic](images/x.png) [web](https://example.com)',
  ].join('\n');
  assert.equal(
    rewriteForArchive(md, at('Trip.md')),
    [
      '[report](pdf/Report%20Q1.pdf#page=2)',
      '[[pdf/Report Q1.pdf|again]]',
      '![[audio/clip.mp3]]',
      '[local](<pdf/notes.pdf>)',
      '[ideas](notes/Notes/Ideas.md) [[notes/Notes/Ideas.md#Plan|plan]]',
      '[Ada](../Ada%20Lovelace.md) [[Ada Lovelace]] [FG](../../Archives/Field%20Guide.mdz/docs/x.md)',
      '![pic](images/x.png) [web](https://example.com)',
    ].join('\n')
  );
});

test('rewriteForArchive in a subfolder: paths are relative to the note, outside links climb further', () => {
  const md = '[report](../Docs/Report%20Q1.pdf) ![pic](images/x.png) [Ada](../People/Ada%20Lovelace.md)';
  assert.equal(
    rewriteForArchive(md, at('notes/Notes/Ideas.md', 'Notes')),
    '[report](../../pdf/Report%20Q1.pdf) ![pic](../../images/x.png) [Ada](../../../Ada%20Lovelace.md)'
  );
});

test('rewriteForArchive with wikiToMarkdown: wikilinks to copied files become Markdown links', () => {
  const md = [
    'Related: [[Ideas]], [[Ideas#Next Steps|the plan]] and [[Ideas#^block1]].',
    'Report: [[Report Q1.pdf|Q1]] ![[clip.mp3]] ![[Ideas]]',
    '| a | [[Ideas\|in a table]] |',
    'Outside: [[Ada Lovelace]] stays, `[[Ideas]]` in code stays.',
  ].join('\n');
  assert.equal(
    rewriteForArchive(md, { ...at('Trip.md'), wikiToMarkdown: true }),
    [
      'Related: [Ideas](notes/Notes/Ideas.md), [the plan](notes/Notes/Ideas.md#next-steps) and [Ideas](notes/Notes/Ideas.md).',
      'Report: [Q1](pdf/Report%20Q1.pdf) ![clip.mp3](audio/clip.mp3) [Ideas](notes/Notes/Ideas.md)',
      '| a | [in a table](notes/Notes/Ideas.md) |',
      'Outside: [[Ada Lovelace]] stays, `[[Ideas]]` in code stays.',
    ].join('\n')
  );
});

test('rewriteForArchive with wikiToMarkdown: paths are relative to the note, headings become anchors', () => {
  const lookup3 = {
    exists: (p: string) => ['A/Trip plan.md', 'B/Other.md'].includes(p),
    find: (l: string) => (l === 'Trip plan' ? 'A/Trip plan.md' : l === 'Other' ? 'B/Other.md' : null),
  };
  const out = rewriteForArchive('[[Other]], [[Trip plan#Day 2: Rome|back to the plan]]', {
    noteDir: 'B',
    docPath: 'notes/B/Other.md',
    archiveDir: 'A',
    lookup: lookup3,
    place: (p: string) => ({ 'A/Trip plan.md': 'Trip plan.md', 'B/Other.md': 'notes/B/Other.md' })[p] ?? null,
    wikiToMarkdown: true,
  });
  assert.equal(out, '[Other](Other.md), [back to the plan](../../Trip%20plan.md#day-2-rome)');
});
