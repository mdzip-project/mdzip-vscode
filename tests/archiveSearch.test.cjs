// Search MDZip Archives (mdzip-vscode#24): the search over many archives, and
// where a result lands in the MDZip editor.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const tools = require('@mdzip/mcp-server/tools');
const search = require('../dist/test/archiveSearch.cjs');
const { headingAnchorBeforeLine } = require('../dist/test/headingAnchor.cjs');

let temp;

before(async () => {
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mdzip-vscode-search-')));
});

after(async () => {
  await fs.rm(temp, { recursive: true, force: true });
});

async function archive(name, files) {
  const archivePath = path.join(temp, name);
  const result = await tools.callTool('mdz_create_archive', { archivePath, files });
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  return archivePath;
}

function collect() {
  const archives = new Map();
  const skipped = new Map();
  return {
    archives,
    skipped,
    callbacks: {
      onArchive: (archivePath, matches, capped) => archives.set(archivePath, { matches, capped }),
      onSkipped: (archivePath, reason) => skipped.set(archivePath, reason),
    },
  };
}

test('searches every Markdown document in each archive, not other files', async () => {
  const first = await archive('first.mdz', [
    { path: 'index.md', content: '# Intro\n\nThe Needle is here.\n' },
    { path: 'chapters/two.md', content: 'nothing\nanother needle\n' },
    { path: 'data/notes.txt', content: 'needle in a text file\n' },
  ]);
  const second = await archive('second.mdz', [{ path: 'index.md', content: '# Nothing to see\n' }]);
  const { archives, skipped, callbacks } = collect();
  const summary = await search.searchArchives([first, second], { query: 'needle' }, callbacks);

  assert.equal(skipped.size, 0);
  assert.deepEqual([...archives.keys()], [first]);
  assert.deepEqual(archives.get(first).matches.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'chapters/two.md', line: 2, column: 9, snippet: 'another needle' },
    { path: 'index.md', line: 3, column: 5, snippet: 'The Needle is here.' },
  ]);
  assert.deepEqual(summary, {
    archivesSearched: 2, archivesWithMatches: 1, matchCount: 2, skipped: 0, limitReached: false, cancelled: false,
  });
});

test('case-sensitive and regex queries', async () => {
  const archivePath = await archive('options.mdz', [{ path: 'index.md', content: 'Alpha\nalpha\nbeta 42\n' }]);
  let found = collect();
  await search.searchArchives([archivePath], { query: 'Alpha', caseSensitive: true }, found.callbacks);
  assert.deepEqual(found.archives.get(archivePath).matches.map((m) => m.line), [1]);

  found = collect();
  await search.searchArchives([archivePath], { query: 'beta \\d+', regex: true }, found.callbacks);
  assert.deepEqual(found.archives.get(archivePath).matches.map((m) => [m.line, m.column]), [[3, 1]]);
});

test('a damaged archive or a missing file is skipped without failing the search', async () => {
  const good = await archive('good.mdz', [{ path: 'index.md', content: 'needle\n' }]);
  const broken = path.join(temp, 'broken.mdz');
  await fs.writeFile(broken, 'this is not a zip file');
  const missing = path.join(temp, 'missing.mdz');
  const { archives, skipped, callbacks } = collect();
  const summary = await search.searchArchives([broken, good, missing], { query: 'needle' }, callbacks);
  assert.deepEqual([...archives.keys()], [good]);
  assert.deepEqual([...skipped.keys()].sort(), [broken, missing].sort());
  for (const reason of skipped.values()) assert.ok(reason.length > 0);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.archivesSearched, 1);
});

test('stops at the total limit and caps each archive', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `needle ${i}`).join('\n');
  const paths = [];
  for (let i = 0; i < 5; i += 1) paths.push(await archive(`many-${i}.mdz`, [{ path: 'index.md', content: lines }]));

  let found = collect();
  let summary = await search.searchArchives(paths, { query: 'needle', maxResultsPerArchive: 10, concurrency: 1 }, found.callbacks);
  assert.equal(summary.matchCount, 50);
  for (const { matches, capped } of found.archives.values()) {
    assert.equal(matches.length, 10);
    assert.equal(capped, true);
  }

  found = collect();
  summary = await search.searchArchives(paths, { query: 'needle', maxResults: 25, maxResultsPerArchive: 10, concurrency: 1 }, found.callbacks);
  assert.equal(summary.matchCount, 25);
  assert.equal(summary.limitReached, true);
  assert.equal(found.archives.size, 3);
  assert.equal(summary.archivesSearched, 3);
});

