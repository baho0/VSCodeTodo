import { ScriptBlock, Scope } from "../model/types";

/** The todo data handed to an editor webview. */
export interface EditorTodo {
  id: string;
  scope: Scope;
  title: string;
  done: boolean;
  note: string;
  /** Webview-safe URIs for attached images (resolved by the host). */
  images: EditorImage[];
  scripts: ScriptBlock[];
}

export interface EditorImage {
  name: string;
  /** `asWebviewUri` string that the webview can load directly. */
  src: string;
}

/** Field-level edits the editor may push back to the host. */
export interface EditorPatch {
  title?: string;
  done?: boolean;
  note?: string;
}

/** Messages sent from the extension host to the editor webview. */
export type ToEditor = { type: "load"; todo: EditorTodo };

/** Messages sent from the editor webview to the extension host. */
export type FromEditor =
  | { type: "ready" }
  | { type: "patch"; patch: EditorPatch };
