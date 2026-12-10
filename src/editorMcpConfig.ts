// MCP config for editors built on VS Code that don't read VS Code's mcp.json (mdzip-vscode#19).
//
// Cursor: `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project), servers under
// `mcpServers`, each stdio server `{ type: "stdio", command, args }`. Cursor also has an
// extension API, `vscode.cursor.mcp.registerServer`, which extension.ts uses when it's there.
// Docs: https://cursor.com/docs/context/mcp and https://cursor.com/docs/context/mcp-extension-api
//
// Devin Desktop (Windsurf until June 2026): its agents read
// `~/.config/devin/mcp_config.json` (`$XDG_CONFIG_HOME/devin/...`; `%APPDATA%\devin\...` on
// Windows). Windsurf builds from before the rename, and the editor's own MCP discovery, read
// `~/.codeium/windsurf/mcp_config.json` (`windsurf-next` for Windsurf Next). Servers go under
// `mcpServers` as `{ command, args }`; the docs don't mention a `type` field, so it's left out.
// Docs: https://docs.devin.ai/desktop/devin-desktop-faq and https://docs.devin.ai/windsurf/plugins/cascade/mcp
//
// No vscode import: the helpers here are pure, so they're tested in plain Node.

import * as path from 'path';

export type VsCodeBasedEditor = 'cursor' | 'devin';

/** Which editor this is, from `vscode.env.appName`; undefined for VS Code and the rest. */
export function detectEditor(appName: string | undefined): VsCodeBasedEditor | undefined {
  const name = (appName ?? '').toLowerCase();
  if (name.includes('cursor')) {
    return 'cursor';
  }
  if (name.includes('devin') || name.includes('windsurf')) {
    return 'devin';
  }
  return undefined;
}

export function getCursorUserMcpConfigPath(homeDir: string): string {
  return path.join(homeDir, '.cursor', 'mcp.json');
}

export function getCursorWorkspaceMcpConfigPath(workspaceFolder: string): string {
  return path.join(workspaceFolder, '.cursor', 'mcp.json');
}

/** Devin Desktop's user MCP config. */
export function getDevinMcpConfigPath(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  homeDir: string
): string {
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || path.join(homeDir, 'AppData', 'Roaming');
    return path.win32.join(appData, 'devin', 'mcp_config.json');
  }
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config');
  return path.join(configHome, 'devin', 'mcp_config.json');
}

/** The MCP config Windsurf builds from before the rename read, `~/.codeium/windsurf[-next]/mcp_config.json`. */
export function getLegacyWindsurfMcpConfigPath(homeDir: string, appName: string | undefined): string {
  const folder = /next/i.test(appName ?? '') ? 'windsurf-next' : 'windsurf';
  return path.join(homeDir, '.codeium', folder, 'mcp_config.json');
}

export function buildCursorMcpServerEntry(server: { command: string; args: readonly string[] }) {
  return { type: 'stdio' as const, command: server.command, args: [...server.args] };
}

export function buildDevinMcpServerEntry(server: { command: string; args: readonly string[] }) {
  return { command: server.command, args: [...server.args] };
}

export function buildMcpServersSnippet(serverKey: string, entry: object): string {
  return JSON.stringify({ mcpServers: { [serverKey]: entry } }, null, 2);
}

/** The payload for Cursor's `vscode.cursor.mcp.registerServer` (args and env are required). */
export function buildCursorExtensionServerConfig(name: string, command: string, args: readonly string[], env: Record<string, string>) {
  return { name, server: { command, args: [...args], env: { ...env } } };
}
