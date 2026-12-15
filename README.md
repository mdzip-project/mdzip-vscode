# MDZip VS Code Extension

Visual Studio Code extension to edit MDZip (`.mdz`) files — Markdown plus its images in one portable file — with live preview. It also opens plain Markdown (`.md`) files in the same editor as an **Open With** choice.

## Features

- **Open `.mdz` files** directly in VS Code - the extension registers as the default editor for all `*.mdz` files.
- **Open With support for `.md`** - appears as an optional editor choice in **Open With...** for Markdown files without replacing the default Markdown editor. Markdown files open in preview/edit mode; packaged image and manifest-title features still require `.mdz`.
- **Rendered preview + source editing** - switch between Preview and Edit, or use Split mode for side-by-side editing and rendering.
- **Toolbar layout toggles** - icon-based `Preview`, `Edit`, and `Split` controls with tooltip and keyboard-focus support.
- **Image paste support** - pasted images are added to the archive and inserted into Markdown automatically.
- **Document title editing** - set the package title from the toolbar.
- **Archive contents browser** - browse Markdown, text, image, and binary entries inside `.mdz` archives.
- **MDZip Contents view** - an Explorer sidebar view listing the files inside the active `.mdz`; click a document to show it in the archive's MDZip editor tab, or any other file to open it in whichever VS Code editor handles its type, or add, rename, move, delete and extract files there.
- **Git-aware diffs** - compare document Markdown or the whole archive against Git base.
- **Merge conflict resolution** - resolve the conflicts a Git merge leaves in an `.mdz` with the MDZip merge driver: a tree of the archive's files, and Incoming and Current side by side over the result, as in VS Code's merge editor.
- **Search inside archives** - **MDZip: Search MDZip Archives** finds text in the Markdown documents of every `.mdz` in the workspace and lists the matches by archive and document; click one to open it.
- **Archive extraction** - unpack an `.mdz` archive to a folder when you need loose files.
- **Full save / Save As / Revert** - honors the standard VS Code document lifecycle.
- **Template-based new documents** - create a fresh `.mdz` archive from built-in or custom templates using the Command Palette or folder context menu.
- **Markdown conversion** - convert a `.md` file to an adjacent `.mdz`.
- **Bundled MCP server** - let compatible AI agents inspect `.mdz` archives without extracting image files to disk, and publish workspace, user, or Codex MCP config on demand.

## Requirements

