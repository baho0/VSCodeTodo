import * as vscode from "vscode";
import { Scope } from "../model/types";
import { FromSidebar, SidebarState, ToSidebar, TodoView } from "../messaging/protocol";
import { TodoStore } from "../storage/TodoStore";
import { getAttachmentsDir, getScopeRoot } from "../storage/paths";
import { getNonce } from "../util/nonce";

const LAST_SCOPE_KEY = "vscodetodo.lastScope";

/** Renders the activity-bar todo list and relays user actions to the store. */
export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "vscodetodo.sidebar";

  private view?: vscode.WebviewView;
  private scope: Scope;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore,
    private readonly openTodo: (scope: Scope, id: string) => void
  ) {
    const saved = context.workspaceState.get<Scope>(LAST_SCOPE_KEY);
    this.scope = this.pickInitialScope(saved);

    // Keep the sidebar in sync whenever the visible scope's data changes.
    this.store.onDidChange((changed) => {
      if (changed === this.scope) {
        this.postState();
      }
    });
  }

  private pickInitialScope(preferred?: Scope): Scope {
    if (preferred && this.store.isAvailable(preferred)) {
      return preferred;
    }
    return this.store.isAvailable("workspace") ? "workspace" : "global";
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    const webview = webviewView.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: this.resourceRoots(),
    };
    webview.html = this.getHtml(webview);

    webview.onDidReceiveMessage((message: FromSidebar) => this.handleMessage(message));
    // Re-send state when the view is revealed again (webview may have reset).
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.postState();
      }
    });
  }

  /** Programmatic add used by the view-title button / command palette. */
  async promptAdd(): Promise<void> {
    if (!this.store.isAvailable(this.scope)) {
      return;
    }
    const title = await vscode.window.showInputBox({
      prompt: "New todo",
      placeHolder: "What needs to be done?",
    });
    if (title && title.trim()) {
      await this.store.add(this.scope, { title });
    }
  }

  private async handleMessage(message: FromSidebar): Promise<void> {
    switch (message.type) {
      case "ready":
        this.postState();
        break;
      case "add":
        if (message.title.trim()) {
          await this.store.add(this.scope, { title: message.title });
        }
        break;
      case "toggle":
        await this.store.toggleDone(this.scope, message.id);
        break;
      case "delete":
        await this.confirmDelete(message.id);
        break;
      case "reorder":
        await this.store.reorder(this.scope, message.orderedIds);
        break;
      case "switchScope":
        this.setScope(message.scope);
        break;
      case "open":
        this.openTodo(this.scope, message.id);
        break;
      case "openUrl":
        if (/^https:\/\/github\.com\//.test(message.url)) {
          void vscode.env.openExternal(vscode.Uri.parse(message.url));
        }
        break;
    }
  }

  private async confirmDelete(id: string): Promise<void> {
    const todo = this.store.getTodo(this.scope, id);
    if (!todo) {
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `Delete “${todo.title}”?`,
      { modal: true, detail: "This also removes its images and cannot be undone." },
      "Delete"
    );
    if (choice === "Delete") {
      await this.store.remove(this.scope, id);
    }
  }

  private setScope(scope: Scope): void {
    if (!this.store.isAvailable(scope)) {
      return;
    }
    this.scope = scope;
    void this.context.workspaceState.update(LAST_SCOPE_KEY, scope);
    this.postState();
  }

  private resourceRoots(): vscode.Uri[] {
    const roots = [vscode.Uri.joinPath(this.context.extensionUri, "media")];
    for (const scope of ["workspace", "global"] as Scope[]) {
      const scopeRoot = getScopeRoot(this.context, scope);
      if (scopeRoot) {
        roots.push(getAttachmentsDir(scopeRoot));
      }
    }
    return roots;
  }

  private thumbUri(name: string): string | undefined {
    const scopeRoot = getScopeRoot(this.context, this.scope);
    if (!scopeRoot || !this.view) {
      return undefined;
    }
    const uri = vscode.Uri.joinPath(getAttachmentsDir(scopeRoot), name);
    return this.view.webview.asWebviewUri(uri).toString();
  }

  private postState(): void {
    if (!this.view) {
      return;
    }
    const todos: TodoView[] = this.store.getTodos(this.scope).map((t) => ({
      id: t.id,
      title: t.title,
      done: t.done,
      imageCount: t.images.length,
      scriptCount: t.scripts.length,
      issueNumber: t.source?.number,
      issueUrl: t.source?.url,
      commentCount: t.issue?.comments.length,
      subIssues:
        t.issue && t.issue.subIssues.length > 0
          ? {
              done: t.issue.subIssues.filter((s) => s.state === "closed").length,
              total: t.issue.subIssues.length,
            }
          : undefined,
      thumb: t.images.length > 0 ? this.thumbUri(t.images[0]) : undefined,
    }));
    const state: SidebarState = {
      scope: this.scope,
      available: {
        workspace: this.store.isAvailable("workspace"),
        global: this.store.isAvailable("global"),
      },
      todos,
    };
    const message: ToSidebar = { type: "state", state };
    void this.view.webview.postMessage(message);
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview", "sidebar.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview", "sidebar.css")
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
  <title>Todos</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
