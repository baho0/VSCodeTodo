import { IssueMirror, IssueSource, ScriptBlock, Scope } from "../model/types";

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
  /** Linked GitHub issue, if the todo was imported from one. */
  source?: IssueSource;
  issue?: IssueMirror;
  /** Webview URIs for images referenced by the issue mirror. */
  issueImages: EditorImage[];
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
  scripts?: ScriptBlock[];
}

/** Messages sent from the extension host to the editor webview. */
export type ToEditor =
  | { type: "load"; todo: EditorTodo }
  | { type: "images"; images: EditorImage[] }
  | { type: "imageAdded"; image: EditorImage; images: EditorImage[]; token?: string }
  | { type: "issue"; issue?: IssueMirror; issueImages: EditorImage[] }
  | { type: "done"; done: boolean }
  /** Outcome of an issueComment / issueState request for issue `number`. */
  | {
      type: "issueActionResult";
      number: number;
      ok: boolean;
      error?: string;
      /** True when a comment was posted, even if a later step failed. */
      commentPosted?: boolean;
    };

/** Messages sent from the editor webview to the extension host. */
export type FromEditor =
  | { type: "ready" }
  | { type: "patch"; patch: EditorPatch }
  | { type: "addImage"; dataUrl: string; token?: string }
  | { type: "pickImage" }
  | { type: "removeImage"; name: string }
  | { type: "openImage"; name: string }
  | { type: "copyScript"; code: string }
  /** Post a comment on the linked issue or one of its sub-issues. */
  | { type: "issueComment"; number: number; body: string }
  /** Close or reopen the linked issue or a sub-issue, optionally commenting first. */
  | {
      type: "issueState";
      number: number;
      state: "open" | "closed";
      reason?: "completed" | "not_planned";
      comment?: string;
    };
