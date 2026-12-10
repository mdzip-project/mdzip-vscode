// The MCP tools come from @mdzip/mcp-server: the bundled stdio server is its
// file, and VS Code chat registers its tools under the names package.json lists.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const tools = require('@mdzip/mcp-server/tools');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const adapter = require('../dist/test/mdzLanguageModelTools.cjs');
const lmMock = global.__vscodeLmMock;

let temp;

before(async () => {
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mdzip-vscode-mcp-')));
});

after(async () => {
  await fs.rm(temp, { recursive: true, force: true });
});

function payload(result) {
  return JSON.parse(result.content[0].value ?? result.content[0].text);
}

test('dist/mdz-mcp-server.js is the server from @mdzip/mcp-server', () => {
  const packaged = path.join(path.dirname(require.resolve('@mdzip/mcp-server/package.json')), 'dist', 'mdzip-mcp-server.js');
  assert.ok(fsSync.readFileSync(path.join(root, 'dist', 'mdz-mcp-server.js')).equals(fsSync.readFileSync(packaged)));
});

test('the bundled server starts over stdio and serves the package tools', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'dist', 'mdz-mcp-server.js')],
    cwd: root,
    stderr: 'pipe',
  });
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'mdzip-vscode-test', version: '0' }, { capabilities: {} });
  await client.connect(transport);
  try {
    assert.equal(client.getServerVersion().version, tools.version);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    assert.deepEqual(names, tools.listTools().map((tool) => tool.name));

    const archivePath = path.join(temp, 'stdio.mdz');
    const created = await client.callTool({
      name: 'mdz_create_archive',
      arguments: { archivePath, files: [{ path: 'index.md', content: '# Stdio\n' }] },
    });
    assert.notEqual(created.isError, true, created.content[0].text);
    const review = await client.callTool({ name: 'mdz_review_document', arguments: { archivePath } });
    assert.match(review.content.map((block) => block.text).join('\n'), /# Stdio/);
  } finally {
    await client.close();
  }
});

test('package.json languageModelTools lists every package tool under its chat name', async () => {
  const { languageModelTools } = await import('../scripts/sync-lm-tools.mjs');
  // Run node scripts/sync-lm-tools.mjs when this fails after updating @mdzip/mcp-server.
  assert.deepEqual(pkg.contributes.languageModelTools, languageModelTools());
  assert.deepEqual(
    pkg.contributes.languageModelTools.map((tool) => tool.name).sort(),
    tools.listTools().map((tool) => adapter.lmToolName(tool.name)).sort()
  );
  // Descriptions name the chat tools, not the MCP ones (which chat doesn't have).
  const mcpName = new RegExp(`(?<!mdzip_)\\b(${tools.listTools().map((tool) => tool.name).join('|')})\\b`);
  for (const tool of pkg.contributes.languageModelTools) {
    assert.doesNotMatch(JSON.stringify(tool), mcpName, tool.name);
  }
});

test('chat registers the package tools; writes ask first, reads do not', async () => {
  const disposables = adapter.registerMdzLanguageModelTools();
  try {
    assert.deepEqual([...lmMock.tools.keys()].sort(), pkg.contributes.languageModelTools.map((tool) => tool.name).sort());
    for (const { name } of tools.listTools()) {
      const prepared = await lmMock.tools.get(adapter.lmToolName(name)).prepareInvocation({ input: { archivePath: 'a.mdz', entryPath: 'x.md' } });
      assert.equal(prepared?.confirmationMessages !== undefined, !tools.isReadOnlyTool(name), name);
    }
  } finally {
    disposables.forEach((d) => d.dispose());
  }
});

test('chat tools run in process, and folder searches default to the workspace folders', async () => {
  const disposables = adapter.registerMdzLanguageModelTools();
  const invoke = (name, input) => lmMock.tools.get(name).invoke({ input }, {});
  try {
    const folder = path.join(temp, 'chat');
    await fs.mkdir(folder);
    const archivePath = path.join(folder, 'chat.mdz');
    const created = payload(await invoke('mdzip_create_archive', { archivePath, files: [{ path: 'index.md', content: '# Chat\n\nfindme\n' }] }));
    const hash = created.files.find((file) => file.path === 'index.md').entryHash;
    await invoke('mdzip_edit_text', { archivePath, entryPath: 'index.md', expectedEntryHash: hash, oldText: 'findme', newText: 'found it' });
    assert.equal(payload(await invoke('mdzip_validate', { archivePath })).isValid, true);

    lmMock.workspaceFolders = [folder];
    const found = payload(await invoke('mdzip_find_archives', {}));
    assert.deepEqual(found.archives.map((archive) => archive.path), [archivePath]);
    const searched = payload(await invoke('mdzip_search_text', { query: 'found it' }));
    assert.equal(searched.matches.length, 1);

    // An error comes back as the tool's error result, not a thrown error.
    const failed = payload(await invoke('mdzip_read_text', { archivePath: path.join(temp, 'missing.mdz') }));
    assert.ok(failed.error.code);
  } finally {
    lmMock.workspaceFolders = [];
    disposables.forEach((d) => d.dispose());
  }
});
