# VSCode Todo

Todo notes that live inside VS Code: Markdown notes, screenshots, saved code
snippets, and your repository's GitHub issues, all in one list in the sidebar.

![VSCode Todo overview: todo list in the sidebar, an imported GitHub issue open in the editor](docs/images/overview.png)

## Contents

- [Features](#features)
- [Installation](#installation)
- [Getting started](#getting-started)
- [GitHub issue sync](#github-issue-sync)
- [Settings](#settings)
- [Where data is stored](#where-data-is-stored)
- [Development](#development)

## Features

### Todo list in the sidebar

<img src="docs/images/sidebar.png" alt="Sidebar with workspace todos, issue badges, thumbnails and completed items" width="340" align="right" />

- A **Todo** icon in the activity bar opens the list.
- Add todos from the input box, the **+** button or the
  *Todo: Add Todo* command.
- Check off, delete, filter and **drag to reorder**.
- Thumbnails and counters show which todos have images 📷, scripts 📄,
  issue comments 💬 or sub-issue progress ☑.
- Todos imported from GitHub show their issue number. Click the
  `#142` badge to open the issue in your browser.
- Two lists, switched with the tabs at the top:
  - **Workspace** todos belong to the open folder and can be
    shared through git.
  - **Global** todos follow you across every project.

<br clear="right" />

### A full editor for every todo

Click a todo to open it in its own editor tab.

![Todo editor showing a Markdown note with an inline chart and embedded bash and SQL script blocks](docs/images/editor.png)

- **Markdown notes** with a *Write / Preview* toggle (opens in Preview), plus
  syntax-highlighted code fences.
- **Images**: paste from the clipboard, drag & drop, or pick files. Pasting into
  the note embeds the image inline and also adds it to the gallery.
- **Script blocks**: titled snippets with a language, syntax highlighting and
  one-click **Copy**. They are only for reference and are never executed.
- **Embed scripts in the note**: *Insert script* puts a `{{script:<id>}}` tag
  at the caret. The block then shows up at that spot in the preview.

### GitHub issues become todos

![An imported GitHub issue: the issue body with its downloaded screenshot and a link back to GitHub](docs/images/issue.png)

Open issues of the workspace's GitHub repository are imported automatically.
Each one becomes a todo with the issue body as its note. **Images in the issue
are downloaded**, even from private repositories, so they show up inline and
in the gallery. When the issue is closed on GitHub, its todo is checked off.

Below your note, a read-only **From GitHub** section shows the issue's
**comments** and **sub-issues**, and it stays up to date with every sync. Each
sub-issue is its own collapsible part with its state, description and
comments. Sub-issues don't get separate todos of their own.

You can also **reply and close issues without leaving VS Code**. Write a
comment and press **Comment** (or `Ctrl+Enter`). Use **Close issue** /
**Reopen issue**, which becomes *Close with comment* once you have typed
something. Each sub-issue has its own **Comment** and **Close sub-issue**
buttons. Closing the issue checks off its todo, and reopening it unchecks the
todo.

![The From GitHub section: three sub-issues with their state and comments, followed by the issue's comments with an image](docs/images/discussion.png)

See [GitHub issue sync](#github-issue-sync) for details.

## Installation

The extension is not on the Marketplace yet. Install it from a `.vsix` package.

**Requirements:** VS Code **1.85** or newer. Issue sync also needs `git` on
your `PATH` and a GitHub remote.

### Option 1: Install a `.vsix` file

1. Get `vscodetodo-<version>.vsix`, either from a release or by building it
   (see option 2).
2. In VS Code, open the **Extensions** view (`Ctrl+Shift+X`).
3. Click the **⋯** menu → **Install from VSIX…** and select the file.

Or install it from a terminal:

```bash
code --install-extension vscodetodo-0.0.1.vsix
```

### Option 2: Build from source

```bash
git clone https://github.com/baho0/VSCodeTodo.git
cd VSCodeTodo
npm install
npm run package                                   # creates vscodetodo-<version>.vsix
code --install-extension vscodetodo-*.vsix --force
```

Run **Developer: Reload Window** after installing or updating.

To update later, pull the latest changes and run the last two commands again.

## Getting started

1. Open a folder in VS Code and click the **Todo** icon in the activity bar.
2. Type a title in **Add a todo…** and press `Enter`.
3. Click the todo to open its editor. Write a note, paste a screenshot, and
   add script blocks.
4. If the folder is a GitHub repository, its open issues show up in the
   **Workspace** list within a few seconds. You can also click the **GitHub**
   button in the view's title bar to sync right away.

| Command                          | What it does                                  |
| -------------------------------- | --------------------------------------------- |
| `Todo: Add Todo`                 | Prompt for a title and add it to the list     |
| `Todo: Sync GitHub Issues`       | Import new issues and check off closed ones now |

## GitHub issue sync

- **Repository detection**: read from the folder's git remote, `origin` first.
  You can override it with `vscodetodo.issues.repository`.
- **Sign-in**: uses VS Code's built-in GitHub account, so no token setup is
  needed. Public repositories work without signing in. For a private
  repository, run a manual sync once and accept the sign-in prompt. After that,
  automatic syncs work as well.
- **When it runs**: when VS Code starts and then every
  `syncIntervalMinutes` (10 by default). The GitHub button runs it right away.
- **What a sync does**:
  - New open issues become **Workspace** todos. The title is the issue title,
    and the note is the issue body followed by a link back to GitHub and its
    labels. Pull requests are skipped.
  - Images in the issue body are downloaded into `attachments/` and embedded
    in the note. This covers files uploaded to the issue and image files
    stored in the repository.
  - **Comments and sub-issues** (with their own comments) are refreshed for
    every open issue that changed since the last sync. An issue whose parent
    is also synced shows up inside the parent's todo instead of as a separate
    todo. Images in comments are downloaded too. Images that were already
    downloaded are reused, not fetched again.
  - Todos whose issue has been closed are checked off.
- **Writing back**: comments and close/reopen actions are sent as your
  signed-in GitHub account, so that account needs write access to the
  repository. Issues are closed as *completed*. The result shows up in the
  todo right away, and the next sync loads the final state from GitHub.
- **Your edits are kept**: the note is yours and is never overwritten after
  the import. Only the read-only *From GitHub* section is refreshed. If you
  delete an imported todo, it is remembered and not imported again.
- **Logs**: see *Output → VSCode Todo*.

## Settings

| Setting                                 | Default | Description                                                  |
| --------------------------------------- | ------- | ------------------------------------------------------------ |
| `vscodetodo.issues.autoSync`            | `true`  | Sync issues automatically on startup and on an interval      |
| `vscodetodo.issues.syncIntervalMinutes` | `10`    | Minutes between automatic syncs (minimum 1)                  |
| `vscodetodo.issues.repository`          | `""`    | `owner/repo` to sync from; empty = detect from the git remote |
| `vscodetodo.issues.assignedToMeOnly`    | `false` | Only import issues assigned to the signed-in GitHub user     |
| `vscodetodo.issues.labels`              | `[]`    | Only import issues that have **all** of these labels         |
| `vscodetodo.issues.closeCompleted`      | `true`  | Check off a todo when its issue is closed                    |

## Where data is stored

| List      | Location                                        |
| --------- | ----------------------------------------------- |
| Workspace | `<folder>/.vscode/todos/todos.json`             |
| Global    | the extension's global storage, `todos.json`    |

Images are copied into an `attachments/` folder next to `todos.json` and
referenced by file name. Workspace todos are plain JSON, so you can commit
`.vscode/todos/` to share them with your team, or add it to `.gitignore` to
keep them private.

## Development

```bash
npm install
npm run compile     # build the extension and webview bundles
npm run watch       # rebuild on change
npm run typecheck   # tsc --noEmit
npm run package     # create vscodetodo-<version>.vsix
```

Press **F5** in VS Code to launch an Extension Development Host with the
extension loaded.

```
src/
  extension.ts           activation, commands
  storage/               TodoStore (JSON persistence, attachments)
  sync/                  GitHub issue sync and image download
  integrations/github.ts GitHub API client, remote detection
  views/                 sidebar and editor webview hosts
webview/                 sidebar and editor UI (bundled with esbuild)
```

## License

[MIT](LICENSE)
