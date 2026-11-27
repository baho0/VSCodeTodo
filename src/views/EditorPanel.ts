import * as vscode from "vscode";
import { Scope, Todo } from "../model/types";
import { EditorImage, EditorTodo, FromEditor, ToEditor } from "../messaging/editorProtocol";
import { TodoStore } from "../storage/TodoStore";
import { getAttachmentsDir, getScopeRoot } from "../storage/paths";
import { getNonce } from "../util/nonce";
import { IssueActions } from "../sync/IssueActions";

function panelKey(scope: Scope, id: string): string {
  return `${scope}:${id}`;
}

/** Normalises an image mime subtype to a file extension. */
function extFromMime(subtype: string): string {
  const s = subtype.toLowerCase();
  if (s === "jpeg") {
    return "jpg";
  }
  if (s === "svg+xml") {
    return "svg";
  }
  return s;
}

function extFromPath(path: string): string | undefined {
  const match = /\.([a-zA-Z0-9]+)$/.exec(path);
  return match ? match[1].toLowerCase() : undefined;
}

/** Decodes a `data:image/...;base64,...` URL into raw bytes and an extension. */
function parseImageDataUrl(
  dataUrl: string
): { bytes: Uint8Array; ext: string } | undefined {
  const match = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.*)$/.exec(dataUrl);
  if (!match) {
    return undefined;
  }
  return {
    bytes: new Uint8Array(Buffer.from(match[2], "base64")),
    ext: extFromMime(match[1]),
  };
}

/** Creates, reuses and tracks editor panels — one per open todo. */
export class EditorPanelManager {
  private readonly panels = new Map<string, EditorPanel>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore,
    private readonly actions: IssueActions
  ) {}

  open(scope: Scope, id: string): void {
    if (!this.store.getTodo(scope, id)) {
      return;
    }
    const key = panelKey(scope, id);
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal();
      return;
    }
    const panel = new EditorPanel(this.context, this.store, this.actions, scope, id, () =>
      this.panels.delete(key)
    );
    this.panels.set(key, panel);
  }
}

