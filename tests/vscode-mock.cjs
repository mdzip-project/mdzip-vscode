'use strict';
// Minimal VS Code API mock for unit tests.
// Uses global.__vscodeMockFiles (a Map<string, Uint8Array>) as the in-memory
// file system so tests can seed it before importing the bundle.

function files() {
  return (global.__vscodeMockFiles = global.__vscodeMockFiles ?? new Map());
}

// Modification times, bumped on every mock write. Tests that change a file
// "from outside" call global.__vscodeMockTouch(path) as a real write would.
function mtimes() {
  return (global.__vscodeMockMtimes = global.__vscodeMockMtimes ?? new Map());
}
global.__vscodeMockClock = global.__vscodeMockClock ?? 1;
global.__vscodeMockTouch = global.__vscodeMockTouch ?? ((key) => {
  global.__vscodeMockClock += 1;
  mtimes().set(key, global.__vscodeMockClock);
});

// File system watchers created by the code under test; tests fire their
// callbacks with global.__vscodeMockFireWatchers('change' | 'create').
global.__vscodeMockWatchers = global.__vscodeMockWatchers ?? [];
global.__vscodeMockFireWatchers = global.__vscodeMockFireWatchers ?? ((kind = 'change') => {
  for (const watcher of global.__vscodeMockWatchers) {
    if (watcher.disposed) continue;
    for (const cb of watcher[kind]) cb();
  }
});

function readOnlyFiles() {
  return (global.__vscodeMockReadOnlyFiles = global.__vscodeMockReadOnlyFiles ?? new Set());
}

