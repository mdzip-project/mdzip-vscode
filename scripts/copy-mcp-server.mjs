// Copies the MCP server from @mdzip/mcp-server into dist/, where the extension
// registers it with VS Code and the MCP config writers point other agents at it.
// The file name stays dist/mdz-mcp-server.js, which existing configs and the
// launcher script already use. Its third-party notices ship beside it.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = path.dirname(require.resolve('@mdzip/mcp-server/package.json'));
const { version } = require('@mdzip/mcp-server/package.json');

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.copyFileSync(path.join(packageDir, 'dist', 'mdzip-mcp-server.js'), path.join(root, 'dist', 'mdz-mcp-server.js'));
fs.copyFileSync(path.join(packageDir, 'dist', 'THIRD_PARTY_NOTICES.md'), path.join(root, 'dist', 'mdz-mcp-server-THIRD_PARTY_NOTICES.md'));
console.log(`dist/mdz-mcp-server.js: @mdzip/mcp-server ${version}`);
