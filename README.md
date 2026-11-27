# VSCode Todo

A todo extension that lives right inside VSCode — with rich notes, image
attachments and syntax-highlighted script snippets on every task.

## Features

- **Sidebar list** in the activity bar with quick add, toggle, filter and
  drag-to-reorder.
- **Two scopes:** `Workspace` todos live in `.vscode/todos/` (shareable via
  git), `Global` todos live in the extension's global storage and follow you
  across projects.
- **Full editor tab** for each todo (opens in Preview by default):
  - Markdown note with a Write/Preview toggle and highlighted code fences.
  - **Images** — paste from the clipboard, drag & drop, or pick files. Pasting
    into the note embeds the image **inline** and adds it to the gallery. Stored
    under the scope's `attachments/` folder.
  - **Script blocks** — titled, language-tagged snippets with syntax
    highlighting and one-click copy (view-only, never executed).
  - **Embed scripts in the note** — the note toolbar's *Insert script* button
    adds a block and drops a `{{script:<id>}}` tag at the caret; it renders
    inline wherever it appears in the previewed note.

## GitHub issue sync

Open issues of the workspace's GitHub repository are imported automatically
as **Workspace** todos (title = issue title, note = issue body + link). The
repo is detected from the git remote (`origin` first).

- Runs on startup and every `syncIntervalMinutes`; the **GitHub** button in
  the sidebar title (or *Todo: Sync GitHub Issues*) syncs on demand.
- Uses VS Code's built-in GitHub sign-in. Public repos work without signing
  in; for private repos a manual sync asks you to sign in.
- Imported todos show a `#123` badge that opens the issue in the browser.
- When an issue is closed, its todo is marked done. Deleting an imported todo
  is remembered, so it is not re-imported.

| Setting                                  | Default | Description                               |
| ---------------------------------------- | ------- | ----------------------------------------- |
| `vscodetodo.issues.autoSync`             | `true`  | Sync automatically                        |
| `vscodetodo.issues.syncIntervalMinutes`  | `10`    | Auto-sync interval                        |
| `vscodetodo.issues.repository`           | `""`    | `owner/repo` override (empty = detect)    |
| `vscodetodo.issues.assignedToMeOnly`     | `false` | Only issues assigned to you               |
| `vscodetodo.issues.labels`               | `[]`    | Only issues with all of these labels      |
| `vscodetodo.issues.closeCompleted`       | `true`  | Mark todo done when its issue closes      |

## Usage

1. Open the **Todo** icon in the activity bar.
2. Add a todo, then click its title to open the editor tab.
3. Add a note, drop in screenshots, and attach script snippets.

Switch between **Workspace** and **Global** with the tabs at the top of the
sidebar. Workspace todos require an open folder.

## Data & storage

| Scope     | Location                                   |
| --------- | ------------------------------------------ |
| Workspace | `<folder>/.vscode/todos/todos.json`        |
| Global    | extension global storage `todos.json`      |

Images are copied into an `attachments/` folder next to the data file and
referenced by name.

## Development

```bash
npm install
npm run compile     # build extension + webview bundles
npm run watch       # rebuild on change
npm run typecheck   # tsc --noEmit
```

Press **F5** in VSCode to launch the Extension Development Host.

To produce an installable package:

```bash
npm run package     # creates vscodetodo-<version>.vsix
```

## License

MIT
