'use strict';
// Tests for the GitHub Copilot app / Copilot CLI MCP config writer (mdzip-vscode#27).
// Bundle built by: npm run bundle:test-copilot-mcp-config

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  getCopilotConfigDir,
  getCopilotMcpConfigPath,
  buildCopilotMcpServerEntry,
  buildCopilotMcpConfigSnippet,
  upsertCopilotMcpServerConfig,
} = require('../dist/test/copilotMcpConfig.cjs');

const HOME = path.join(path.sep, 'home', 'user');
const LAUNCHER = { type: 'stdio', command: 'node', args: ['C:\\Users\\Me\\AppData\\Roaming\\Code\\User\\globalStorage\\x\\mdzip-mcp-launcher.cjs'] };
const ENTRY = buildCopilotMcpServerEntry(LAUNCHER);

test('config path is ~/.copilot/mcp-config.json, or under COPILOT_HOME', () => {
  assert.equal(getCopilotConfigDir({}, HOME), path.join(HOME, '.copilot'));
  assert.equal(getCopilotMcpConfigPath({}, HOME), path.join(HOME, '.copilot', 'mcp-config.json'));
  assert.equal(getCopilotMcpConfigPath({ COPILOT_HOME: '/custom' }, HOME), path.join('/custom', 'mcp-config.json'));
  assert.equal(getCopilotConfigDir({ COPILOT_HOME: '  ' }, HOME), path.join(HOME, '.copilot'));
});

test('entry uses Copilot\'s local-server shape with every tool enabled', () => {
  assert.deepEqual(ENTRY, { type: 'local', command: 'node', args: LAUNCHER.args, tools: ['*'] });
  assert.notEqual(ENTRY.args, LAUNCHER.args, 'args are copied, not shared');
});

test('snippet uses the mcpServers key, not VS Code\'s servers key', () => {
  const parsed = JSON.parse(buildCopilotMcpConfigSnippet('MDZip', ENTRY));
  assert.deepEqual(Object.keys(parsed), ['mcpServers']);
  assert.deepEqual(parsed.mcpServers.MDZip, ENTRY);
});

test('creates a new config from an empty file', () => {
  for (const text of ['', '  \n']) {
    const result = upsertCopilotMcpServerConfig(text, 'MDZip', 'mdzip', ENTRY);
    assert.deepEqual(JSON.parse(result.text), { mcpServers: { MDZip: ENTRY } });
    assert.equal(result.previous, undefined);
    assert.equal(result.unchanged, false);
    assert.ok(result.text.endsWith('\n'));
  }
});

test('keeps other servers and top-level keys', () => {
  const existing = JSON.stringify({
    mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'], tools: ['*'] } },
    other: 1,
  });
  const config = JSON.parse(upsertCopilotMcpServerConfig(existing, 'MDZip', 'mdzip', ENTRY).text);
  assert.equal(config.other, 1);
  assert.deepEqual(Object.keys(config.mcpServers), ['playwright', 'MDZip']);
  assert.equal(config.mcpServers.playwright.command, 'npx');
});

test('reports an existing, different MDZip entry so the caller can ask before replacing it', () => {
  const npxEntry = { type: 'stdio', command: 'cmd', args: ['/c', 'npx', '-y', '@mdzip/mcp-server'], tools: ['*'] };
  const result = upsertCopilotMcpServerConfig(JSON.stringify({ mcpServers: { MDZip: npxEntry } }), 'MDZip', 'mdzip', ENTRY);
  assert.deepEqual(result.previous, npxEntry);
  assert.equal(result.unchanged, false);
  assert.deepEqual(JSON.parse(result.text).mcpServers.MDZip, ENTRY);
});

test('an identical entry is unchanged', () => {
  const result = upsertCopilotMcpServerConfig(JSON.stringify({ mcpServers: { MDZip: ENTRY } }), 'MDZip', 'mdzip', ENTRY);
  assert.equal(result.unchanged, true);
});

test('replaces the legacy lowercase key', () => {
  const result = upsertCopilotMcpServerConfig(JSON.stringify({ mcpServers: { mdzip: ENTRY } }), 'MDZip', 'mdzip', ENTRY);
  assert.deepEqual(result.previous, ENTRY);
  assert.equal(result.unchanged, false, 'the legacy key still has to be removed');
  assert.deepEqual(Object.keys(JSON.parse(result.text).mcpServers), ['MDZip']);
});

test('keeps CRLF line endings and tolerates a BOM', () => {
  const existing = '\uFEFF{\r\n  "mcpServers": {}\r\n}\r\n';
  const { text } = upsertCopilotMcpServerConfig(existing, 'MDZip', 'mdzip', ENTRY);
  assert.ok(text.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(text));
  assert.deepEqual(JSON.parse(text).mcpServers.MDZip, ENTRY);
});

test('refuses to rewrite a file it cannot read', () => {
  assert.throws(() => upsertCopilotMcpServerConfig('{ not json', 'MDZip', 'mdzip', ENTRY));
  assert.throws(() => upsertCopilotMcpServerConfig('[]', 'MDZip', 'mdzip', ENTRY));
  assert.throws(() => upsertCopilotMcpServerConfig('{"mcpServers": []}', 'MDZip', 'mdzip', ENTRY));
  assert.throws(() => upsertCopilotMcpServerConfig('{"mcpServers": "x"}', 'MDZip', 'mdzip', ENTRY));
});
