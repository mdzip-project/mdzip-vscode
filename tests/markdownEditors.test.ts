import test from 'node:test';
import assert from 'node:assert/strict';
import { findMarkdownEditors, isMarkdownPattern } from '../src/markdownEditors';

test('patterns for Markdown files are recognized, catch-alls are not', () => {
  for (const p of ['*.md', '*.markdown', 'file:/**/*.md', '*.{md,txt}', '*.MD', '**/*.{txt, markdown}']) assert.equal(isMarkdownPattern(p), true, p);
  for (const p of ['*', '*.*', '*.mdz', '*.mdx', '*.copilotmd', 'md', '*.{csv,tsv}', undefined]) assert.equal(isMarkdownPattern(p), false, String(p));
});

test('lists installed Markdown editors by name, without MDZip\'s own or disk-only ones', () => {
  const editor = (viewType: string, displayName: string, ...patterns: string[]) =>
    ({ viewType, displayName, selector: patterns.map((filenamePattern) => ({ filenamePattern })) });
  assert.deepEqual(findMarkdownEditors([
    { id: 'a.none', packageJSON: {} },
    { id: 'mdzip-project.mdzip-vscode', packageJSON: { contributes: { customEditors: [editor('mdzip.mdEditor', 'Markdown', '*.md')] } } },
    { id: 'b.rich', packageJSON: { displayName: 'Rich', contributes: { customEditors: [editor('b.rich', 'Writer', 'file:/**/*.md', '*.markdown'), editor('b.csv', 'Csv', '*.csv')] } } },
    { id: 'syncfusioninc.viewer', packageJSON: { contributes: { customEditors: [editor('syncfusion-rich-text-editor', 'Markdown Editor', '*.md')] } } },
    { id: 'c.other', packageJSON: { displayName: '%name%', contributes: { customEditors: [editor('c.md', 'Editor', '*.md')] } } },
  ]), [
    { viewType: 'c.md', name: 'Editor', extension: 'c.other' },
    { viewType: 'b.rich', name: 'Writer', extension: 'Rich' },
  ]);
});
