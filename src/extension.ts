import * as vscode from "vscode";
import { TodoStore } from "./storage/TodoStore";

/**
 * Placeholder sidebar view for the scaffold phase. It is replaced by the real
 * todo list provider in a later phase; for now it only proves that activation,
 * the activity bar container and the webview view are wired up correctly.
 */
class PlaceholderSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "vscodetodo.sidebar";

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = { enableScripts: false };
    webviewView.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-descriptionForeground);
      padding: 16px;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <p>Todo list coming soon.</p>
</body>
</html>`;
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const store = new TodoStore(context);
  context.subscriptions.push(store);
  await store.init();

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      PlaceholderSidebarProvider.viewType,
      new PlaceholderSidebarProvider()
    )
  );
}

export function deactivate(): void {
  // Nothing to clean up yet.
}
