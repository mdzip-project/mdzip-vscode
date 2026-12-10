// Searching the Markdown in many .mdz archives at once (mdzip-vscode#24).
//
// VS Code's own search view can't look inside archives: the API that would let
// an extension add results to it (TextSearchProvider) is still proposed, and a
// Marketplace extension can't use proposed API. So the Search MDZip Archives
// command runs this and shows the results in its own view.
//
// Each archive is searched on demand with @mdzip/mcp-server's mdz_search_text,
// the same search the chat tools and the MCP server run, so it brings their
// checks with it: the size limits, @mdzip/core-js's ZIP-bomb limits on open and
// read, and an error rather than a crash for a damaged archive. Nothing is
// indexed, cached or extracted. This file adds what a workspace search needs
// on top: a few archives at a time, results as each archive finishes, a total
// limit, and cancellation between archives. It has no vscode import, so the
// tests run it in plain Node.

import { callTool, type ToolArgs, type ToolResult } from '@mdzip/mcp-server/tools';

export interface ArchiveSearchOptions {
  query: string;
  caseSensitive?: boolean;
  regex?: boolean;
  /** Matches kept in all, across archives. */
  maxResults?: number;
  /** Matches kept from one archive, so one archive can't fill the list. */
  maxResultsPerArchive?: number;
  /** Archives searched at the same time. */
  concurrency?: number;
}

export interface ArchiveSearchMatch {
  /** Path of the Markdown document inside the archive. */
  path: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
  /** The line, trimmed and cut to 240 characters. */
  snippet: string;
}

export interface ArchiveSearchCallbacks {
  /** An archive with matches, called as soon as it has been searched. */
  onArchive?(archivePath: string, matches: ArchiveSearchMatch[], capped: boolean): void;
  /** An archive that couldn't be searched: damaged, too large, unreadable. */
  onSkipped?(archivePath: string, reason: string): void;
}

export interface ArchiveSearchSummary {
  archivesSearched: number;
  archivesWithMatches: number;
  matchCount: number;
  skipped: number;
  /** The total limit was reached; some archives may not have been searched. */
  limitReached: boolean;
  cancelled: boolean;
}

/** Runs mdz_search_text on one archive. Tests swap it out. */
export type SearchToolRunner = (args: ToolArgs) => Promise<ToolResult>;

export const DEFAULT_MAX_RESULTS = 2000;
export const DEFAULT_MAX_RESULTS_PER_ARCHIVE = 200;
export const DEFAULT_CONCURRENCY = 4;

const MARKDOWN_PATH = /\.(md|markdown)$/i;

export function isMarkdownPath(entryPath: string): boolean {
  return MARKDOWN_PATH.test(entryPath);
}

