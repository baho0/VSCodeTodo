import { Scope } from "../model/types";

/** Slim projection of a todo sent to the sidebar list. */
export interface TodoView {
  id: string;
  title: string;
  done: boolean;
  imageCount: number;
  scriptCount: number;
  /** Linked GitHub issue number, if imported from one. */
  issueNumber?: number;
  issueUrl?: string;
  /** Comments on the linked issue (from the last sync). */
  commentCount?: number;
  /** Sub-issue progress of the linked issue. */
  subIssues?: { done: number; total: number };
  /** Webview URI of the first attached image, if any. */
  thumb?: string;
}

export interface SidebarState {
  scope: Scope;
  available: Record<Scope, boolean>;
  todos: TodoView[];
}

/** Messages sent from the extension host to the sidebar webview. */
export type ToSidebar = { type: "state"; state: SidebarState };

/** Messages sent from the sidebar webview to the extension host. */
export type FromSidebar =
  | { type: "ready" }
  | { type: "add"; title: string }
  | { type: "toggle"; id: string }
  | { type: "delete"; id: string }
  | { type: "open"; id: string }
  | { type: "openUrl"; url: string }
  | { type: "reorder"; orderedIds: string[] }
  | { type: "switchScope"; scope: Scope };