test('runs a bounded number of archives at once and stops when cancelled', async () => {
  let running = 0;
  let most = 0;
  let calls = 0;
  let cancelled = false;
  const run = async (args) => {
    calls += 1;
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    if (calls === 6) cancelled = true;
    return { content: [{ type: 'text', text: JSON.stringify({ matches: [{ path: 'index.md', lineNumber: 1, columnNumber: 1, snippet: args.archivePath }] }) }] };
  };
  const paths = Array.from({ length: 40 }, (_, i) => `a${i}.mdz`);
  const { archives, callbacks } = collect();
  const summary = await search.searchArchives(paths, { query: 'x', concurrency: 3 }, callbacks, () => cancelled, run);
  assert.equal(most, 3);
  assert.equal(summary.cancelled, true);
  assert.ok(calls < 10, `searched ${calls} archives after cancelling`);
  assert.ok(archives.size <= 5);
});

test('results come in archive by archive, before the search finishes', async () => {
  const order = [];
  const run = async (args) => {
    await new Promise((resolve) => setTimeout(resolve, args.archivePath === 'slow.mdz' ? 40 : 1));
    return { content: [{ type: 'text', text: JSON.stringify({ matches: [{ path: 'a.md', lineNumber: 1, columnNumber: 1, snippet: 'x' }] }) }] };
  };
  await search.searchArchives(['slow.mdz', 'fast.mdz'], { query: 'x', concurrency: 2 }, {
    onArchive: (archivePath) => order.push(archivePath),
  }, undefined, run);
  assert.deepEqual(order, ['fast.mdz', 'slow.mdz']);
});

test('queryError rejects empty queries and bad regular expressions', () => {
  assert.ok(search.queryError('', false));
  assert.equal(search.queryError('a(b', false), undefined);
  assert.ok(search.queryError('a(b', true));
  assert.equal(search.queryError('a(b)', true), undefined);
});

test('highlightRange finds the match in the trimmed snippet', () => {
  assert.deepEqual(search.highlightRange('The Needle is here.', 'needle', false, false), [4, 10]);
  assert.equal(search.highlightRange('The Needle is here.', 'needle', true, false), undefined);
  assert.deepEqual(search.highlightRange('beta 42', 'beta \\d+', false, true), [0, 7]);
  assert.equal(search.highlightRange('beta', '(', false, true), undefined);
});

test('excludeGlob merges files.exclude and search.exclude, keeping true patterns only', () => {
  assert.equal(search.excludeGlob(undefined, {}), undefined);
  assert.equal(search.excludeGlob({ '**/.git': true }, undefined), '**/.git');
  assert.equal(
    search.excludeGlob({ '**/.git': true, '**/off': false }, { '**/node_modules': true, '**/.git': true, '**/*.js': { when: '$(basename).ts' } }),
    '{**/.git,**/node_modules}',
  );
});

test('isMarkdownPath', () => {
  assert.ok(search.isMarkdownPath('a/b.md'));
  assert.ok(search.isMarkdownPath('README.MARKDOWN'));
  assert.ok(!search.isMarkdownPath('manifest.json'));
  assert.ok(!search.isMarkdownPath('notes.txt'));
});

test('a result lands on the last heading at or above its line', () => {
  const markdown = [
    'Intro text',          // 1
    '',                    // 2
    '# Getting Started',   // 3
    '',                    // 4
    'Some words',          // 5
    '',                    // 6
    '## Setup',            // 7
    'needle',              // 8
    '',                    // 9
    '```',                 // 10
    '# not a heading',     // 11
    '```',                 // 12
    '## Setup',            // 13
    'needle again',        // 14
  ].join('\n');
  assert.equal(headingAnchorBeforeLine(markdown, 1), undefined);
  assert.equal(headingAnchorBeforeLine(markdown, 3), 'getting-started');
  assert.equal(headingAnchorBeforeLine(markdown, 5), 'getting-started');
  assert.equal(headingAnchorBeforeLine(markdown, 8), 'setup');
  assert.equal(headingAnchorBeforeLine(markdown, 11), 'setup');
  assert.equal(headingAnchorBeforeLine(markdown, 14), 'setup-1');
});
