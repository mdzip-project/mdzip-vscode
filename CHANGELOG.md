# Change Log

## [1.8.2] - 2026-12-21

### Added
- **Images from the web can go inside the file.** **MDZip: Download Web Images...** (in the command palette, the MDZip editor's **...** menu and an `.mdz` file's Explorer menu) downloads the images a document loads from the web into the `.mdz`, so it's self-contained. **MDZip: Convert .md To .mdz** offers it too, and so do **MDZip: Convert Folder to .mdz**, converting a document in the editor, and Save As. **Note where each one came from**, on by default, records each image's address in the file. You get a list of the images it couldn't get and why; those keep their links. Nothing is downloaded unless you say so.
- **A bar says when images from the web weren't shown.** With the **MDZip: Remote Images** setting off, the MDZip editor used to show them as broken pictures. Now a bar at the top says how many it didn't load, with **Show Images** (for that tab), **Always Show**, and **Settings** to see or change the setting.

## [1.8.1] - 2026-12-14

### Added
- **Search in This Archive.** The search button in the MDZip Contents view's title bar, **MDZip: Search in This Archive** on an `.mdz` file's Explorer menu, and the command palette command (for the archive open in the MDZip editor) search the Markdown documents of that one archive instead of every `.mdz` in the workspace. Matches show in the MDZip Search view as before, and **Search Again** stays with the same archive. It searches the archive even outside the workspace or in a folder `search.exclude` skips, and lists up to 1000 matches from it instead of the 200 an archive gets in a workspace-wide search.
- **Open an archive's documents in another Markdown editor.** **MDZip: Choose Editor for Archive Documents...** (also linked from the new `mdzip.openDocumentsIn` setting) lists the Markdown editors you have installed, next to VS Code's text editor and the MDZip editor, which stays the default. With another editor chosen, opening an `.mdz` from the Explorer opens its entry point there, and a click on a document in the MDZip Contents view opens that document. Saving writes it back into the archive. **Open in MDZip Editor** in the MDZip Contents view still opens the MDZip editor, and `manifest.json` still opens in its form.
- **`mdzip.navigationPane` setting.** Turn it on to bring back the MDZip editor's own contents pane, the file list on the left of the editor that 1.8.0 replaced with the **MDZip Contents** view, with its unused-image marking. Off by default. It applies to MDZip tabs opened after the change.

## [1.8.0] - 2026-12-11

