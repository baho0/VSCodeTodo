import * as vscode from "vscode";
import { Scope, Todo } from "../model/types";
import { EditorImage, EditorTodo, FromEditor, ToEditor } from "../messaging/editorProtocol";
import { TodoStore } from "../storage/TodoStore";
import { getAttachmentsDir, getScopeRoot } from "../storage/paths";
import { getNonce } from "../util/nonce";

function panelKey(scope: Scope, id: string): string {
  return `${scope}:${id}`;
}

/** Creates, reuses and tracks editor panels — one per open todo. */
export class EditorPanelManager {
  private readonly panels = new Map<string, EditorPanel>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore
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
    const panel = new EditorPanel(this.context, this.store, scope, id, () =>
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

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore,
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
        } else {
          this.panel.title = current.title;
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
        if (updated && message.patch.title !== undefined) {
          this.panel.title = updated.title;
        }
        break;
      }
    }
  }

  private postLoad(): void {
    const todo = this.store.getTodo(this.scope, this.id);
    if (!todo) {
      this.panel.dispose();
      return;
    }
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
    };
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