- VS Code 1.95 or later.
- Editors built on VS Code (VSCodium, Cursor, Devin Desktop and similar) can install it from [Open VSX](https://open-vsx.org/extension/mdzip-project/mdzip-vscode). They need to be based on VS Code 1.95 or later too.
- The built-in MCP server is set up automatically in VS Code 1.101 or later, and its tools appear in VS Code's chat where that supports language model tools. Elsewhere, set it up with the MDZip MCP commands, or point your editor's MCP settings at it (**MDZip: Copy MCP Server Config Snippet**).

## Usage

### Opening an existing `.mdz` file

Click any `.mdz` file in Explorer to open it. The editor opens in **Preview** mode by default.

- Click **Preview** to use rendered Markdown view.
- Click **Edit** to work in raw Markdown source.
- Click **Split** to keep one pane in Preview and one in Edit.
- Use the **MDZip Contents** view in the Explorer sidebar to browse and manage the files packaged inside the archive.

### Saving changes

Save with <kbd>Ctrl+S</kbd> or <kbd>Cmd+S</kbd> on macOS. The extension rewrites the active editable text entry inside the archive and keeps the archive bytes in sync with VS Code's custom document lifecycle.

### Creating a new `.mdz` document

Open the Command Palette (<kbd>Ctrl+Shift+P</kbd>) and run:

```text
MDZip: New .mdz file...
```

Pick `Default document`, `Agile Story`, or a configured custom template. The command is also available from the Explorer folder context menu.

Custom templates can come from folders configured with `MDZip: Configure Template Folder`. Template folders may include Markdown, images, supporting files, and an optional `template.config.json` with prompted parameters:

```json
{
  "parameters": [
    {
      "name": "Story ID",
      "variable": "story_id",
      "description": "Ticket or work item identifier",
      "pattern": "[A-Za-z]+-[0-9]+"
    }
  ]
}
```

Use placeholders such as `{title}`, `{filename}`, `{date}`, `{datetime}`, and configured parameter variables inside template Markdown or file paths.

Every new `.mdz` gets an `AGENTS.md` guide for AI coding agents by default. A folder template opts out with `"includeAgents": false` in `template.config.json` (a folder template that already ships its own top-level `AGENTS.md` is left as-is either way); a single-file Markdown template opts out with `mdzipIncludeAgents: false` in a leading `---` frontmatter block, which is stripped before the file becomes the document:

```markdown
---
mdzipIncludeAgents: false
---
# {title}

Start writing here.
```

### Converting Markdown to MDZip

Select a `.md` file and run:

```text
MDZip: Convert .md To .mdz
```

The extension writes `<name>.mdz` beside the source file and opens it in the MDZip editor.

### Adding files to an archive

- **Right-click a folder** in the MDZip editor's file tree (or its empty space, for the top level) and choose **Add Files…**.
- **Drag files onto the file tree** from Windows Explorer or from VS Code's own Explorer. **Hold Shift while you drag**: without it, VS Code opens the file itself instead of dropping it into the MDZip editor.
- **Paste or drop an image** into the Markdown source to add it and insert a link.

Then save the archive. Folders aren't added, and files over 100 MB dragged from VS Code's Explorer are skipped, with a warning.

### Opening a file from the archive in another VS Code editor

Right-click a file in the MDZip editor's file tree and choose **Open in VS Code Editor** (or run **MDZip: Open File from Archive**). In Cursor, VSCodium and other editors built on VS Code, the menu item uses that editor's name, such as **Open in Cursor Editor**. The file opens straight from the archive, in whichever editor VS Code uses for its type, including editors from other extensions:

- a draw.io diagram (`.drawio.svg`, `.drawio`) in the [Draw.io Integration](https://marketplace.visualstudio.com/items?itemName=hediet.vscode-drawio) extension;
- a `.pdf` in a PDF viewer extension, such as [vscode-pdf](https://marketplace.visualstudio.com/items?itemName=tomoki1207.pdf);
- the document's Markdown (`.md`) in the text editor, or in another Markdown editor extension you've installed: right-click the tab and choose **Reopen Editor With...**, or make it the default for `*.md` with the `workbench.editorAssociations` setting;
- a `.json`, `.csv` or `.svg` in the text editor, and images in the image preview;
- the archive's `manifest.json` in the JSON editor, checked against the MDZip manifest schema. **MDZip: Edit Manifest as JSON** opens it directly; it's also in the MDZip editor's **...** menu and an `.mdz` file's Explorer menu. Custom fields are saved exactly as you write them. JSON that doesn't parse isn't saved, and an invalid `entryPoint` or `spec.version` asks first.

The **MDZip Contents** view in the Explorer sidebar does the same with one click: while an `.mdz` is open in the MDZip editor, or one of its files is open in another editor, it lists the archive's files (the main document first). Clicking a Markdown document shows it in the archive's MDZip editor tab (or opens it in the Markdown editor you picked with **MDZip: Choose Editor for Archive Documents...**), and the view keeps the document that tab shows selected (**Open in Separate Tab** opens one on its own); any other file opens in its own editor. Its title bar has a Home button for the entry point, and a **+** menu that adds documents, folders and files, or the archive's **README.md** and **AGENTS.md**. Clicking `manifest.json` shows the manifest form in the MDZip tab (**Edit Manifest as JSON** on its menu opens the JSON editor), and images no document uses are marked **unused**, with **Remove Unused Image** on their menu. The MDZip editor itself has no contents pane in VS Code; this view replaces it. It follows the active tab and refreshes when the archive changes on disk.

It also manages the archive's files. The view's title bar has **New Document...**, **New Folder...** and **Add Files...**; right-click a file or folder for **Rename...** (F2), **Move to...**, **Delete** (Del), **Make Entry Point**, **Copy Path** and **Extract...**. Drag items within the view to move them, or drag files and folders in from the Explorer to add them. Renaming or moving a file updates the links to it in the archive's documents, and `manifest.json` when it's the entry point or the cover. Delete asks first and lists the documents that link to what you're deleting.

The tab is titled with the file's name, and the breadcrumb shows the archive and the folders inside it. Saving writes that one file back into the archive and leaves everything else in it unchanged; an MDZip editor open on the same archive reloads to show the change.

- **Unsaved changes in the MDZip editor:** save them first. Opening a file asks to, and a save from the other editor is refused until you do, so neither editor overwrites the other's changes.
- **Read-only archives** (a read-only file, or a version from git) open their files read-only.
- **Extensions that only open files on disk** can't open files inside an archive. Draw.io Integration, vscode-pdf and DOCX Viewer work; others may not.

### Searching inside archives

VS Code's Search view doesn't look inside `.mdz` files, and extensions can't add results to it. Run **MDZip: Search MDZip Archives** instead: it searches every Markdown document in every `.mdz` in the workspace (plain text or a regular expression, with the buttons in the search box for case and regex) and shows the matches in an **MDZip Search** view in the Explorer as they come in, by archive, document and line. Click a match to open its document in the MDZip editor at the heading above it, or use **Open as Text at Line** to open the document in a text editor at the exact line. Archives are found as the Search view finds files, skipping `files.exclude` and `search.exclude`; nothing is indexed or extracted. Damaged or oversized archives are listed as skipped. The view's buttons search again, cancel and clear. To search one archive only, use the search button in the **MDZip Contents** view's title bar, or **MDZip: Search in This Archive** on an `.mdz` file's Explorer menu.

### Resolving merge conflicts

Git can't merge a ZIP file, so when two branches change the same `.mdz`, a merge normally stops with a conflict and leaves your whole version in place. The MDZip merge driver, `mdz merge` from the [MDZip CLI](https://github.com/mdzip-project/mdzip-cli#installation), merges the documents inside the archive instead: changes to different parts merge cleanly, and overlapping changes get conflict markers inside that document.

1. Install the MDZip CLI, then run **MDZip: Set Up the Merge Driver for .mdz Files** once in each clone. It sets up the driver in the clone's Git config and adds `*.mdz merge=mdz diff=mdz` to `.gitattributes`. Commit `.gitattributes` so the repository uses it.
2. When a merge leaves conflicts in an `.mdz`, click it under **Merge Changes** in Source Control (or open it, or run **Resolve Merge Conflicts**). A tree lists the archive's files: ● has conflicts, ◐ needs a choice, ↺ is a choice the merge made that's worth a look, ✓ merged. For a document, Incoming (the branch you're merging in) and Current (your branch) sit side by side over the result, which you can edit, as in VS Code's own merge editor. Tick the checkbox beside a change to take it; ticking both sides of a conflict keeps both, in the order you ticked them. The panes scroll together and line up change by change (word wrap is off there so they stay level). **Take All Incoming** / **Take All Current** tick a whole side, and each conflict in the result has **Accept Incoming**, **Accept Current**, **Accept Both** and **Use Original**. An image both branches replaced gets **Take Incoming** / **Keep Current**, a file one branch deleted **Keep it** / **Delete it**, and document properties both changed **Take Incoming** / **Take Current**. Each change is saved to the file straight away.
3. Click **Complete Merge** (`git add`), then commit the merge. If conflicts remain, it asks first.

**Merge Again (Undo Conflict Resolutions)** puts the conflicts back. If Git couldn't merge the archive (the driver wasn't set up), the panel offers to keep your version or theirs, compare the two, or set up the driver and merge again. The panel works for a conflicted `.md` file too.

GitHub's and Azure DevOps' merge buttons don't run the driver, so merge branches that both changed an `.mdz` on your machine.

### Troubleshooting image rendering

If a Markdown image does not render in Preview, verify that the Markdown path exactly matches an image path inside the archive, including filename and extension. The renderer resolves archive-relative paths exactly.

Images loaded from `https://` URLs aren't shown by default, because loading one tells its server that the document was opened. To show them, as VS Code's own Markdown preview does, turn on the `mdzip.remoteImages` setting. The change applies to editors opened after it. Plain `http://` images are always blocked.

## Settings

Open **Settings** and search for `mdzip`, or add these to `settings.json`:

| Setting | Default | What it does |
|---|---|---|
| `mdzip.previewWidth` | `"default"` | Width of the rendered page: `"narrow"`, `"default"`, `"wide"` (650 / 900 / 1200px at 100% zoom, scaling with zoom) or `"full"` (fills the preview pane). The page width button in the editor toolbar changes it, and every open editor follows. |
| `mdzip.openDocumentsIn` | `"mdzip"` | The editor an archive's Markdown documents open in, for a click on one in the **MDZip Contents** view and for an `.mdz` opened from the Explorer (which opens its entry point). **MDZip: Choose Editor for Archive Documents...** lists the installed ones and sets it: `"mdzip"` is the MDZip editor, `"vscode"` the editor VS Code uses for `.md` files (its text editor when that is MDZip's own), `"default"` VS Code's text editor, and any other value the id of an installed Markdown editor. Saving writes the document back into the archive. An editor that reads and writes the disk itself can't open a document inside an archive, so Syncfusion's Markdown editor isn't listed and MDZip warns about others it notices. **Open in MDZip Editor** in the MDZip Contents view still opens the MDZip editor, and `manifest.json` still opens in its form. |
| `mdzip.navigationPane` | `false` | Show the MDZip editor's own contents pane on the left of the editor, as before 1.8.0. The **MDZip Contents** view in the Explorer does the same job. Applies to editors opened after the change. |
| `mdzip.remoteImages` | `false` | Show images loaded from `https://` URLs in the editor and diff view. Off by default, because loading a remote image tells its server that the document was opened. Plain `http://` images are always blocked. Applies to editors opened after the change. |
| `mdzip.search.maxArchives` | `5000` | Most `.mdz` files **Search MDZip Archives** looks in. |
| `mdzip.search.maxResults` | `2000` | Most matches it shows; the search stops there. |
| `mdzip.templates.path` | `""` | Primary folder containing MDZip templates. Relative paths beginning with `./` or `../` resolve from the first workspace folder. |
| `mdzip.templates.additionalPaths` | `[]` | Additional template folders, resolved the same way. |

## Commands

- `MDZip: New .mdz file...`
- `MDZip: Configure Template Folder`
- `MDZip: Open Templates Folder`
- `MDZip: Convert .md To .mdz`
- `MDZip: Compare Markdown`
- `MDZip: Compare Document Markdown with Git Base`
- `MDZip: Compare Archive Contents with Git Base`
- `MDZip: Compare Rendered Markdown with Git Base` (for `.md` files)
- `MDZip: Compare Markdown with Saved` (an `.md` file's unsaved edits against the file on disk; no Git needed)
- `MDZip: Compare Markdown with File...` (an `.md` file against any other `.md` file)
- `MDZip: Open Text Diff` (title-bar button in the Compare Changes editor: VS Code's text diff of the same two versions)
- `MDZip: Resolve Merge Conflicts` (an `.mdz` or `.md` a Git merge left conflicted)
- `MDZip: Set Up the Merge Driver for .mdz Files`
- `MDZip: Merge Again (Undo Conflict Resolutions)`
- `MDZip: Copy MCP Server Config Snippet`
- `MDZip: Enable Workspace MCP Server`
- `MDZip: Enable User MCP Server`
- `MDZip: Enable Codex MCP Server`
- `MDZip: Enable GitHub Copilot App / CLI MCP Server`
- `MDZip: Copy GitHub Copilot App / CLI MCP Server Config Snippet`
- `MDZip: Open Getting Started`
- `MDZip: Open MCP Server Status`
- `MDZip: Open Extension Help`
- `MDZip: Open Documentation`
- `MDZip: Visit mdzip.org`
- `MDZip: Enable Workspace Agent Instructions`
- `MDZip: Extract to Folder`
- `MDZip: Open File from Archive`
- `MDZip: Edit Manifest as JSON`
- `MDZip: Search MDZip Archives`
- `MDZip: Search in This Archive`
- `MDZip: Choose Editor for Archive Documents...`

## Documentation

- Docs: [mdzip.org/spec.html](https://mdzip.org/spec.html)
- Website: [mdzip.org](https://mdzip.org)
- Format specification: [mdzip-project/mdzip-spec](https://github.com/mdzip-project/mdzip-spec)

## MCP Server

This extension ships a bundled MCP stdio server at `dist/mdz-mcp-server.js`. It allows compatible AI agents to inspect `.mdz` archives without extracting image files to disk. It's the standalone [MDZip MCP server](https://github.com/mdzip-project/mdzip-mcp) (`@mdzip/mcp-server`), included in the extension so there's nothing else to install. VS Code chat (Copilot Chat and similar) gets the same tools directly, named `mdzip_*` (`mdzip_review_document` and so on); write tools ask you before they run.

In VS Code builds that support MCP server definition providers, the bundled server is published automatically by the extension. In many cases, users do not need to edit `mcp.json`.

When VS Code prompts you to trust or start the bundled MDZip MCP server, approve the prompt. You can then run `MDZip: Open MCP Server Status` to inspect the server list, or `MDZip: Open Extension Help` to jump back to the extension details surface.

### Available MCP tools

- `mdz_review_document` - preferred first call for `.mdz` review, analysis, and summarization requests; returns markdown and referenced images together as MCP content.
- `mdz_find_archives` - finds `.mdz` files in a folder and its subfolders. In VS Code chat it searches the workspace folders when no folder is given.
- `mdz_list_entries` - lists archive entries; with `includeHashes`, also each entry's size and `entryHash`.
- `mdz_search_text` - searches the text in one `.mdz`, or in every `.mdz` in a folder (in VS Code chat, the workspace folders by default).
- `mdz_read_text` - reads a text entry such as `manifest.json` or `index.md`.
- `mdz_read_image` - returns an image as an MCP image payload; an SVG comes back as its source plus a PNG rendering the model can see.
- `mdz_read_markdown_embedded_images` - returns markdown with archive image links rewritten as data URLs.
- `mdz_validate` - checks an archive without changing it: format errors, links and images that point at nothing, images nothing uses.
- `upsert_canonical_document` - updates the manifest-first canonical Markdown document.
- `mdz_create_archive` - creates a new `.mdz` from a list of files (documents, images, diagrams, data) plus its title, mode and main document. The archive is checked before it's written, an existing file is only replaced when the agent asks to, and the standard `AGENTS.md` is added. Each file's `entryHash` comes back, ready for the next edit.
- `mdz_write_entry` - adds or replaces any other file in the archive: another Markdown document, an image, a diagram, a data file. Replacing a file requires the `entryHash` from the agent's last read, so a change made since (in the editor, say) is never silently overwritten. Several writes, edits and removals can be applied in one go, all or nothing.
- `mdz_edit_text` - replaces an exact piece of text in a text file, without sending the whole file, with the same `entryHash` check.
- `mdz_update_manifest` - changes the archive's title, mode, main document or other properties.
- `mdz_remove_entry` - removes a file, with the same `entryHash` check. The main document and `manifest.json` can't be removed.

The tools are developed in [mdzip-mcp](https://github.com/mdzip-project/mdzip-mcp); see its README for details.

### Optional setup commands

- `MDZip: Enable Workspace MCP Server` writes or updates `.vscode/mcp.json` for the current workspace.
- `MDZip: Enable User MCP Server` opens your user MCP configuration when possible and adds the MDZip server entry.
- `MDZip: Enable Codex MCP Server` adds the MDZip MCP server to Codex's `config.toml` (user or workspace).
- `MDZip: Enable GitHub Copilot App / CLI MCP Server` adds the server to `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`), which the GitHub Copilot desktop app and Copilot CLI both read. It asks before replacing a different MDZip entry that's already there.
- `MDZip: Enable Cursor MCP Server` adds the server to `~/.cursor/mcp.json` or the project's `.cursor/mcp.json`.
- `MDZip: Enable Devin Desktop (Windsurf) MCP Server` adds the server to Devin Desktop's `mcp_config.json`.
- `MDZip: Copy MCP Server Config Snippet` copies a manual config snippet for VS Code's `mcp.json` (workspace, user, or remote). It uses VS Code's `servers` key, so other apps don't read it.
- `MDZip: Copy MCP Server Config Snippet (mcpServers Format)` copies the standalone server entry under `mcpServers`, the format Cursor, Devin Desktop, Claude Desktop and most other apps use.
- `MDZip: Enable Workspace Agent Instructions` writes `.github/copilot-instructions.md` guidance so agents prefer `mdz_review_document` for `.mdz` reviews.

### GitHub Copilot desktop app

The GitHub Copilot app doesn't read VS Code's `mcp.json`. It uses the Copilot CLI's MCP config, `~/.copilot/mcp-config.json` (on Windows, `%USERPROFILE%\.copilot\mcp-config.json`), where servers go under `mcpServers`. To set it up:

1. Run **MDZip: Enable GitHub Copilot App / CLI MCP Server**. It writes this entry (on macOS and Linux, `"command": "npx"` with `"args": ["-y", "@mdzip/mcp-server"]`):

   ```json
   {
     "mcpServers": {
       "MDZip": { "type": "local", "command": "cmd", "args": ["/c", "npx", "-y", "@mdzip/mcp-server"], "tools": ["*"] }
     }
   }
   ```

2. Restart the Copilot app. The server shows under **Customize > MCP > Installed**.

It needs Node.js 20 or later (`node` and `npx` on your PATH).

### Cursor and Devin Desktop (formerly Windsurf)

These editors install the extension from Open VSX, but their agents don't read VS Code's `mcp.json`.

- **Cursor:** the extension registers its server through Cursor's MCP extension API, so it shows in Cursor's MCP settings without any setup. To use it from the Cursor CLI or other agents too, run **MDZip: Enable Cursor MCP Server**. It writes the standalone server to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (this project). If Cursor then lists MDZip twice, turn one off.
- **Devin Desktop:** run **MDZip: Enable Devin Desktop (Windsurf) MCP Server**. It writes the standalone server to `~/.config/devin/mcp_config.json` (on Windows, `%APPDATA%\devin\mcp_config.json`), and to `~/.codeium/windsurf/mcp_config.json` too if that folder exists, for Windsurf builds from before the rename. Then refresh the list under **Customize > MCPs**.

In either editor, the first-run MCP prompt lists that editor's command first.

### Other apps

Apps outside VS Code use the standalone [MDZip MCP server](https://mdzip.org/mcp), `@mdzip/mcp-server` on npm, which they run with `npx -y @mdzip/mcp-server`. It's the same server the extension bundles, and it doesn't need the extension installed. The Codex, Claude Code, GitHub Copilot, Cursor and Devin Desktop commands above write that entry, and on Windows they run `npx` through `cmd /c`. The VS Code commands (workspace and user `mcp.json`) keep using the copy bundled in the extension. For Claude Desktop, Gemini CLI and other clients, use **Copy MCP Server Config Snippet (mcpServers Format)** or see [mdzip.org/mcp](https://mdzip.org/mcp).

## Architecture

| File | Role |
|------|------|
| `src/extension.ts` | Extension entry point; registers provider and top-level commands |
| `src/mdzEditorProvider.ts` | `CustomEditorProvider` implementation; manages webview lifecycle and message passing |
| `src/mdzDocument.ts` | In-memory document model; reads and writes the archive on disk |
| `@mdzip/editor` | Shared archive, metadata, rendering, and workspace helpers linked from `../mdzip-editor/packages/editor` |
| `media/editor.css` | Webview stylesheet |
| `media/editor.js` | Webview script for Markdown rendering, image rewriting, host bridge, and message bus |

### Shared editor package

Reusable archive and editor-domain logic lives in the linked `@mdzip/editor` package. The VS Code extension keeps the host-specific pieces here:

- `src/mdzDocument.ts` adapts shared archive helpers to VS Code's custom document lifecycle.
- `src/mdzEditorProvider.ts` manages webview creation, VS Code commands, and message passing.
- `media/editor.js` uses a small host bridge boundary (`createVscodeHost`) for the VS Code webview runtime.

## Building

```bash
npm install
npm test
```

To package a `.vsix` for local installation:

```bash
npm run package
```

This runs the full bundle step and writes `mdzip-vscode-<version>.vsix` into `build/`
(gitignored), printing the absolute path when done.

## Credits

The "VS Code theme" icon in the editor's color scheme menu is the `vscode` icon
from [Codicons](https://github.com/microsoft/vscode-codicons), © Microsoft,
licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
