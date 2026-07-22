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
}

/** Fields that may be patched on an existing todo. */
export type TodoPatch = Partial<
  Pick<Todo, "title" | "done" | "note" | "images" | "scripts">
>;
