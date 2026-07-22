import * as vscode from "vscode";
import { Scope } from "../model/types";

export const DATA_FILE = "todos.json";
export const ATTACHMENTS_DIR = "attachments";

/**
 * Root directory that holds a scope's data file and attachments.
 * - workspace: `<firstWorkspaceFolder>/.vscode/todos`
 * - global:    `<extension global storage>`
 *
 * Returns `undefined` for the workspace scope when no folder is open.
 */
export function getScopeRoot(
  context: vscode.ExtensionContext,
  scope: Scope
): vscode.Uri | undefined {
  if (scope === "global") {
    return context.globalStorageUri;
  }
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return undefined;
  }
  return vscode.Uri.joinPath(folder.uri, ".vscode", "todos");
}

export function getDataFileUri(root: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(root, DATA_FILE);
}

export function getAttachmentsDir(root: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(root, ATTACHMENTS_DIR);
}
