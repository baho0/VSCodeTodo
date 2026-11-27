/** Where a set of todos lives. */
export type Scope = "workspace" | "global";

export const SCOPES: readonly Scope[] = ["workspace", "global"];

/** A stored code/script snippet attached to a todo (view-only, not executed). */
export interface ScriptBlock {
  id: string;
  title: string;
  /** highlight.js language id, e.g. "bash", "typescript", "python". */
  language: string;
  code: string;
}

/** Remote item a todo was imported from (e.g. a GitHub issue). */
export interface IssueSource {
  kind: "github-issue";
  /** "owner/repo" */
  repo: string;
  number: number;
  url: string;
}

/** Stable key for deduplicating imported issues. */
export function issueKey(source: Pick<IssueSource, "repo" | "number">): string {
  return `${source.repo.toLowerCase()}#${source.number}`;
}

/** A comment on a GitHub issue (body is Markdown with localized images). */
export interface IssueComment {
  id: number;
  author: string;
  /** ISO timestamp. */
  createdAt: string;
  url: string;
  body: string;
}

/** A sub-issue shown as its own part inside the parent's todo. */
export interface IssueThread {
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
  author: string;
  body: string;
  comments: IssueComment[];
}

/**
 * Read-only mirror of an issue's discussion, refreshed on every sync where the
 * issue changed. Kept apart from the user's own note so syncing never
 * overwrites what the user wrote.
 */
export interface IssueMirror {
  /** State of the issue itself as last seen (older mirrors may lack it). */
  state?: "open" | "closed";
  comments: IssueComment[];
  subIssues: IssueThread[];
  /** Change marker of the remote issue; the mirror is rebuilt when it differs. */
  fingerprint: string;
  syncedAt: number;
  /** Remote image key (asset id or URL) → attachment file name. */
  assets: Record<string, string>;
}

/** A single todo item with rich content. */
export interface Todo {
  id: string;
  title: string;
  done: boolean;
  /** Free-form note, interpreted as Markdown. */
  note: string;
  /** Image file names relative to the scope's attachments directory. */
  images: string[];
  scripts: ScriptBlock[];
  /** Set when the todo was imported from an issue tracker. */
  source?: IssueSource;
  /** Comments and sub-issues of the linked issue (read-only, synced). */
  issue?: IssueMirror;
  /** Manual sort position; lower comes first. */
  order: number;
  createdAt: number;
  updatedAt: number;
}

/** On-disk shape of a scope's data file. */
export interface TodoFile {
  version: number;
  todos: Todo[];
}

export const DATA_VERSION = 1;

/** Fields accepted when creating a todo; everything else is defaulted. */
export interface NewTodoInput {
  title: string;
  note?: string;
  /** Attachment file names already saved via `TodoStore.saveAttachment`. */
  images?: string[];
  source?: IssueSource;
}

/** Fields that may be patched on an existing todo. */
export type TodoPatch = Partial<
  Pick<Todo, "title" | "done" | "note" | "images" | "scripts" | "issue">
>;
