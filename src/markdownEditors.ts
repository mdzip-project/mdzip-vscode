// Which installed extensions offer a custom editor for Markdown files, for the
// mdzip.openDocumentsIn picker. No vscode import, so it can be unit-tested.

export interface MarkdownEditor {
  viewType: string;
  /** The editor's name, as in VS Code's Reopen Editor With list. */
  name: string;
  /** The extension it comes from. */
  extension: string;
}

/**
 * Markdown editors that can't open a file inside an archive. Syncfusion's reads
 * the document from its path on disk, which an archive's document doesn't have:
 * it opens blank, and a save could write that blank over the document.
 */
const DISK_ONLY_EDITORS = new Set(['syncfusion-rich-text-editor']);

export function needsFileOnDisk(viewType: string): boolean {
  return DISK_ONLY_EDITORS.has(viewType);
}

interface ExtensionLike {
  id: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  packageJSON: any;
}

/** True for a custom editor filenamePattern meant for Markdown files: "*.md", "file:/**\/*.md", "*.{md,txt}"; not "*". */
export function isMarkdownPattern(pattern: unknown): boolean {
  if (typeof pattern !== 'string') return false;
  const extension = /\.(?:\{([^{}]*)\}|([^./{}]+))$/.exec(pattern);
  if (!extension) return false;
  return (extension[1] ?? extension[2]).split(',').some((e) => /^(md|markdown)$/i.test(e.trim().replace(/^\./, '')));
}

/** The Markdown editors extensions contribute, by name; MDZip's own and disk-only ones are left out. */
export function findMarkdownEditors(extensions: readonly ExtensionLike[]): MarkdownEditor[] {
  const found = new Map<string, MarkdownEditor>();
  for (const { id, packageJSON } of extensions) {
    const editors = packageJSON?.contributes?.customEditors;
    if (!Array.isArray(editors)) continue;
    for (const editor of editors) {
      const viewType = editor?.viewType;
      if (typeof viewType !== 'string' || viewType.startsWith('mdzip.') || needsFileOnDisk(viewType) || found.has(viewType)) continue;
      if (!Array.isArray(editor.selector) || !editor.selector.some((s: { filenamePattern?: unknown }) => isMarkdownPattern(s?.filenamePattern))) continue;
      const text = (value: unknown, fallback: string): string =>
        typeof value === 'string' && value && !value.startsWith('%') ? value : fallback;
      found.set(viewType, { viewType, name: text(editor.displayName, viewType), extension: text(packageJSON.displayName, id) });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.extension.localeCompare(b.extension));
}
