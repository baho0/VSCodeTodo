import * as vscode from "vscode";
import { TodoStore } from "./storage/TodoStore";
import { SidebarProvider } from "./views/SidebarProvider";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const store = new TodoStore(context);
  context.subscriptions.push(store);
  await store.init();

  const sidebar = new SidebarProvider(context, store);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewType, sidebar),
    vscode.commands.registerCommand("vscodetodo.addTodo", () => sidebar.promptAdd())
  );
}

export function deactivate(): void {
  // Nothing to clean up beyond disposables registered on the context.
}