/** A message for an invalid regular expression, or undefined when the query is usable. */
export function queryError(query: string, regex: boolean): string | undefined {
  if (!query) return 'Type something to search for.';
  if (!regex) return undefined;
  try {
    new RegExp(query);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Where the query matches in a result's snippet, as [start, end), to highlight
 * it. The snippet is the line trimmed, so the match's column can't be used.
 */
export function highlightRange(snippet: string, query: string, caseSensitive: boolean, regex: boolean): [number, number] | undefined {
  if (!query) return undefined;
  if (regex) {
    try {
      const match = new RegExp(query, caseSensitive ? '' : 'i').exec(snippet);
      return match && match[0].length > 0 ? [match.index, match.index + match[0].length] : undefined;
    } catch {
      return undefined;
    }
  }
  const index = caseSensitive ? snippet.indexOf(query) : snippet.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  return index >= 0 ? [index, index + query.length] : undefined;
}

/**
 * Searches every Markdown document in each archive. Archives are taken in
 * order, `concurrency` at a time; `isCancelled` is checked before each one, so
 * a cancelled search stops after the archives already being read.
 */
export async function searchArchives(
  archivePaths: readonly string[],
  options: ArchiveSearchOptions,
  callbacks: ArchiveSearchCallbacks = {},
  isCancelled: () => boolean = () => false,
  run: SearchToolRunner = (args) => callTool('mdz_search_text', args),
): Promise<ArchiveSearchSummary> {
  const maxResults = Math.max(1, options.maxResults ?? DEFAULT_MAX_RESULTS);
  const perArchive = Math.max(1, Math.min(1000, options.maxResultsPerArchive ?? DEFAULT_MAX_RESULTS_PER_ARCHIVE));
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const summary: ArchiveSearchSummary = {
    archivesSearched: 0, archivesWithMatches: 0, matchCount: 0, skipped: 0, limitReached: false, cancelled: false,
  };
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < archivePaths.length) {
      if (isCancelled()) { summary.cancelled = true; return; }
      if (summary.matchCount >= maxResults) { summary.limitReached = true; return; }
      const archivePath = archivePaths[next++];
      let found: ArchiveSearchMatch[];
      let capped: boolean;
      try {
        ({ matches: found, capped } = await searchOne(archivePath, options, perArchive, run));
      } catch (error) {
        if (isCancelled()) { summary.cancelled = true; return; }
        summary.skipped += 1;
        callbacks.onSkipped?.(archivePath, errorReason(error));
        continue;
      }
      if (isCancelled()) { summary.cancelled = true; return; }
      summary.archivesSearched += 1;
      if (found.length === 0) continue;
      const room = maxResults - summary.matchCount;
      if (found.length > room) {
        found = found.slice(0, room);
        capped = true;
        summary.limitReached = true;
      }
      summary.matchCount += found.length;
      summary.archivesWithMatches += 1;
      callbacks.onArchive?.(archivePath, found, capped);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, archivePaths.length) }, worker));
  if (!summary.cancelled && summary.matchCount >= maxResults && next < archivePaths.length) summary.limitReached = true;
  return summary;
}

async function searchOne(
  archivePath: string,
  options: ArchiveSearchOptions,
  perArchive: number,
  run: SearchToolRunner,
): Promise<{ matches: ArchiveSearchMatch[]; capped: boolean }> {
  const result = await run({
    archivePath,
    query: options.query,
    caseSensitive: options.caseSensitive ?? false,
    regex: options.regex ?? false,
    maxResults: perArchive,
  });
  const text = result.content.find((block) => block.type === 'text');
  const body = text && 'text' in text ? text.text : '';
  if (result.isError) throw new Error(body || 'The archive could not be searched.');
  const parsed = JSON.parse(body) as {
    truncated?: boolean;
    matches?: Array<{ path: string; lineNumber: number; columnNumber: number; snippet: string }>;
  };
  // mdz_search_text reads every text file; this search is for the documents.
  const matches = (parsed.matches ?? [])
    .filter((match) => isMarkdownPath(match.path))
    .map((match) => ({ path: match.path, line: match.lineNumber, column: match.columnNumber, snippet: match.snippet }));
  return { matches, capped: parsed.truncated === true };
}

function errorReason(error: unknown): string {
  // MdzToolError carries { code, message, nextAction }; show the message.
  const payload = (error as { payload?: { message?: string } })?.payload;
  if (payload?.message) return payload.message;
  return error instanceof Error ? error.message : String(error);
}

/**
 * A glob for findFiles' exclude argument from the files.exclude and
 * search.exclude settings: the patterns set to true. Patterns with a `when`
 * clause are left out, since findFiles can't evaluate them. Passing an
 * exclude replaces findFiles' default (files.exclude), which is why both are
 * merged here.
 */
export function excludeGlob(...settings: Array<Record<string, unknown> | undefined>): string | undefined {
  const patterns = new Set<string>();
  for (const setting of settings) {
    for (const [pattern, value] of Object.entries(setting ?? {})) {
      if (value === true) patterns.add(pattern);
    }
  }
  if (patterns.size === 0) return undefined;
  if (patterns.size === 1) return [...patterns][0];
  return `{${[...patterns].join(',')}}`;
}
