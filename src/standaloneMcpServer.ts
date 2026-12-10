/**
 * The standalone MDZip MCP server (`@mdzip/mcp-server` on npm), for clients outside VS Code:
 * Claude Code, Codex and the GitHub Copilot app / CLI. They run it with npx, so their config
 * doesn't depend on where (or whether) this extension is installed. VS Code itself keeps using
 * the copy bundled in the extension (dist/mdz-mcp-server.js).
 *
 * No `vscode` import, so tests can load it directly.
 */
export const STANDALONE_MCP_PACKAGE = '@mdzip/mcp-server';

export type StdioServerConfig = { type: 'stdio'; command: string; args: string[] };

/**
 * `npx -y @mdzip/mcp-server`. On Windows, clients start the command without a shell, and npx
 * is a .cmd script there, so it goes through `cmd /c`.
 */
export function standaloneMcpServerConfig(platform: NodeJS.Platform = process.platform): StdioServerConfig {
  const npxArgs = ['-y', STANDALONE_MCP_PACKAGE];
  return platform === 'win32'
    ? { type: 'stdio', command: 'cmd', args: ['/c', 'npx', ...npxArgs] }
    : { type: 'stdio', command: 'npx', args: npxArgs };
}
