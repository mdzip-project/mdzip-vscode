// Writes contributes.languageModelTools in package.json from the tools in
// @mdzip/mcp-server, so VS Code chat offers the same tools, descriptions and
// input schemas as the MCP server.
//
//   node scripts/sync-lm-tools.mjs          update package.json
//   node scripts/sync-lm-tools.mjs --check  exit 1 if package.json is out of date
//
// Run it after updating @mdzip/mcp-server. A new tool in the package fails
// until it has an entry in UI below, so adding it to chat is a decision.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { listTools } = require('@mdzip/mcp-server/tools');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(root, 'package.json');

/**
 * The language model tool name for an MCP tool: mdz_read_text -> mdzip_read_text,
 * upsert_canonical_document -> mdzip_upsert_canonical_document. Must match
 * lmToolName in src/mdzLanguageModelTools.ts.
 */
export function lmToolName(name) {
  return `mdzip_${name.replace(/^mdz_/, '')}`;
}

/** What VS Code shows for each tool, in the order chat lists them. Write tools can't be #-referenced. */
const UI = {
  mdz_review_document: { displayName: 'Review MDZip Document', toolReferenceName: 'mdzReviewDocument', icon: '$(book)' },
  mdz_list_entries: { displayName: 'List MDZip Entries', toolReferenceName: 'mdzListEntries', icon: '$(list-tree)' },
  mdz_search_text: { displayName: 'Search MDZip Text', toolReferenceName: 'mdzSearchText', icon: '$(search)' },
  mdz_read_text: { displayName: 'Read MDZip Text Entry', toolReferenceName: 'mdzReadText', icon: '$(file-text)' },
  mdz_read_image: { displayName: 'Read MDZip Image', toolReferenceName: 'mdzReadImage', icon: '$(file-media)' },
  mdz_read_markdown_embedded_images: {
    displayName: 'Read MDZip Markdown with Embedded Images',
    toolReferenceName: 'mdzReadMarkdownEmbeddedImages',
    icon: '$(preview)',
  },
  mdz_find_archives: { displayName: 'Find MDZip Files', toolReferenceName: 'mdzFindArchives', icon: '$(search-fuzzy)' },
  mdz_validate: { displayName: 'Check an MDZip File', toolReferenceName: 'mdzValidate', icon: '$(pass)' },
  upsert_canonical_document: {
    displayName: 'Update MDZip Canonical Document',
    toolReferenceName: 'mdzUpsertCanonicalDocument',
    icon: '$(save)',
    canBeReferencedInPrompt: false,
  },
  mdz_create_archive: { displayName: 'Create an MDZip File', toolReferenceName: 'mdzCreateArchive', icon: '$(file-zip)' },
  mdz_write_entry: {
    displayName: 'Add or Replace a File in an MDZip Archive',
    toolReferenceName: 'mdzWriteEntry',
    icon: '$(new-file)',
    canBeReferencedInPrompt: false,
  },
  mdz_edit_text: {
    displayName: 'Edit Text in an MDZip Archive',
    toolReferenceName: 'mdzEditText',
    icon: '$(edit)',
    canBeReferencedInPrompt: false,
  },
  mdz_update_manifest: {
    displayName: 'Change MDZip Document Properties',
    toolReferenceName: 'mdzUpdateManifest',
    icon: '$(settings-gear)',
    canBeReferencedInPrompt: false,
  },
  mdz_remove_entry: {
    displayName: 'Remove a File from an MDZip Archive',
    toolReferenceName: 'mdzRemoveEntry',
    icon: '$(trash)',
    canBeReferencedInPrompt: false,
  },
};

/** Renames every tool the text mentions to its chat name, so descriptions point at tools chat has. */
function renameTools(value, pattern) {
  if (typeof value === 'string') {
    return value.replace(pattern, (name) => lmToolName(name));
  }
  if (Array.isArray(value)) {
    return value.map((item) => renameTools(item, pattern));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'required' ? item : renameTools(item, pattern)]));
  }
  return value;
}

export function languageModelTools() {
  const tools = new Map(listTools().map((tool) => [tool.name, tool]));
  const missing = [...tools.keys()].filter((name) => !UI[name]);
  if (missing.length) {
    throw new Error(`@mdzip/mcp-server has tools with no entry in UI in scripts/sync-lm-tools.mjs: ${missing.join(', ')}`);
  }
  const names = [...tools.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\b(?:${names.join('|')})\\b`, 'g');
  return Object.entries(UI).map(([name, ui]) => {
    const tool = tools.get(name);
    if (!tool) {
      throw new Error(`${name} is in UI in scripts/sync-lm-tools.mjs but not in @mdzip/mcp-server.`);
    }
    return {
      name: lmToolName(name),
      displayName: ui.displayName,
      modelDescription: renameTools(tool.description, pattern),
      canBeReferencedInPrompt: ui.canBeReferencedInPrompt ?? true,
      toolReferenceName: ui.toolReferenceName,
      icon: ui.icon,
      tags: ['mdzip', 'mdz'],
      inputSchema: renameTools(tool.inputSchema, pattern),
    };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = fs.readFileSync(packagePath, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const pkg = JSON.parse(text);
  const current = JSON.stringify(pkg.contributes.languageModelTools);
  pkg.contributes.languageModelTools = languageModelTools();
  if (process.argv.includes('--check')) {
    if (current !== JSON.stringify(pkg.contributes.languageModelTools)) {
      console.error('package.json languageModelTools is out of date: run node scripts/sync-lm-tools.mjs');
      process.exit(1);
    }
    console.log('package.json languageModelTools matches @mdzip/mcp-server.');
  } else {
    fs.writeFileSync(packagePath, (JSON.stringify(pkg, null, 2) + '\n').replace(/\n/g, eol));
    console.log(`package.json: ${pkg.contributes.languageModelTools.length} language model tools.`);
  }
}
