// MCP config for the GitHub Copilot app (desktop) and GitHub Copilot CLI (mdzip-vscode#27).
//
// Both read local MCP servers from the Copilot CLI's user config,
// `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`), under a top-level
// `mcpServers` key. They don't read VS Code's `mcp.json` or its `servers` key, which is
// why a VS Code config snippet pasted there never connects.
// Docs: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers
// and https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app
//
// No vscode import: the helpers here are pure, so they're tested in plain Node.

import * as path from 'path';

export const COPILOT_MCP_CONFIG_FILENAME = 'mcp-config.json';

export interface CopilotMcpServerEntry {
  type: 'local';
  command: string;
  args: string[];
  tools: string[];
}

/** The Copilot CLI's config folder: `$COPILOT_HOME` if set, otherwise `~/.copilot`. */
export function getCopilotConfigDir(env: Record<string, string | undefined>, homeDir: string): string {
  const copilotHome = env.COPILOT_HOME?.trim();
  return copilotHome ? copilotHome : path.join(homeDir, '.copilot');
}

export function getCopilotMcpConfigPath(env: Record<string, string | undefined>, homeDir: string): string {
  return path.join(getCopilotConfigDir(env, homeDir), COPILOT_MCP_CONFIG_FILENAME);
}

/**
 * A local (stdio) server entry in Copilot's format. `tools: ["*"]` enables every tool,
 * the same default `copilot mcp add` writes.
 */
export function buildCopilotMcpServerEntry(server: { command: string; args: readonly string[] }): CopilotMcpServerEntry {
  return { type: 'local', command: server.command, args: [...server.args], tools: ['*'] };
}

export function buildCopilotMcpConfigSnippet(serverKey: string, entry: CopilotMcpServerEntry): string {
  return JSON.stringify({ mcpServers: { [serverKey]: entry } }, null, 2);
}

export interface CopilotMcpUpsertResult {
  /** The file's new text. */
  text: string;
  /** The entry that was under `serverKey` (or `legacyKey`) before, if any. */
  previous: unknown;
  /** True when `previous` already equals the new entry, so nothing would change. */
  unchanged: boolean;
}

/**
 * Adds or replaces the server entry in a Copilot `mcp-config.json` (or any other config with
 * a top-level `mcpServers` object, such as Cursor's and Windsurf's), keeping every other
 * server and top-level key. `existingText` empty or whitespace means a new file. Throws if
 * the existing text isn't a JSON object, so the caller never overwrites a file it can't read.
 */
export function upsertCopilotMcpServerConfig(
  existingText: string,
  serverKey: string,
  legacyKey: string | undefined,
  entry: object
): CopilotMcpUpsertResult {
  let config: Record<string, unknown> = {};
  if (existingText.trim()) {
    const parsed: unknown = JSON.parse(existingText.replace(/^﻿/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('The MCP config file is not a JSON object.');
    }
    config = parsed as Record<string, unknown>;
  }

  const existingServers = config.mcpServers;
  if (existingServers !== undefined && (!existingServers || typeof existingServers !== 'object' || Array.isArray(existingServers))) {
    throw new Error('"mcpServers" in the MCP config file is not an object.');
  }
  const servers = (existingServers ?? {}) as Record<string, unknown>;

  const previous = servers[serverKey] ?? (legacyKey ? servers[legacyKey] : undefined);
  const hasLegacyEntry = !!legacyKey && legacyKey !== serverKey && legacyKey in servers;
  const unchanged = !hasLegacyEntry && serverKey in servers && JSON.stringify(servers[serverKey]) === JSON.stringify(entry);

  if (legacyKey && legacyKey !== serverKey) {
    delete servers[legacyKey];
  }
  servers[serverKey] = entry;
  config.mcpServers = servers;

  const newline = existingText.includes('\r\n') ? '\r\n' : '\n';
  const text = `${JSON.stringify(config, null, 2)}\n`.replace(/\n/g, newline);
  return { text, previous, unchanged };
}
