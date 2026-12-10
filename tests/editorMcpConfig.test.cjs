// MCP config for Cursor and Devin Desktop (formerly Windsurf), mdzip-vscode#19.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const m = require('../dist/test/editorMcpConfig.cjs');
const { upsertCopilotMcpServerConfig } = require('../dist/test/copilotMcpConfig.cjs');

const npx = { command: 'cmd', args: ['/c', 'npx', '-y', '@mdzip/mcp-server'] };

test('detects the editor from vscode.env.appName', () => {
  assert.equal(m.detectEditor('Cursor'), 'cursor');
  assert.equal(m.detectEditor('Devin Desktop'), 'devin');
  assert.equal(m.detectEditor('Windsurf'), 'devin');
  assert.equal(m.detectEditor('Windsurf - Next'), 'devin');
  assert.equal(m.detectEditor('Visual Studio Code'), undefined);
  assert.equal(m.detectEditor('VSCodium'), undefined);
  assert.equal(m.detectEditor(undefined), undefined);
});

test('Cursor config paths', () => {
  assert.equal(m.getCursorUserMcpConfigPath('/home/u'), path.join('/home/u', '.cursor', 'mcp.json'));
  assert.equal(m.getCursorWorkspaceMcpConfigPath('/proj'), path.join('/proj', '.cursor', 'mcp.json'));
});

test('Devin Desktop config path per platform', () => {
  assert.equal(m.getDevinMcpConfigPath({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u'), 'C:\\Users\\u\\AppData\\Roaming\\devin\\mcp_config.json');
  assert.equal(m.getDevinMcpConfigPath({}, 'win32', 'C:\\Users\\u'), path.win32.join('C:\\Users\\u', 'AppData', 'Roaming', 'devin', 'mcp_config.json'));
  assert.equal(m.getDevinMcpConfigPath({}, 'darwin', '/Users/u'), path.join('/Users/u', '.config', 'devin', 'mcp_config.json'));
  assert.equal(m.getDevinMcpConfigPath({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/u'), path.join('/xdg', 'devin', 'mcp_config.json'));
});

test('Windsurf config path from before the rename', () => {
  assert.equal(m.getLegacyWindsurfMcpConfigPath('/h', 'Windsurf'), path.join('/h', '.codeium', 'windsurf', 'mcp_config.json'));
  assert.equal(m.getLegacyWindsurfMcpConfigPath('/h', 'Windsurf - Next'), path.join('/h', '.codeium', 'windsurf-next', 'mcp_config.json'));
});

test('entries: Cursor has type stdio, Devin Desktop has none', () => {
  assert.deepEqual(m.buildCursorMcpServerEntry(npx), { type: 'stdio', ...npx });
  assert.deepEqual(m.buildDevinMcpServerEntry(npx), npx);
  assert.deepEqual(JSON.parse(m.buildMcpServersSnippet('MDZip', npx)), { mcpServers: { MDZip: npx } });
});

test('Cursor extension API payload always has args and env', () => {
  assert.deepEqual(m.buildCursorExtensionServerConfig('MDZip', '/app/Cursor', ['/ext/dist/mdz-mcp-server.js'], { ELECTRON_RUN_AS_NODE: '1' }), {
    name: 'MDZip',
    server: { command: '/app/Cursor', args: ['/ext/dist/mdz-mcp-server.js'], env: { ELECTRON_RUN_AS_NODE: '1' } },
  });
});

test('upsert keeps other servers in a Cursor mcp.json', () => {
  const existing = JSON.stringify({ mcpServers: { other: { command: 'x' } } });
  const result = upsertCopilotMcpServerConfig(existing, 'MDZip', 'mdzip', m.buildCursorMcpServerEntry(npx));
  const config = JSON.parse(result.text);
  assert.deepEqual(config.mcpServers.other, { command: 'x' });
  assert.deepEqual(config.mcpServers.MDZip, { type: 'stdio', ...npx });
  assert.equal(result.previous, undefined);
});