### Added
- **Search inside `.mdz` archives (#24).** **MDZip: Search MDZip Archives** finds text (or a regular expression) in every Markdown document of every `.mdz` in the workspace, which VS Code's Search view can't look inside. Matches appear in an **MDZip Search** view in the Explorer as each archive is searched, grouped by archive and document with line, column and the matching line; clicking one opens the document in the MDZip editor at the heading above it, and **Open as Text at Line** opens it in a text editor at the exact line. It skips `files.exclude` and `search.exclude`, searches a few archives at a time, can be cancelled, lists damaged or oversized archives as skipped, and stops at `mdzip.search.maxArchives` archives or `mdzip.search.maxResults` matches. Nothing is indexed or extracted.
- **Four more AI tools, in the MCP server and in VS Code chat.** `mdz_edit_text` changes part of a text file without sending the whole file; `mdz_update_manifest` changes the title, mode, main document and other properties; `mdz_validate` checks an archive without changing it, for broken links and images and unused images; and `mdz_find_archives` finds `.mdz` files in a folder (in VS Code chat, the workspace folders unless the agent names one). In chat they're `mdzip_edit_text`, `mdzip_update_manifest`, `mdzip_validate` and `mdzip_find_archives`, and the two that change files ask you first.
- **Set up the MCP server in Cursor and Devin Desktop (formerly Windsurf) (#19).** Their agents don't read VS Code's `mcp.json`. In Cursor, the extension now registers its server through Cursor's MCP extension API, so it's there with no setup. **MDZip: Enable Cursor MCP Server** writes the standalone server to `~/.cursor/mcp.json` or `.cursor/mcp.json`, and **MDZip: Enable Devin Desktop (Windsurf) MCP Server** writes it to Devin Desktop's `mcp_config.json`. **MDZip: Copy MCP Server Config Snippet (mcpServers Format)** copies the entry for other apps. In either editor, the first-run MCP prompt lists its own command first.
- **Set up the MCP server for the GitHub Copilot app (#27).** The Copilot desktop app reads its MCP servers from the Copilot CLI's `~/.copilot/mcp-config.json`, under `mcpServers`, not from VS Code's `mcp.json`, so the VS Code snippet didn't work there. **MDZip: Enable GitHub Copilot App / CLI MCP Server** adds the server to that file (asking before it replaces a different MDZip entry), and **MDZip: Copy GitHub Copilot App / CLI MCP Server Config Snippet** copies the entry in that format. It's also in the MCP setup prompt.
- **Edit `manifest.json` in VS Code's JSON editor (#29).** **MDZip: Edit Manifest as JSON** (in the command palette, the MDZip editor's **...** menu and an `.mdz` file's Explorer menu) opens an archive's `manifest.json`, which **Open File from Archive** now lists too. The editor checks it against the bundled MDZip 1.2.0 manifest schema, with completions. Saving writes exactly the text you typed, so custom fields stay as you wrote them, and an open MDZip editor reloads with the new title. Text that isn't a JSON object isn't saved. An invalid `entryPoint` or `spec.version` asks before saving. A descriptive field with the wrong type, such as a numeric `title`, only gets a warning, and custom fields never do.
- **More from the existing tools.** `mdz_write_entry` can apply several writes, edits and removals in one go, all or nothing, and takes an image another tool returned as it is (`contentBlock`). `mdz_search_text` can search every `.mdz` in a folder. `mdz_create_archive` says how to open the new file. Writes also report links that point at nothing.
- **MDZip Contents view in the Explorer (#23).** While an `.mdz` is open in the MDZip editor, or one of its files is open in another editor, the Explorer sidebar lists the files inside it, main document first. Click one to open it in whichever editor VS Code uses for its type (your Markdown editor, Draw.io Integration, a PDF viewer), as **Open in VS Code Editor** does; saving writes it back into the archive. The view follows the active tab, refreshes when the archive changes on disk, and has buttons to refresh and to open the archive in the MDZip editor.
- **Manage an archive's files from the MDZip Contents view (#37).** Its title bar and right-click menu add documents, folders and files (**New Document...**, **New Folder...**, **Add Files...**), and the menu has **Rename...** (F2), **Move to...**, **Delete** (Del), **Make Entry Point**, **Copy Path** and **Extract...**. Drag items inside the view to move them, or drag files and folders in from the Explorer to add them. Renaming or moving a file updates the links to it in the archive's documents, and the manifest's entry point and cover; a moved document's own links are rebased. Delete asks first and names the documents that link to what's deleted. The entry point and `manifest.json` can't be deleted, and `manifest.json` can't be moved. Several items can be selected at once. Changes are refused while the MDZip editor has unsaved changes to the archive. Clicking a Markdown document shows it in the archive's own MDZip editor tab instead of opening a second tab, and the view selects the document that tab shows; **Open in Separate Tab** on its menu opens it on its own. Other files still open in their own editor. The view's **+** menu also has **Add README.md** and **Add AGENTS.md** (the same files a new archive gets; **Open README.md** / **Open AGENTS.md** once there), and its Home button shows the entry point. **MDZip: Add AGENTS.md to Archive** left the editor's title bar for this menu; it's still in the command palette and an `.mdz` file's Explorer menu. Clicking `manifest.json` shows the editor's manifest form in the same tab (**Edit Manifest as JSON** on its menu opens VS Code's JSON editor). Images no document uses are marked **unused**, with **Remove Unused Image** on their menu. With all this in the Contents view, the MDZip editor no longer has its own contents pane in VS Code. On a large archive, the link checks behind Delete, Rename and Move read the documents with Node's zlib and skip any document that doesn't name the file (on a 750-document archive, Delete's confirmation comes up in about a second instead of 21), and the status bar shows a spinner while a change is written. An archive without a manifest gets one naming its entry point, so the new file can't change which document opens.

### Changed
- **Codex, Claude Code and the GitHub Copilot app get the standalone MCP server.** Their setup commands (and the repair of a stale `.mcp.json` entry) now write `npx -y @mdzip/mcp-server` (through `cmd /c` on Windows) instead of a launcher that runs the server inside the installed extension, so those apps don't depend on the extension being installed. They need Node.js 20 or later. VS Code's own `mcp.json` setup still uses the server bundled in the extension.
- **The AI tools come from the standalone MDZip MCP server.** The extension now uses [`@mdzip/mcp-server`](https://github.com/mdzip-project/mdzip-mcp) 0.5 instead of its own copy of the tools: VS Code chat calls it directly, and the bundled MCP server (`dist/mdz-mcp-server.js`, at the same path, so existing MCP configurations keep working) is that package's server. Agents get the same tools and fixes whether they use VS Code, Claude Code, Codex or the standalone server.
- Archive writes go to a temporary file first and then replace the archive, so a crash or full disk mid-write leaves the old archive whole. Archives over 1 GB, or files over 1 GB copied into one, are refused.
- The `AGENTS.md` added to new archives is now the standard guide from `@mdzip/core-js` 2.3, shared with MDZip's other apps. It still names this extension and its MCP setup commands, and it lists `mdz_edit_text` among the write tools.

### Fixed
- **Opening a large archive no longer freezes the extension for seconds.** The MDZip editor read every document of an archive on each open to find unused images for its contents pane (about 4.6 seconds on a 750-document archive), and anything else the extension served meanwhile, such as an image opened from the archive, waited. The MDZip Contents view marks unused images now, so the editor skips that scan.
- **Pictures show in a document opened from inside an archive.** A Markdown document opened from the MDZip Contents view (or **Open File from Archive**) in the MDZip Markdown editor showed its pictures as broken: only documents on disk had their relative images read, and the pictures the extension handed to the editor lacked the file type the editor needs, so they failed to load. They're now read from the archive and sent with their type.
- **SVG images reach the model.** `mdz_read_image` and `mdz_review_document` return an SVG as its source plus a PNG rendering; before, they sent an SVG image the model couldn't view. AVIF and ICO images come back as a note with their size instead of an image the model can't view.

## [1.7.3] - 2026-12-09

### Added
- **Search in comparisons.** Ctrl+F (Cmd+F on a Mac) now works in the Compare Changes editor, the archive comparison and the merge-conflict panel. In the rendered view it opens VS Code's find box; in the source view it opens the editor's search panel for the side you're in, which finds text anywhere in it and can replace on the side you can edit.
- **Resolve merge conflicts in an `.mdz` (#26).** With the MDZip CLI's merge driver (`mdz merge`), a Git merge of two branches that both changed an `.mdz` merges the documents inside it and marks only the overlapping changes. Clicking a conflicted `.mdz` under **Merge Changes** in Source Control (or **Resolve Merge Conflicts**) shows a tree of the archive's files marked with what each needs (conflicts, a choice, a choice the merge made to review, or merged), and for a document, Incoming and Current side by side over the result, which you can edit, laid out like VS Code's merge editor: a checkbox beside every change (ticking both sides of a conflict keeps both, in the order ticked), **Take All Incoming** / **Take All Current**, and **Accept Incoming**, **Accept Current**, **Accept Both** and **Use Original** on each conflict, with a count of those remaining; the panes scroll together and line up change by change. It reads the three versions Git holds during the merge, so it shows every change, renamed files, and the merge's own choices (an image both branches replaced, a file one deleted, document properties both changed) with buttons to change them, and names the branches. Each change is saved to the file, and **Complete Merge** stages it (asking first if conflicts remain). Opening a conflicted `.mdz` offers to show its conflicts. **Set Up the Merge Driver for .mdz Files** sets up the driver in the clone and adds `merge=mdz` to `.gitattributes`. If Git couldn't merge an archive (no driver), the panel offers to keep the current version or take the incoming one, compare the two, or set up the driver and merge again; **Merge Again (Undo Conflict Resolutions)** puts the conflicts back. Also works for a conflicted `.md`.
- **See a document's changes rendered.** The archive comparison (from Source Control, or **Compare Archive Contents with Git Base**) has two new toolbar buttons, as in the editor: **#** for the Markdown source and the eye for **Show rendered Markdown**, which shows both versions as the preview shows them, pictures included, marks what changed (red for the old version, green for the new), scrolls the two sides together and opens at the first change. It remembers your choice for the next comparison. Needs `@mdzip/editor` with the rendered diff view.
- **Compare an `.md` file with Git, rendered, and edit it there (#25).** A new **Compare Changes** editor for `.md` files shows the committed version and your current text side by side as the preview shows them, with the changed words marked; the toolbar's pen button switches to the source diff. Open it with **MDZip: Compare Rendered Markdown with Git Base** (right-click an `.md` in the Explorer, its editor tab or Source Control), or pick it with **Reopen Editor With...** like any other editor. Pictures come from the matching version: the committed ones from Git, the current ones from disk. In the source view you can edit your side directly, and the comparison updates as you type. It's an ordinary editor for the file, so File > Save, auto save, undo, revert, the unsaved-changes dot and the close prompt all work as usual, and changes made in a text editor show up in the comparison straight away. The toolbar is the same size as the MDZip editor's, and its up/down arrows step through the changes. The **Open Text Diff** button in the editor's title bar opens VS Code's text diff of the same two versions. It also works without Git: **MDZip: Compare Markdown with Saved** compares your unsaved edits with the file on disk, and **MDZip: Compare Markdown with File...** compares the file with any other `.md` file (both are in the Explorer and editor tab menus, and in the comparison's **...** menu to switch what it compares with). Picked from **Reopen Editor With...** outside a Git repository, it compares with the saved file. If you open `.md` files with MDZip's Markdown editor, clicking a changed `.md` in Source Control now opens the comparison too, where before it switched back to VS Code's text diff; staged changes (HEAD to Staged) open read-only. GitLens's **Open Changes** items open it too: a revision, branch or tag against the file opens the editable comparison, and two revisions open read-only, oldest on the left. A Source Control diff that VS Code restores at startup opens the comparison too, instead of a blank left side, and if the comparison can't open you get VS Code's text diff. Needs `@mdzip/editor` 2.5.

### Changed
- **Uses `@mdzip/editor` 2.7.1.** Videos in a document play in the preview; a link to a picture or another file in the `.mdz` opens it; a file the preview can't show, such as a Word document, gets a card saying what it is instead of "Binary file preview unavailable"; and in View the search button says **Find (Ctrl+F)** instead of "Find/replace (Mod-F)".
- **The extension description no longer says "single document mode"** (#22). It covers multi-document archives, comparing and merging with Git, and the AI agent tools.

### Fixed
- **The comparison's toolbar no longer has a show-unchanged button** (its eye icon looked like "rendered"). Unchanged files stay in the file list, dimmed.
- **The comparison's toolbar shows which buttons are on.** Pressed buttons use your theme's toggle colours (like the Aa / ab / .* buttons in Search), so they stand out in dark themes too.
- **Git diffs of `.mdz` files work in repositories set up for `mdz textconv`.** VS Code reads the committed version of a file through Git's text conversion, so in a repository that turns on [`mdz textconv`](https://github.com/mdzip-project/mdzip-cli#mdz-textconv-archive) for readable `git diff` output, the editor got the archive printed as text. Clicking a changed `.mdz` in Source Control showed "The editor could not be opened", and **Compare Archive Contents with Git Base** and **Compare Document Markdown with Git Base** failed the same way. The editor now reads the archive itself from Git.

## [1.7.2] - 2026-11-11

### Added
- **AI agents can create a new `.mdz`** (#17). Before, every MDZip tool needed an archive that already existed, so an agent asked to make one zipped it by hand with a script, and nothing checked the result. The new `mdz_create_archive` tool, in the MCP server and in VS Code chat, takes every file (documents, images, diagrams, data) plus the title, mode and main document. It builds the archive, checks it, and writes it once. Nothing is written if the check finds errors, and an existing file is never replaced unless the agent asks to (in VS Code chat you confirm first). It adds the standard `AGENTS.md` and returns each file's hash, so the agent can edit the new archive straight away.
- When a tool is given an `.mdz` that doesn't exist, its error now points the agent to `mdz_create_archive`. The workspace agent instructions say how to start a new `.mdz` too.

### Changed
- **Remote images are now off by default.** `mdzip.remoteImages` defaults to `false`, so opening an `.mdz` doesn't contact any server unless you turn it on. Loading a remote image tells its server that the document was opened, which matters most for archives you receive from someone else. Turn the setting on to show `https://` images again; plain `http://` images are always blocked.

### Fixed
- When an `.mdz` file changes on disk while it's open (for example, an AI agent edits it) and the editor reloads it, you now stay where you were: on the same file, scrolled to the same place in the preview and the source, with the contents pane still open. Text added above where you're reading doesn't move you. Before, the editor jumped back to the top of the main document and, if you had changed the layout, closed the contents pane.
- Images used by a second document in an `.mdz` are no longer reported as unused. The checks looked only at the main document, so the contents pane marked those images as unused (and offered to delete them), and after an AI agent wrote a file the MCP server could tell it to delete images that were in use. Every document is checked now. Updated to MDZip editor 2.4.2 and core-js 2.2.1 for this.

## [1.7.0] - 2026-10-22

### Added
- **Now on [Open VSX](https://open-vsx.org/extension/mdzip-project/mdzip-vscode)**, so VSCodium, Cursor and other editors built on VS Code can install it from their Extensions view.
- **Works in more editors and older VS Code.** It now needs VS Code 1.95 or later (was 1.116), or an editor built on it. The MCP server and chat tools are set up only where the editor supports them, so a missing AI feature no longer stops the rest of the extension from starting. Menus say the editor's own name: **Open in Cursor Editor**, **Cursor theme** and so on.
- **AI agents can add, replace and remove any file in an `.mdz`** (#16), not just the main document: other Markdown documents, images, diagrams, stylesheets, data files. Two new tools, in the MCP server and in VS Code chat:
  - `mdz_write_entry` adds or replaces a file, from text, a file on disk (such as an image the agent just made) or base64. Replacing a file needs the hash from the agent's last read, so a change made since, in the editor or by someone else, is refused instead of overwritten.
  - `mdz_remove_entry` removes a file, with the same check. The main document and `manifest.json` can't be removed.
  - Every other file in the archive is kept exactly as it was, and adding a Markdown file never changes which file is the main document.
  - Each write reports what changed and checks the archive afterwards, including images nothing uses and links or images that point at missing files.
  - `mdz_read_text`, `mdz_read_image` and `mdz_list_entries` (with `includeHashes`) now report each file's hash.
- New documents' `AGENTS.md` guide and the workspace agent instructions mention the new tools.
- **A `.drawio` image in the preview now shows a card instead of a broken image** (MDZip editor 2.4.0). The card says why the diagram can't be drawn there, suggests saving it as `.drawio.svg` so it shows everywhere, and has an **Open in VS Code Editor** button to edit it in Draw.io Integration. You can also right-click the file in the contents pane.

### Changed
- The Command Palette's **MDZip: Open File from Archive in VS Code Editor** is now **MDZip: Open File from Archive**, which reads right in any editor.

### Fixed
- **An open MDZip editor no longer overwrites changes made to the file by something else**, such as the bundled MCP server, an AI agent or another program (#18). Before, an editor with no unsaved changes could keep its copy from before the change and write it back on the next save or rename, losing the change without a warning.
  - With no unsaved changes, the editor reloads the file when it changes on disk.
  - With unsaved changes, it says the file changed and offers **Reload from Disk** (discarding your changes) or **Keep My Changes**.
  - Every save to the same file checks it first. If it changed since the editor read it, you choose **Overwrite** or **Reload from Disk** instead of the save silently replacing it.

## [1.6.0] - 2026-10-22

### Added
- **Add Files…** on folders in the MDZip editor's file tree, and **Shift+drag from VS Code's Explorer** onto the tree to add files (the extension reads them; Shift+drag from Windows Explorer already worked). Files over 100 MB and folders are skipped, with a warning.
- **Open in VS Code Editor**: right-click a file in the MDZip editor's file tree to open it straight from the archive in whichever VS Code editor handles its type, including other extensions' editors: a `.drawio.svg` in Draw.io Integration, a `.pdf` in a PDF viewer, a `.json` in the text editor. Also the command **MDZip: Open File from Archive in VS Code Editor**. Saving writes that one file back into the archive, keeping every other entry unchanged, and an open MDZip editor reloads. Files are served by a new `mdzip-entry:` file system; tabs and breadcrumbs show the file's name and its place in the archive.
- With unsaved changes in the MDZip editor, opening a file asks to save first, and a save from the other editor is refused (with a **Save MDZip Changes** button), so neither overwrites the other. Files in read-only archives, including git versions, open read-only.

### Changed
- Built on `@mdzip/editor` 2.3.0 and `@mdzip/core-js` 2.1.1:
  - **Links in SVG diagrams can be clicked** in the preview: an SVG with links, such as a draw.io diagram saved as `.drawio.svg`, is shown inline (cleaned, in its own shadow root) instead of as a flat image.
  - The preview no longer requests an archive's images from outside the archive before showing them (mdzip-editor#61).
  - The diff view's line-number gutters follow the VS Code theme (mdzip-editor#60).

## [1.5.0] - 2026-10-16

### Added
- The editor's color scheme menu (new in this release's editor) has **VS Code theme** as its System choice, with the VS Code icon: the preview follows the VS Code theme, as before, and Light or Dark can still be picked to override it.
- **Page width** menu in the editor toolbar (Narrow, Default, Wide, Full Width), saved as the new `mdzip.previewWidth` setting: a pick applies to every open editor and to files opened later, and changing the setting in Settings updates open editors.
- The preview's right-click menu has **Copy** and **Copy All** submenus by format (Plain Text, Formatted Text, HTML, and Markdown for the whole document) and **Select All**. Ctrl+A selects the rendered document; Ctrl+A, Ctrl+C copies all of it as formatted text with images embedded.

### Fixed
- **Remote images now show in the MDZip editor and diff view.** Images from `https://` URLs (for example `![logo](https://example.com/logo.png)`) were blocked by the webview's Content-Security-Policy, so they never appeared. They now load, as in VS Code's built-in Markdown preview; plain `http://` images stay blocked. A new setting, `mdzip.remoteImages` (on by default), turns them off for anyone who doesn't want documents contacting remote servers.

### Changed
- Built on `@mdzip/editor` 2.2.0 and Mermaid 12: ER diagrams and flowcharts use the ELK layout (right-angle lines), and switching light/dark keeps the preview in place. Also includes the editor's footnotes, task list checkboxes and copy fixes (see the editor's 2.1.0 and 2.2.0 changelogs).
- Built on `@mdzip/core-js` 2.0.1 (MDZip spec 1.2.0). Saved `.mdz` files always contain a `manifest.json` with `spec.version`, `title`, `entryPoint` and `mode`, and keep unknown manifest fields and untouched files byte-for-byte. Paths inside an archive are case-sensitive: `![](Images/Logo.png)` no longer shows `images/logo.png`. Renaming a file to a different case of its own name now works.
- MCP server: paths are matched case-sensitively, as in the spec.

## [1.4.0] - 2026-10-07

> Consolidates local test builds 1.3.77–1.3.101 into the changes since the last published version (1.3.63) — not every intermediate build. Built on `@mdzip/editor` 1.5.0.

### Added
- **Images in a `.md` file without converting it** (#14). Pasting or inserting an image into a `.md` now asks where it should go: copy it beside the document, copy it into a subfolder (default `images`), or convert to `.mdz` and embed it as before. Insert Image can also **link to an existing image** in the document's folder or a subfolder, with no copy. Linked images go through the same dialog a `.mdz` gets (Markdown or HTML, alt text, size and alignment), and cancelling writes nothing.
- **Document statistics in the status bar** for the active MDZip editor tab, `.mdz` and `.md` alike: a word count, with characters, lines and reading time in the tooltip. It shows the MDZip or Markdown mark, names the file inside a `.mdz` it's counting, and updates as you type or switch files. Documents over 3 million characters show "large document" instead. Closes #12.
- **In-page `#heading` links work in the preview.** Headings get GitHub-style anchor ids, and clicking `[text](#some-heading)` scrolls to the heading, even while images or diagrams above it are still loading.
- **Preview links to files and folders outside the document open or reveal them**, matching VS Code's built-in Markdown preview. A link to a file on disk opens it (`.md` targets open in this extension's preview), and a link to a folder reveals it in the Explorer. Closes #13.
- **Front matter**: a leading `---` YAML block renders as front matter in the preview instead of a stray rule and heading.

### Changed
- **The extension is now called MDZip Editor** (it was "MDZip (.mdz) Editor"). The "Open With…" picker reads "MDZip - MDZip Editor" for `.mdz` and "Markdown - MDZip Editor" for `.md`. The extension id and file associations are unchanged, so existing installs and "Open With" choices carry over. The Marketplace description and README now say it edits `.md` as well as `.mdz`.
- The editor context menu no longer shows a "Spelling Suggestions — Shift+Right-Click" hint. VS Code disables spell-check, so no suggestions could ever appear.
- Smaller webview bundle (about 5.3MB → 4.3MB).

### Fixed
- Opening a large `.mdz` (over 32MB) and moving between its files no longer fails with "Timed out reading … from the extension host".
- Relative images no longer fail to load (403) when a `.md` or `.mdz` is opened outside a matching workspace folder, e.g. with "Open File" instead of "Open Folder".
- The editor and preview no longer jump scroll position when you start editing a document with images or a Mermaid diagram.
- A Mermaid diagram no longer breaks ("Cannot read properties of null") after an image is added to the document.
- A linked image whose file name has a space (e.g. `images/pasted%202.png`) no longer shows as broken after saving and reopening the document.
- Clicking a preview link with malformed percent-encoding (e.g. `bad%E0%A4%A.md`) no longer throws an error.

## [1.3.63] - 2026-09-08

> Consolidates local test builds 1.3.29–1.3.63 into the changes since the last published version (1.3.28) — not every intermediate build. Several fixes landed in `@mdzip/editor` / `@mdzip/core-js` and also benefit MDZip Studio and mdzip.org.

### Added
- **Convert a folder into a single `.mdz`.** New `mdzip.convertFolderToMdz` command ("MDZip: Convert Folder to .mdz") — Explorer context menu on a folder, or the command palette with a folder picker. Recursively packs the folder (skipping `.git`, `node_modules`, `.DS_Store`, `Thumbs.db`) into `<folder-name>.mdz` and opens it, reusing `@mdzip/editor`'s Document/Project-mode + entry-point dialog when the folder has more than one `.md` file. (issue #2)
- **Convert-to-.mdz is now one checkbox prompt** instead of a chain of modal dialogs, with new options: add a human-facing `README.md`, add an agent-facing `AGENTS.md` (issue #10), delete the original `.md` afterward (to the OS trash), name the output `<file>.mdz.zip` for recipients without MDZip, and remember the selections as defaults.
- **`.mdz.zip` support.** Files named `<file>.mdz.zip` open in the MDZip editor, and every `.mdz` command (Add AGENTS.md, Extract to Folder, Git compare) accepts them, via a shared `isMdzUri()` check.
- **Claude Code MCP setup.** New `mdzip.enableClaudeMcp` and `mdzip.copyClaudeMcpConfigSnippet` write/merge the workspace `.mcp.json` (`mcpServers` schema) through the version-independent launcher, with self-healing repair of stale version-pinned entries on activation. (issue #8)
- **Agent guidance when no MCP server is present.** "MDZip: Enable Workspace Agent Instructions" now writes a "Working with `.mdz` Files" section covering format identification, the MCP-enable commands, and a no-MCP entry-point-discovery fallback. (issue #4)
- **Document Information dialog** gained Size, Documents, Assets, and a Read-only row (shared `@mdzip/editor` change).
- **Templates can opt out of the default `AGENTS.md`** — `"includeAgents": false` in a folder template's `template.config.json`, or `mdzipIncludeAgents: false` in a single-file template's frontmatter. (issue #3)
- **Off-main-thread archive parsing** in the `.mdz` editor webview (Worker), with a main-thread fallback.

### Fixed
- **Large `.mdz` files no longer crash or hang.** Opening 100 MB+ archives (e.g. chat exports with thousands of embedded images) previously OOM-crashed the extension host or froze the window. Fixed the message-passing OOM (raw `ArrayBuffer` instead of base64 + JSON), enabled progressive preview rendering, and capped raw-byte transfer at 32 MB — larger archives fall back to a full-workspace rebuild for asset mutations instead of crashing.
- **"Convert Folder to .mdz" was ~30× too slow.** A ~30 s stall was traced to `@mdzip/core-js` compressing each file through a fresh `CompressionStream` pipeline in the VS Code webview; replaced with `fflate`'s synchronous `deflateSync` (~30 s → ~0.2 s on an 11-file folder). New dependency: `fflate`.
- **"Convert Folder to .mdz" stuck on "No MDZip workspace loaded"** for folders with more than one `.md` file — an early-return ordering bug in `@mdzip/editor`'s render path (fixed for all three library consumers).
- **Read-only files are now detected.** An OS read-only `.mdz` previously gave no sign until a save failed with a raw `EPERM`; it now opens in read-only mode, is marked in the tab title, and permission-denied saves show an actionable message.
- **Convert-to-.mdz safety.** Dismissing a prompt (Escape) aborts instead of proceeding, and converting no longer silently overwrites an existing `.mdz` without confirmation.
- **Relative images via raw HTML `<img src>`** rendered broken in a plain `.md` opened in the MDZip editor after "Extract to Folder". Fixed at the root by making `@mdzip/core-js`'s `extractImageReferences()` public and routing the editor's and extension's duplicate detectors through it.
- **`postMessage` to closed webview panels** threw uncaught (thousands of times per session, a likely source of extension-host instability); all call sites now use a safe wrapper.

### Changed
- Upgraded to the published `@mdzip/editor` 1.4.0 and `@mdzip/core-js` 1.5.0 npm
  packages (replacing local source links). Bundles the document-statistics API,
  the expanded Document Information dialog, code-block spellcheck suppression,
  and the `fflate` / public `extractImageReferences` changes noted above.
- Explorer context-menu MDZip commands cluster as one separated group instead of interleaving with VS Code's built-ins.
- "MDZip: Enable User MCP Server" writes the user `mcp.json` directly instead of falling back to a clipboard copy. (issue #5)

### Closed without code changes
- #3 Part 1 (insert `AGENTS.md` into an existing archive) and #4 layer 1 (in-archive guidance) — already covered by existing functionality.

## [1.3.28] - 2026-07-08
### Changed
- Upgraded to the published `@mdzip/editor` 1.3.15 and `@mdzip/core-js` 1.3.3 npm packages (replacing local source links). The editor upgrade brings the preview fixes from 1.3.14/1.3.15: raw HTML tag muting in the source pane, image layout attributes for raw HTML `<img>`, table alignment fixes, and contained Mermaid error rendering.

> Note: version 1.3.27 was prepared but never published — everything listed under it below first reached the Marketplace as part of 1.3.28.

## [1.3.27] - 2026-07-03
### Added
- New `.mdz` files (built-in templates, markdown templates, folder templates, and cloned `.mdz` templates that don't already have their own) now include an `AGENTS.md` by default, guiding agents without native MDZip support toward the MDZip MCP server — for reads as well as writes — instead of manually extracting or editing the archive. Opens with a short human-readable note naming the MDZip VS Code extension as the source (useful if the archive is later opened somewhere else), the tradeoff of deleting it, and a "Guidance last updated" date so future updates to the guidance can eventually be detected in existing archives.
- New "MDZip: Add AGENTS.md to Archive" command (command palette, explorer context menu, and editor title-bar toolbar icon for `.mdz` files) adds the same default `AGENTS.md` to an existing archive, or offers to replace it if one is already present. Prompts to save first if the archive has unsaved changes open in the editor.

### Changed
- Most MDZip commands are now available from the editor tab's "..." overflow menu when a `.md` or `.mdz` file is active, not just the Command Palette.

### Fixed
- Fixed an intermittent bug where opening a `.md` or `.mdz` file (most often small ones) could leave the editor stuck on the "Loading…" screen. The extension host was sending the initial content to the webview before its script had finished loading and registered its message listener, and a retry-safety-net was silently swallowing the resend needed to recover.
- The MDZip MCP server's `upsert_canonical_document` tool now requires an `expectedContentHash` (returned by `mdz_review_document`) and rejects the write with a `CONTENT_CONFLICT` error if the archive's canonical document changed since that read, instead of silently overwriting it.
- Command Palette entries no longer show a duplicated "MDZip: MDZip: ..." prefix. The `category` field was producing that prefix on top of an already-prefixed title; removed `category` and kept the prefix on the title itself so it still shows correctly in context menus, which don't render `category` at all.

## [1.3.26] - 2026-07-02
### Added
- Right-click context menu in the editor pane: clipboard actions (cut/copy/paste, paste as plain text), inline and block formatting including a Heading submenu and a Code Block language submenu, highlight (`<mark>`), clear formatting, and select all.

### Fixed
- The editor no longer snaps back to preview-only when the underlying file changes on disk (e.g. an external tool or agent writes to an open `.md`/`.mdz`). The split/source layout you are viewing is now preserved across the external-change reload.

### Changed
- Upgraded to the published `@mdzip/editor` 1.3.13 npm package.

## [1.3.23] - 2026-06-23
### Added
- Pasting or dropping an image into the editor now opens a dialog to choose Markdown or HTML, alt text, sizing, and alignment instead of inserting a bare `![Pasted image](...)`. The HTML option uses portable `align` attributes so positioning survives the preview sanitizer.

### Changed
- Upgraded to the published `@mdzip/editor` 1.3.12 and `@mdzip/core-js` 1.3.2 npm packages.
- Packaged images in the preview no longer replay their loading animation on every keystroke. The first-load reveal is preserved, but images now snap open on same-document edits (`imageHydrationAnimation: 'initial'`).
- Tightened the editor toolbar and content spacing to sit closer to VS Code's native density.

## [1.3.22] - 2026-06-16
### Added
- Added a sample MDZip document (`samples/mdzip-overview.mdz`) that explains the `.mdz` format and demonstrates a packaged banner image and two Mermaid diagrams, along with the `scripts/build-sample-mdz.mjs` generator used to produce it.

### Changed
- Upgraded to the published `@mdzip/editor` 1.3.11 npm package (`@mdzip/core-js` remains at 1.3.1, its latest published version).

## [1.3.17] - 2026-06-15
### Fixed
- Archive images no longer render as broken placeholders in the editor. The webview Content-Security-Policy now allows `blob:` image sources, which the editor library uses (via `URL.createObjectURL`) when resolving packaged assets.

## [1.3.14] - 2026-06-15
### Added
- Interactive archive diff view: comparing `.mdz` archives now opens a status-aware navigation pane with read-only side-by-side text diffs and image or binary metadata comparisons, and the navigation pane can be hidden or restored with a familiar left-aligned panel icon.
- Orphaned asset detection: serialized archive workspaces now report packaged images that are no longer referenced by Markdown.

### Changed
- Upgraded to the published `@mdzip/editor` 1.3.8 and `@mdzip/core-js` 1.3.1 npm packages (replacing the local development tarballs).
- Large `.mdz` archives now provide their backing ZIP bytes to the editor so image and asset mutations remain incremental and preserve the latest document text.
- Initial editor content is sent only once when the webview starts.

### Fixed
- Markdown files opened from Git changes now use VS Code's built-in text diff even when MDZip is configured as the default `.md` editor.
- `.mdz` files opened from Git changes now show the archive-aware contents comparison instead of opening each revision as a normal custom editor, and reopening one reuses its existing archive diff instead of scheduling another diff view.
- Archive diffs are revealed only after the transient Git custom-editor panel is closed, preventing a regular editor tab from flashing briefly.

## [1.3.2] - 2026-06-11
### Fixed
- Removed the tracked workspace MCP config so the extension relies on the bundled provider instead of a stale repo-local server entry.

## [1.3.1] - 2026-06-11
### Added
- Added manifest-only patching in the extension host so title edits update `manifest.json` directly instead of forcing a full archive rebuild.
- Added incremental raw-bytes handoff for small archives so archive mutations can patch existing ZIP bytes instead of reserializing the whole document.
- Added an update-proof MCP launcher so workspace, user, and Codex server configs no longer pin a versioned extension install path.

### Changed
- Upgraded the extension to the published `@mdzip/editor` and `@mdzip/core-js` 1.3.0 packages.
- Expanded the README command list and MCP setup guidance to cover archive diffs, extraction, and Codex config helpers.
- Archived the finished `mdzip-editor-improvements` design note.

### Fixed
- Long-running on-demand document reads now time out with a visible error instead of hanging silently.
- Removed the non-functional Cut/Copy/Paste context menu from the archive navigation pane and toolbar.

## [0.1.249] - 2026-06-11
### Fixed
- Removed the non-functional Cut/Copy/Paste context menu in the editor's navigation pane and toolbar. The context menu still appears where it works: text inputs, the markdown editor, and selected preview text.

## [0.1.247] - 2026-06-10
### Changed
- Upgraded `@mdzip/editor` and `@mdzip/core-js` to 1.2.9: archive mutations now patch existing ZIP bytes incrementally instead of rebuilding the whole archive (unchanged entries are copied verbatim).
- Setting the document title is now near-instant on any archive size — manifest-only edits no longer rebuild the archive in the webview; the extension patches `manifest.json` into the real bytes directly (books.mdz: from tens of seconds to ~350ms).
- Archives up to 16MB ship raw bytes to the editor so image paste and asset removal patch the ZIP incrementally too.

### Fixed
- A lost document-text request in the editor now fails with a visible error after 30s instead of leaving the editor silently unresponsive.

## [0.1.245] - 2026-06-10
### Added
- Live theme sync: the editor now follows VS Code color theme changes immediately, without recreating the editor or losing unsaved edits.
- Added unit tests for the document lifecycle (open, save, save-as, revert) and an Extension Development Host integration suite for save behaviour.

### Changed
- Upgraded `@mdzip/editor` and `@mdzip/core-js` to 1.2.8. Image assets are stored uncompressed inside the ZIP (images are already compressed formats), making image paste near-instant instead of taking tens of seconds.
- Large multi-document archives now open lazily: a 126MB archive with 749 documents opens in under a second, and document text is fetched on demand when opened from the contents tree.
- Pasting an image into a plain `.md` file and choosing Convert now auto-saves the converted `.mdz` document instead of leaving an unsaved editor behind.

### Fixed
- Fixed clicking a document in the contents tree of a large archive showing an empty file.
- Fixed potential data loss when editing multi-document archives: documents not yet opened could be written back empty on save (resolved in `@mdzip/core-js` 1.2.8 together with on-demand text loading in the extension).

## [0.1.182] - 2026-06-04
### Added
- Added template-based `.mdz` document creation with built-in templates, custom template folders, folder templates, and prompted template parameters.
- Added `MDZip: Enable Codex MCP Server` and a first-run AI tool setup flow for writing Codex MCP configuration.
- Added archive-level Git comparison with `MDZip: Compare Archive Contents with Git Base`, including canonical Markdown and archive inventory diffs.
- Added `mdz_search_text` so MCP clients can search UTF-8 text entries inside `.mdz` archives directly.

### Changed
- Switched the VS Code webview to the published `mdzip-editor` package and opened converted/new documents in split layout by default.
- Improved Git compare command handling from editor tabs, Explorer menus, and source-control resource contexts.

### Fixed
- Refreshed clean open editors when their backing `.mdz` or `.md` file changes on disk.

## [0.1.168] - 2026-06-04
### Added
- Added `MDZip: New .mdz file...` with built-in Default document and Agile Story templates.
- Added configurable template folders, folder-based templates, custom parameter prompts, and template folder helper commands.

## [0.1.165] - 2026-06-03
### Fixed
- Refreshed open MDZip custom editors when the backing `.mdz` or `.md` file changes on disk and the editor has no unsaved local edits.

## [0.1.164] - 2026-06-03
### Added
- Added `mdz_search_text` so MCP clients can search UTF-8 text entries inside `.mdz` archives directly.

## [0.1.112] - 2026-06-01
### Changed
- Switched `mdzip-core-js` from a local tarball dependency to the published npm package at version `1.1.1`.

## [0.1.111] - 2026-06-01
### Added
- Added Node-based archive utility tests and wired `npm test` to run archive coverage plus the MCP smoke suite.

### Changed
- Prepared the VSIX for Marketplace packaging by excluding local development artifacts and test files.
- Added Marketplace metadata links for repository issues and README homepage.

## [0.1.79] - 2026-06-01
### Added
- Added documentation and website commands, plus walkthrough steps for finding MDZip docs and mdzip.org from VS Code.

### Changed
- Refined Marketplace packaging so the VSIX ships only runtime bundles, media assets, README, changelog, and license content.

## [0.1.61] - 2026-05-31
### Added
- Added `MDZip: Enable Workspace Agent Instructions` to write `.github/copilot-instructions.md` guidance that nudges agents to use `mdz_review_document` first for `.mdz` review tasks.

## [0.1.60] - 2026-05-31
### Added
- Added the bundled MDZip MCP stdio server with tools for listing archive entries, reading text and image entries, embedding archive images into markdown, and reviewing canonical `.mdz` document content without extracting files.
- Added commands for MCP setup and support, including copying MCP config snippets, enabling workspace/user MCP config, opening MCP server status, and reopening extension help.
- Added first-run onboarding and a getting-started walkthrough for opening `.mdz` files and enabling the bundled MCP server.

### Changed
- Improved MCP tool guidance so agents start with `mdz_review_document` for review, analysis, and summarization workflows.

## [0.1.53] - 2026-05-31
### Fixed
- Improved manifest title editing so toolbar titles, `manifest.json`, saved archives, and reopened documents stay in sync.
- Prevented manifest editing through the custom editor while preserving read-only preview behavior for `manifest.json`.

## [0.1.49] - 2026-05-31
### Added
- Added in-place archive contents browsing with Markdown, text, image, and binary entry handling.
- Added syntax highlighting for common text previews and fenced Markdown code blocks.

### Changed
- Improved toolbar behavior for preview, edit, and split modes, including non-editable entry handling and better title sizing.
- Added resizable contents and split panes with persisted editor layout.

## [0.1.45] - 2026-05-31
### Added
- Added split view inside the custom editor with side-by-side editing and preview.
- Added scroll synchronization between edit and preview panes.

## [0.1.37] - 2026-05-31
### Added
- Added an optional contents tree for browsing files inside `.mdz` archives.
- Added support for opening archive entries from the contents tree.

## [0.1.36] - 2026-05-31
### Added
- Added prompts to copy relative Markdown image references into `.mdz` archives during conversion.
- Added image paste support for Markdown-backed editor sessions, including conversion to `.mdz` when needed.

## [0.1.33] - 2026-05-31
### Added
- Added optional `Open With...` support for `.md` files without replacing VS Code's default Markdown editor.
- Added `.md` to `.mdz` conversion from the command palette, explorer context menu, and editor title menu.
- Added `.mdz` language icon support and refreshed Marketplace/Explorer icon assets.

### Changed
- Redesigned editor toolbar controls for preview, edit, split, and zoom workflows.
- Improved webview structure with a host bridge boundary and shared metadata helpers.
- Fixed Markdown rendering in packaged builds by shipping local `marked` assets.

## [0.1.31] - 2026-05-29
### Added
- Added shared editor metadata helpers for deriving document titles from Markdown headings, manifest titles, and filenames.

### Fixed
- Improved image paste persistence, split-pane mode consistency, and empty `.mdz` bootstrap behavior.

## [0.1.0] - 2026-04-25
### Added
- Initial release with a custom editor for `.mdz` files.
- Added rendered Markdown preview, source editing, save/save-as/revert/backup support, packaged image rendering, and new `.mdz` document creation.
