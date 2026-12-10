// The standalone MCP server entry that the Codex, Claude Code and Copilot setup commands write.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { STANDALONE_MCP_PACKAGE, standaloneMcpServerConfig } = require('../dist/test/standaloneMcpServer.cjs');
const { buildCopilotMcpServerEntry } = require('../dist/test/copilotMcpConfig.cjs');

test('runs npx -y @mdzip/mcp-server, through cmd /c on Windows', () => {
  assert.equal(STANDALONE_MCP_PACKAGE, '@mdzip/mcp-server');
  assert.deepEqual(standaloneMcpServerConfig('win32'), { type: 'stdio', command: 'cmd', args: ['/c', 'npx', '-y', '@mdzip/mcp-server'] });
  assert.deepEqual(standaloneMcpServerConfig('darwin'), { type: 'stdio', command: 'npx', args: ['-y', '@mdzip/mcp-server'] });
  assert.deepEqual(standaloneMcpServerConfig('linux'), standaloneMcpServerConfig('darwin'));
});

test('the Copilot entry is the standalone server', () => {
  assert.deepEqual(buildCopilotMcpServerEntry(standaloneMcpServerConfig('win32')), {
    type: 'local',
    command: 'cmd',
    args: ['/c', 'npx', '-y', '@mdzip/mcp-server'],
    tools: ['*'],
  });
});
