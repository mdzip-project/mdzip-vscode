// The parts of the vscode API the language model tool adapter (src/mdzLanguageModelTools.ts)
// uses. Tests read what was registered from global.__vscodeLmMock.
const state = (global.__vscodeLmMock = global.__vscodeLmMock ?? { tools: new Map(), workspaceFolders: [] });

class MarkdownString {
  constructor(value) {
    this.value = value;
  }
}

class LanguageModelTextPart {
  constructor(value) {
    this.value = value;
  }
}

class LanguageModelToolResult {
  constructor(content) {
    this.content = content;
  }
}

module.exports = {
  MarkdownString,
  LanguageModelTextPart,
  LanguageModelToolResult,
  env: { appName: 'Mock VS Code' },
  lm: {
    registerTool(name, tool) {
      state.tools.set(name, tool);
      return { dispose: () => state.tools.delete(name) };
    },
  },
  workspace: {
    get workspaceFolders() {
      return state.workspaceFolders.map((fsPath) => ({ uri: { scheme: 'file', fsPath } }));
    },
  },
};