/** A single webview panel bound to one todo. */
class EditorPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  /** Set while the host itself is writing, to ignore its own change event. */
  private selfEditing = false;
  /** Note text the webview currently holds, to detect external rewrites. */
  private lastNote?: string;
  /** `syncedAt` of the issue mirror the webview currently shows. */
  private lastIssueSync?: number;
  /** Done state the webview currently shows. */
  private lastDone?: boolean;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore,
    private readonly actions: IssueActions,
    private readonly scope: Scope,
    private readonly id: string,
    private readonly onDisposed: () => void
  ) {
    const todo = store.getTodo(scope, id)!;
    this.panel = vscode.window.createWebviewPanel(
      "vscodetodo.editor",
      todo.title,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: this.resourceRoots(),
      }
    );
    this.panel.webview.html = this.getHtml(this.panel.webview);

    this.panel.webview.onDidReceiveMessage(
      (m: FromEditor) => this.handleMessage(m),
      undefined,
      this.disposables
    );
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);

    // React to external changes: close if deleted, keep the tab title fresh.
    this.store.onDidChange(
      (changed) => {
        if (changed !== this.scope || this.selfEditing) {
          return;
        }
        const current = this.store.getTodo(this.scope, this.id);
        if (!current) {
          this.panel.dispose();
          return;
        }
        this.panel.title = current.title;
        // Content rewritten elsewhere (e.g. issue sync fetched images): reload
        // so a later save from this panel does not overwrite it.
        if (current.note !== this.lastNote) {
          this.postLoad();
          return;
        }
        if (current.issue?.syncedAt !== this.lastIssueSync) {
          this.postIssue(current);
        }
        if (current.done !== this.lastDone) {
          this.lastDone = current.done;
          const message: ToEditor = { type: "done", done: current.done };
          void this.panel.webview.postMessage(message);
        }
      },
      undefined,
      this.disposables
    );
  }

  reveal(): void {
    this.panel.reveal();
  }

  private resourceRoots(): vscode.Uri[] {
    const roots = [vscode.Uri.joinPath(this.context.extensionUri, "media")];
    const scopeRoot = getScopeRoot(this.context, this.scope);
    if (scopeRoot) {
      roots.push(getAttachmentsDir(scopeRoot));
    }
    return roots;
  }

  private async handleMessage(message: FromEditor): Promise<void> {
    switch (message.type) {
      case "ready":
        this.postLoad();
        break;
      case "patch": {
        this.selfEditing = true;
        const updated = await this.store.update(this.scope, this.id, message.patch);
        this.selfEditing = false;
        if (updated && message.patch.done !== undefined) {
          this.lastDone = updated.done;
        }
        if (updated && message.patch.note !== undefined) {
          this.lastNote = updated.note;
        }
        if (updated && message.patch.title !== undefined) {
          this.panel.title = updated.title;
        }
        break;
      }
      case "addImage": {
        const parsed = parseImageDataUrl(message.dataUrl);
        if (parsed) {
          const name = await this.store.addImage(
            this.scope,
            this.id,
            parsed.bytes,
            parsed.ext
          );
          if (name) {
            this.postImageAdded(name, message.token);
          }
        }
        break;
      }
      case "pickImage":
        await this.pickImage();
        break;
      case "removeImage":
        await this.store.removeImage(this.scope, this.id, message.name);
        this.postImages();
        break;
      case "openImage":
        this.openImage(message.name);
        break;
      case "issueComment":
        await this.issueAction(message.number, async (posted) => {
          await this.actions.comment(this.scope, this.id, message.number, message.body);
          posted();
        });
        break;
      case "issueState":
        await this.issueAction(message.number, async (posted) => {
          if (message.comment?.trim()) {
            await this.actions.comment(this.scope, this.id, message.number, message.comment);
            posted();
          }
          await this.actions.setState(
            this.scope,
            this.id,
            message.number,
            message.state,
            message.reason
          );
        });
        break;
      case "copyScript":
        await vscode.env.clipboard.writeText(message.code);
        void vscode.window.setStatusBarMessage("Todo: script copied", 2000);
        break;
    }
  }

  private async issueAction(
    number: number,
    run: (commentPosted: () => void) => Promise<void>
  ): Promise<void> {
    let commentPosted = false;
    let result: ToEditor;
    try {
      await run(() => (commentPosted = true));
      result = { type: "issueActionResult", number, ok: true, commentPosted };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(error);
      result = { type: "issueActionResult", number, ok: false, error, commentPosted };
    }
    void this.panel.webview.postMessage(result);
  }

  private async pickImage(): Promise<void> {
    const picks = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: "Attach",
      filters: { Images: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"] },
    });
    if (!picks) {
      return;
    }
    for (const uri of picks) {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const ext = extFromPath(uri.path) ?? "png";
      await this.store.addImage(this.scope, this.id, bytes, ext);
    }
    this.postImages();
  }

  private openImage(name: string): void {
    const scopeRoot = getScopeRoot(this.context, this.scope);
    if (!scopeRoot) {
      return;
    }
    const uri = vscode.Uri.joinPath(getAttachmentsDir(scopeRoot), name);
    void vscode.commands.executeCommand("vscode.open", uri);
  }

  private postImages(): void {
    const todo = this.store.getTodo(this.scope, this.id);
    if (!todo) {
      return;
    }
    const message: ToEditor = { type: "images", images: this.resolveImages(todo.images) };
    void this.panel.webview.postMessage(message);
  }

  private postImageAdded(name: string, token?: string): void {
    const todo = this.store.getTodo(this.scope, this.id);
    if (!todo) {
      return;
    }
    const images = this.resolveImages(todo.images);
    const image = images.find((img) => img.name === name);
    if (!image) {
      return;
    }
    const message: ToEditor = { type: "imageAdded", image, images, token };
    void this.panel.webview.postMessage(message);
  }

  private postLoad(): void {
    const todo = this.store.getTodo(this.scope, this.id);
    if (!todo) {
      this.panel.dispose();
      return;
    }
    this.lastNote = todo.note;
    this.lastIssueSync = todo.issue?.syncedAt;
    this.lastDone = todo.done;
    const message: ToEditor = { type: "load", todo: this.toEditorTodo(todo) };
    void this.panel.webview.postMessage(message);
  }

  private toEditorTodo(todo: Todo): EditorTodo {
    return {
      id: todo.id,
      scope: this.scope,
      title: todo.title,
      done: todo.done,
      note: todo.note,
      images: this.resolveImages(todo.images),
      scripts: todo.scripts,
      source: todo.source,
      issue: todo.issue,
      issueImages: this.resolveImages(Object.values(todo.issue?.assets ?? {})),
    };
  }

  /** Updates only the issue section, leaving the note being edited alone. */
  private postIssue(todo: Todo): void {
    this.lastIssueSync = todo.issue?.syncedAt;
    const message: ToEditor = {
      type: "issue",
      issue: todo.issue,
      issueImages: this.resolveImages(Object.values(todo.issue?.assets ?? {})),
    };
    void this.panel.webview.postMessage(message);
  }

  private resolveImages(names: string[]): EditorImage[] {
    const scopeRoot = getScopeRoot(this.context, this.scope);
    if (!scopeRoot) {
      return [];
    }
    const dir = getAttachmentsDir(scopeRoot);
    return names.map((name) => ({
      name,
      src: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(dir, name)).toString(),
    }));
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview", "editor.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview", "editor.css")
    );
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>Todo</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  private dispose(): void {
    this.onDisposed();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
