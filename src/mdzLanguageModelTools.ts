import * as vscode from 'vscode';
import { callTool, isReadOnlyTool, listTools, toToolErrorResult, type ToolArgs, type ToolContent, type ToolOptions } from '@mdzip/mcp-server/tools';
import { logError, logInfo } from './mdzLog';

/**
 * Native `vscode.lm.registerTool` wrappers around the tools in `@mdzip/mcp-server`, the same
 * code as the bundled MCP server. These are consumed in-process by VS Code chat participants
 * that support the Language Model Tools API (Copilot Chat and similar) — no MCP server, no
 * `mcp.json`, nothing to configure. Standalone CLI agents (Claude Code, Codex) aren't VS Code
 * chat participants and never see these; they still go through the MCP server.
 *
 * Every tool the package lists is registered under its chat name (`lmToolName`), which must
 * match a `contributes.languageModelTools[].name` in package.json. That list is generated from
 * the package by `scripts/sync-lm-tools.mjs`, and `npm test` checks that it's up to date.
 */

/** mdz_read_text -> mdzip_read_text. Must match lmToolName in scripts/sync-lm-tools.mjs. */
export function lmToolName(name: string): string {
  return `mdzip_${name.replace(/^mdz_/, '')}`;
}

/**
 * Searches that name no folder (mdz_find_archives, and mdz_search_text without archivePath)
 * search the workspace folders. Otherwise there are no folder limits, as before.
 */
function toolOptions(handlerName: string, input: ToolArgs): ToolOptions {
  const folder = typeof input?.folder === 'string' && input.folder.trim() !== '';
  const archive = typeof input?.archivePath === 'string' && input.archivePath.trim() !== '';
  const searchesFolders = handlerName === 'mdz_find_archives' || (handlerName === 'mdz_search_text' && !archive);
  if (searchesFolders && !folder) {
    return { roots: (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath) };
  }
  return {};
}

/** What a write tool asks the user before it runs. */
function writeConfirmation(handlerName: string, input: Record<string, unknown> | undefined): vscode.PreparedToolInvocation | undefined {
  const archivePath = typeof input?.archivePath === 'string' ? input.archivePath : 'the archive';
  const entryPath = typeof input?.entryPath === 'string' ? input.entryPath : 'a file';
  switch (handlerName) {
    case 'upsert_canonical_document':
      return {
        invocationMessage: `Updating the canonical markdown document in ${archivePath}`,
        confirmationMessages: {
          title: 'Update MDZip document?',
          message: new vscode.MarkdownString(
            `This overwrites the canonical markdown entry in \`${archivePath}\`. The write is rejected automatically if the file changed since it was last reviewed, but confirm you want to proceed.`
          ),
        },
      };
    case 'mdz_create_archive': {
      const fileCount = Array.isArray(input?.files) ? input.files.length : 0;
      const overwriting = input?.overwrite === true;
      return {
        invocationMessage: `Creating ${archivePath}`,
        confirmationMessages: {
          title: overwriting ? 'Replace an MDZip file?' : 'Create an MDZip file?',
          message: new vscode.MarkdownString(
            overwriting
              ? `This creates \`${archivePath}\` with ${fileCount} file(s), **replacing it if it already exists**.`
              : `This creates \`${archivePath}\` with ${fileCount} file(s). It's refused if a file with that name already exists.`
          ),
        },
      };
    }
    case 'mdz_write_entry': {
      if (typeof input?.entryPath !== 'string' || input.entryPath.trim() === '') {
        const count = ['writes', 'edits', 'removals'].reduce((sum, key) => sum + (Array.isArray(input?.[key]) ? (input[key] as unknown[]).length : 0), 0);
        return {
          invocationMessage: `Changing ${count} file(s) in ${archivePath}`,
          confirmationMessages: {
            title: 'Change several files in the MDZip archive?',
            message: new vscode.MarkdownString(
              `This makes ${count} change(s) to \`${archivePath}\` (adding, replacing, editing or removing files) in one go, keeping every other file as it is. Nothing is changed if any file changed since it was last read.`
            ),
          },
        };
      }
      const replacing = typeof input?.expectedEntryHash === 'string' && input.expectedEntryHash.trim() !== '';
      return {
        invocationMessage: `${replacing ? 'Replacing' : 'Adding'} ${entryPath} in ${archivePath}`,
        confirmationMessages: {
          title: replacing ? 'Replace a file in the MDZip archive?' : 'Add a file to the MDZip archive?',
          message: new vscode.MarkdownString(
            replacing
              ? `This replaces \`${entryPath}\` in \`${archivePath}\`, keeping every other file as it is. It's refused automatically if the file changed since it was last read.`
              : `This adds \`${entryPath}\` to \`${archivePath}\`, keeping every other file as it is.`
          ),
        },
      };
    }
    case 'mdz_remove_entry':
      return {
        invocationMessage: `Removing ${entryPath} from ${archivePath}`,
        confirmationMessages: {
          title: 'Remove a file from the MDZip archive?',
          message: new vscode.MarkdownString(
            `This removes \`${entryPath}\` from \`${archivePath}\`, keeping every other file as it is. It's refused automatically if the file changed since it was last read.`
          ),
        },
      };
    case 'mdz_edit_text':
      return {
        invocationMessage: `Editing ${entryPath} in ${archivePath}`,
        confirmationMessages: {
          title: 'Edit a file in the MDZip archive?',
          message: new vscode.MarkdownString(
            `This replaces text in \`${entryPath}\` in \`${archivePath}\`, keeping every other file as it is. It's refused automatically if the file changed since it was last read.`
          ),
        },
      };
    case 'mdz_update_manifest':
      return {
        invocationMessage: `Changing the document properties of ${archivePath}`,
        confirmationMessages: {
          title: 'Change the MDZip document properties?',
          message: new vscode.MarkdownString(
            `This changes the title, main document or other properties in \`${archivePath}\`'s manifest, keeping every other file as it is. It's refused automatically if the manifest changed since it was last read.`
          ),
        },
      };
    default:
      // A write tool added to @mdzip/mcp-server later still asks first.
      return isReadOnlyTool(handlerName)
        ? undefined
        : {
            invocationMessage: `Changing ${archivePath}`,
            confirmationMessages: {
              title: 'Change an MDZip file?',
              message: new vscode.MarkdownString(`This runs ${handlerName}, which changes \`${archivePath}\`.`),
            },
          };
  }
}

