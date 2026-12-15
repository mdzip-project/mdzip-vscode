import * as path from 'path';
import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', timeout: 30000, color: true });
  mocha.addFile(path.resolve(__dirname, 'save.test.js'));
  mocha.addFile(path.resolve(__dirname, 'mcp-config.test.js'));
  mocha.addFile(path.resolve(__dirname, 'claude-mcp-config.test.js'));
  mocha.addFile(path.resolve(__dirname, 'archive-entry.test.js'));
  mocha.addFile(path.resolve(__dirname, 'git-textconv.test.js'));
  mocha.addFile(path.resolve(__dirname, 'archive-entry-images.test.js'));
  mocha.addFile(path.resolve(__dirname, 'contents-show-document.test.js'));
  mocha.addFile(path.resolve(__dirname, 'search-in-archive.test.js'));

  return new Promise((resolve, reject) => {
    mocha.run(failures => {
      if (failures > 0) {
        reject(new Error(`${failures} tests failed.`));
      } else {
        resolve();
      }
    });
  });
}