// Shared between the bundle's copy of this mock and the test's (see
// TabInputCustom below), so `instanceof vscode.Uri` works across them.
const Uri = (global.__vscodeMockUri = global.__vscodeMockUri ?? class Uri {
  constructor(scheme, path, authority = '') {
    this.scheme = scheme;
    this.authority = authority;
    this.path = path;
    this.fsPath = path;
  }

  static from({ scheme, authority = '', path = '' }) {
    return new Uri(scheme, path, authority);
  }

  static joinPath(base, ...segments) {
    const parts = [];
    for (const part of [base.path, ...segments].join('/').split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return new Uri(base.scheme, `/${parts.join('/')}`, base.authority);
  }

  static file(p) {
    return new Uri('file', p.replace(/\\/g, '/'));
  }

  // Inverse of toString() below (`scheme://path`).
  static parse(value) {
    const match = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(value);
    return match ? new Uri(match[1], match[2]) : new Uri('file', value);
  }

  toString() {
    return `${this.scheme}://${this.authority}${this.path}`;
  }

  with(changes) {
    return new Uri(this.scheme, changes.path ?? this.path, this.authority);
  }
});

class Disposable {
  constructor(callOnDispose) {
    this._callOnDispose = callOnDispose;
  }

  dispose() {
    this._callOnDispose?.();
  }
}

// --- tree views (used by the MDZip Contents view tests) ---
class TreeItem {
  constructor(label, collapsibleState = 0) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

class ThemeIcon {
  constructor(id) {
    this.id = id;
  }
}

// Commands run by the code under test, as [command, ...args].
global.__vscodeMockExecutedCommands = global.__vscodeMockExecutedCommands ?? [];
global.__vscodeMockRegisteredCommands = global.__vscodeMockRegisteredCommands ?? new Map();

class EventEmitter {
  constructor() {
    this._listeners = [];
    this.event = (listener) => {
      this._listeners.push(listener);
      return { dispose: () => { this._listeners = this._listeners.filter(l => l !== listener); } };
    };
  }

  fire(data) {
    for (const l of this._listeners) {
      l(data);
    }
  }

  dispose() {
    this._listeners = [];
  }
}

class RelativePattern {
  constructor(base, pattern) {
    this.base = base;
    this.pattern = pattern;
  }
}

// --- status bar / tab model (used by the stats status bar tests) ---
// Tests drive it through globals: set global.__vscodeMockActiveTab to a
// { input } (or undefined) and call global.__vscodeMockFireTabChange().
class MarkdownString {
  constructor(value) {
    this.value = value;
  }
}

// The bundle under test and the test file each load their own copy of this
// mock, so anything they must agree on (instanceof, the listener set) lives on
// a global shared between the copies.
const TabInputCustom = (global.__vscodeMockTabInputCustom = global.__vscodeMockTabInputCustom
  ?? class TabInputCustom {
    constructor(uri, viewType) {
      this.uri = uri;
      this.viewType = viewType;
    }
  });

const TabInputText = (global.__vscodeMockTabInputText = global.__vscodeMockTabInputText
  ?? class TabInputText {
    constructor(uri) {
      this.uri = uri;
    }
  });

const tabListeners = (global.__vscodeMockTabListeners = global.__vscodeMockTabListeners ?? new Set());
global.__vscodeMockFireTabChange = () => {
  for (const listener of [...tabListeners]) listener();
};
global.__vscodeMockStatusBarItems = global.__vscodeMockStatusBarItems ?? [];

async function mockPrompt(kind, options) {
  (global.__vscodeMockPrompts = global.__vscodeMockPrompts ?? []).push({ kind, ...options });
  const answers = global.__vscodeMockAnswers ?? [];
  // Errors and notifications don't take an answer from the queue.
  if (kind === 'error' || kind === 'info') return undefined;
  const answer = answers.shift();
  return typeof answer === 'function' ? answer({ kind, ...options }) : answer;
}

class DataTransferItem {
  constructor(value) {
    this.value = value;
  }
  async asString() {
    return typeof this.value === 'string' ? this.value : JSON.stringify(this.value);
  }
  asFile() {
    return undefined;
  }
}

class DataTransfer {
  constructor() {
    this.items = new Map();
  }
  get(mime) {
    return this.items.get(mime);
  }
  set(mime, item) {
    this.items.set(mime, item);
  }
  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }
}

const window = {
  createStatusBarItem(id, alignment, priority) {
    const item = {
      id,
      alignment,
      priority,
      name: undefined,
      text: '',
      tooltip: undefined,
      accessibilityInformation: undefined,
      visible: false,
      disposed: false,
      show() { this.visible = true; },
      hide() { this.visible = false; },
      dispose() { this.disposed = true; this.visible = false; },
    };
    global.__vscodeMockStatusBarItems.push(item);
    return item;
  },
  // Tests set global.__vscodeMockAllTabs to the tabs open in any group (default: the active one).
  createTreeView(id, options) {
    const view = {
      id, options, title: undefined, description: undefined, message: undefined, visible: true, selection: [],
      async reveal(element, revealOptions) { (view.revealed = view.revealed ?? []).push({ element, revealOptions }); if (revealOptions?.select) view.selection = [element]; },
      onDidChangeVisibility() { return { dispose() {} }; },
      dispose() {},
    };
    (global.__vscodeMockTreeViews = global.__vscodeMockTreeViews ?? []).push(view);
    return view;
  },
  // Dialogs and notifications (archive manager tests): each call is recorded in
  // global.__vscodeMockPrompts; the answer comes from global.__vscodeMockAnswers
  // (a queue of values, or functions given the prompt), else undefined.
  showInputBox: (options) => mockPrompt('inputBox', options),
  showQuickPick: (items, options) => mockPrompt('quickPick', { items, ...options }),
  showWarningMessage: (message, ...rest) => mockPrompt('warning', { message, rest }),
  showErrorMessage: (message, ...rest) => mockPrompt('error', { message, rest }),
  showInformationMessage: (message, ...rest) => mockPrompt('info', { message, rest }),
  showOpenDialog: (options) => mockPrompt('openDialog', options),
  showSaveDialog: (options) => mockPrompt('saveDialog', options),
  async withProgress(options, task) {
    (global.__vscodeMockProgress = global.__vscodeMockProgress ?? []).push(options.title);
    return task({ report() {} }, { isCancellationRequested: false, onCancellationRequested() { return { dispose() {} }; } });
  },
  setStatusBarMessage(message) {
    (global.__vscodeMockStatusMessages = global.__vscodeMockStatusMessages ?? []).push(message);
    return { dispose() {} };
  },
  tabGroups: {
    async close() {},
    get activeTabGroup() {
      return { activeTab: global.__vscodeMockActiveTab };
    },
    get all() {
      const tabs = global.__vscodeMockAllTabs ?? (global.__vscodeMockActiveTab ? [global.__vscodeMockActiveTab] : []);
      return [{ tabs }];
    },
    onDidChangeTabs(listener) {
      tabListeners.add(listener);
      return { dispose: () => tabListeners.delete(listener) };
    },
    onDidChangeTabGroups(listener) {
      tabListeners.add(listener);
      return { dispose: () => tabListeners.delete(listener) };
    },
  },
};

class CancellationError extends Error {
  constructor() {
    super('Canceled');
    this.name = 'Canceled';
  }
}

module.exports = {
  Uri,
  CancellationError,
  EventEmitter,
  RelativePattern,
  MarkdownString,
  TabInputCustom,
  TabInputText,
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  Disposable,
  TreeItem,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon,
  FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
  FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
  window,
  commands: {
    async executeCommand(command, ...args) {
      global.__vscodeMockExecutedCommands.push([command, ...args]);
      return global.__vscodeMockRegisteredCommands.get(command)?.(...args);
    },
    registerCommand(command, callback) {
      global.__vscodeMockRegisteredCommands.set(command, callback);
      return { dispose: () => global.__vscodeMockRegisteredCommands.delete(command) };
    },
  },
  DataTransferItem,
  DataTransfer,
  env: {
    clipboard: {
      async writeText(text) {
        global.__vscodeMockClipboard = text;
      },
    },
  },
  FilePermission: { Readonly: 1 },
  workspace: {
    fs: {
      isWritableFileSystem() {
        return true;
      },
      async readFile(uri) {
        const key = uri.path ?? uri.fsPath;
        const data = files().get(key);
        if (!data) {
          const err = new Error(`File not found: ${key}`);
          err.code = 'FileNotFound';
          throw err;
        }
        return data;
      },
      async writeFile(uri, bytes) {
        const key = uri.path ?? uri.fsPath;
        files().set(key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        global.__vscodeMockTouch(key);
      },
      async delete(uri) {
        files().delete(uri.path ?? uri.fsPath);
      },
      async stat(uri) {
        const key = uri.path ?? uri.fsPath;
        const data = files().get(key);
        if (!data) {
          const err = new Error(`File not found: ${key}`);
          err.code = 'FileNotFound';
          throw err;
        }
        return {
          type: 1,
          ctime: 0,
          mtime: mtimes().get(key) ?? 0,
          size: data.length,
          permissions: readOnlyFiles().has(key) ? 1 : undefined,
        };
      },
    },
    createFileSystemWatcher(pattern) {
      const watcher = {
        pattern,
        change: [],
        create: [],
        delete: [],
        disposed: false,
        onDidChange(cb) { watcher.change.push(cb); return { dispose() {} }; },
        onDidCreate(cb) { watcher.create.push(cb); return { dispose() {} }; },
        onDidDelete(cb) { watcher.delete.push(cb); return { dispose() {} }; },
        dispose() { watcher.disposed = true; },
      };
      global.__vscodeMockWatchers.push(watcher);
      return watcher;
    },
  },
};