class MdzLanguageModelTool implements vscode.LanguageModelTool<Record<string, unknown>> {
  public constructor(private readonly handlerName: string) {}

  public async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<Record<string, unknown>>
  ): Promise<vscode.PreparedToolInvocation | undefined> {
    return writeConfirmation(this.handlerName, options.input);
  }

  public async invoke(
    options: vscode.LanguageModelToolInvocationOptions<Record<string, unknown>>,
    _token: vscode.CancellationToken
  ): Promise<vscode.LanguageModelToolResult> {
    try {
      const result = await callTool(this.handlerName, options.input, toolOptions(this.handlerName, options.input));
      return new vscode.LanguageModelToolResult(result.content.map(toLanguageModelPart));
    } catch (error) {
      const errorResult = toToolErrorResult(this.handlerName, error);
      return new vscode.LanguageModelToolResult(errorResult.content.map(toLanguageModelPart));
    }
  }
}

// LanguageModelDataPart arrived after VS Code 1.95, the oldest version supported,
// so it's typed here rather than from @types/vscode.
type LanguageModelDataPartCtor = { image(data: Uint8Array, mimeType: string): unknown };

function toLanguageModelPart(content: ToolContent): vscode.LanguageModelTextPart {
  if (content.type === 'image') {
    // Editors without image parts get a note instead of failing the whole result.
    const dataPart = (vscode as unknown as { LanguageModelDataPart?: LanguageModelDataPartCtor }).LanguageModelDataPart;
    if (typeof dataPart?.image === 'function') {
      // A data part, which the result accepts where the editor supports it.
      return dataPart.image(Buffer.from(content.data, 'base64'), content.mimeType) as vscode.LanguageModelTextPart;
    }
    return new vscode.LanguageModelTextPart(`[Image (${content.mimeType}) not shown: this editor can't pass images to the model. Use mdz_read_image through the MCP server instead.]`);
  }
  return new vscode.LanguageModelTextPart(content.text);
}

/**
 * Registers the tools where the editor supports language model tools (VS Code
 * with Copilot Chat and similar). Editors built on VS Code may not (Cursor,
 * Windsurf): then nothing is registered and agents use the MCP server instead.
 */
export function registerMdzLanguageModelTools(): vscode.Disposable[] {
  const lm = (vscode as { lm?: Partial<typeof vscode.lm> }).lm;
  if (typeof lm?.registerTool !== 'function' || typeof vscode.LanguageModelToolResult !== 'function') {
    logInfo(`${vscode.env.appName} has no language model tools API; MDZip's tools are available through its MCP server.`);
    return [];
  }
  const disposables: vscode.Disposable[] = [];
  for (const { name: handlerName } of listTools()) {
    const toolName = lmToolName(handlerName);
    try {
      disposables.push(lm.registerTool(toolName, new MdzLanguageModelTool(handlerName)));
    } catch (error) {
      logError(`Could not register the ${toolName} language model tool`, error);
    }
  }
  return disposables;
}
