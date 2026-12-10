// Where to land when a search result opens a document in the MDZip editor.
// The editor library can open a document at a heading (openPath with an
// anchor) but has no "go to line", so a result lands on the last heading at or
// above its line. The ids come from the library's own heading-id code, so they
// are the ids the preview gives its headings.

import { marked } from 'marked';
import { assignMdzipHeadingIds, collectMdzipHeadingIds } from '@mdzip/editor';

/** The id of the last heading starting on or before `line` (1-based), or undefined. */
export function headingAnchorBeforeLine(markdown: string, line: number): string | undefined {
  const tokens = marked.lexer(markdown);
  assignMdzipHeadingIds(tokens);
  let anchor: string | undefined;
  let startLine = 1;
  // Top-level tokens tile the source: their raw text joined is the whole input.
  for (const token of tokens) {
    if (startLine > line) break;
    const ids = collectMdzipHeadingIds([token]);
    if (ids.length > 0) anchor = ids[ids.length - 1];
    startLine += (token.raw.match(/\n/g) ?? []).length;
  }
  return anchor;
}
