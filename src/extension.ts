import * as vscode from "vscode";
import { TodoStore } from "./storage/TodoStore";
import { SidebarProvider } from "./views/SidebarProvider";
import { EditorPanelManager } from "./views/EditorPanel";
import { IssueSync } from "./sync/IssueSync";
import { IssueActions } from "./sync/IssueActions";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const store = new TodoStore(context);
  context.subscriptions.push(store);
  await store.init();

  const log = vscode.window.createOutputChannel("VSCode Todo");
  const editors = new EditorPanelManager(context, store, new IssueActions(store, log));
  const sidebar = new SidebarProvider(context, store, (scope, id) =>
    editors.open(scope, id)
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewType, sidebar),
    vscode.commands.registerCommand("vscodetodo.addTodo", () => sidebar.promptAdd())
  );

  const issues = new IssueSync(context, store, log);
  context.subscriptions.push(
    log,
    issues,
    vscode.commands.registerCommand("vscodetodo.syncIssues", () => issues.sync(true))
  );
  issues.start();
}

export function deactivate(): void {
  // Nothing to clean up beyond disposables registered on the context.
}
