import * as vscode from "vscode";
import { randomUUID } from "crypto";
import {
  DATA_VERSION,
  NewTodoInput,
  Scope,
  SCOPES,
  Todo,
  TodoFile,
  TodoPatch,
} from "../model/types";
import { getAttachmentsDir, getDataFileUri, getScopeRoot } from "./paths";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Owns all todo data for both scopes: loads from disk, keeps an in-memory
 * cache, persists changes and notifies listeners. All mutating methods persist
 * before resolving, so the on-disk file is always consistent with the cache.
 */
export class TodoStore {
  private readonly cache = new Map<Scope, Todo[]>();
  private readonly _onDidChange = new vscode.EventEmitter<Scope>();

  /** Fires with the scope whose todos changed. */
  readonly onDidChange = this._onDidChange.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /** True when this scope has a place to store data (a folder is open). */
  isAvailable(scope: Scope): boolean {
    return getScopeRoot(this.context, scope) !== undefined;
  }

  /** Loads every available scope from disk into the cache. */
  async init(): Promise<void> {
    await Promise.all(SCOPES.map((scope) => this.load(scope)));
  }

  private async load(scope: Scope): Promise<void> {
    const root = getScopeRoot(this.context, scope);
    if (!root) {
      this.cache.set(scope, []);
      return;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(getDataFileUri(root));
      const parsed = JSON.parse(decoder.decode(bytes)) as TodoFile;
      this.cache.set(scope, Array.isArray(parsed.todos) ? parsed.todos : []);
    } catch (err) {
      if (err instanceof vscode.FileSystemError && err.code === "FileNotFound") {
        this.cache.set(scope, []);
      } else {
        console.error(`[vscodetodo] failed to load ${scope} todos`, err);
        this.cache.set(scope, []);
      }
    }
  }

  /** Todos for a scope, sorted by manual order then creation time. */
  getTodos(scope: Scope): Todo[] {
    const list = this.cache.get(scope) ?? [];
    return [...list].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }

  getTodo(scope: Scope, id: string): Todo | undefined {
    return this.cache.get(scope)?.find((t) => t.id === id);
  }

  async add(scope: Scope, input: NewTodoInput): Promise<Todo> {
    const [todo] = await this.addMany(scope, [input]);
    return todo;
  }

  /** Adds several todos with a single write (used by bulk imports). */
  async addMany(scope: Scope, inputs: NewTodoInput[]): Promise<Todo[]> {
    if (inputs.length === 0) {
      return [];
    }
    const list = this.cache.get(scope) ?? [];
    const now = Date.now();
    const nextOrder = list.reduce((max, t) => Math.max(max, t.order + 1), 0);
    const created = inputs.map(
      (input, index): Todo => ({
        id: randomUUID(),
        title: input.title.trim() || "Untitled",
        done: false,
        note: input.note ?? "",
        images: input.images ? [...input.images] : [],
        scripts: [],
        ...(input.source ? { source: input.source } : {}),
        order: nextOrder + index,
        createdAt: now,
        updatedAt: now,
      })
    );
    list.push(...created);
    this.cache.set(scope, list);
    await this.persist(scope);
    return created;
  }

  /** Marks several todos done with a single write. Returns how many changed. */
  async markDone(scope: Scope, ids: string[]): Promise<number> {
    const wanted = new Set(ids);
    const now = Date.now();
    let changed = 0;
    for (const todo of this.cache.get(scope) ?? []) {
      if (wanted.has(todo.id) && !todo.done) {
        todo.done = true;
        todo.updatedAt = now;
        changed++;
      }
    }
    if (changed > 0) {
      await this.persist(scope);
    }
    return changed;
  }

  async update(scope: Scope, id: string, patch: TodoPatch): Promise<Todo | undefined> {
    const todo = this.getTodo(scope, id);
    if (!todo) {
      return undefined;
    }
    Object.assign(todo, patch, { updatedAt: Date.now() });
    await this.persist(scope);
    return todo;
  }

  async toggleDone(scope: Scope, id: string): Promise<void> {
    const todo = this.getTodo(scope, id);
    if (!todo) {
      return;
    }
    todo.done = !todo.done;
    todo.updatedAt = Date.now();
    await this.persist(scope);
  }

  async remove(scope: Scope, id: string): Promise<void> {
    const list = this.cache.get(scope) ?? [];
    const removed = list.find((t) => t.id === id);
    const next = list.filter((t) => t.id !== id);
    if (next.length === list.length) {
      return;
    }
    this.cache.set(scope, next);
    await this.persist(scope);
    if (removed) {
      await this.deleteImageFiles(scope, [
        ...removed.images,
        ...Object.values(removed.issue?.assets ?? {}),
      ]);
    }
  }

  /** Imports raw image bytes into the scope and attaches them to a todo. */
  async addImage(
    scope: Scope,
    todoId: string,
    bytes: Uint8Array,
    ext: string
  ): Promise<string | undefined> {
    const todo = this.getTodo(scope, todoId);
    const root = getScopeRoot(this.context, scope);
    if (!todo || !root) {
      return undefined;
    }
    const dir = getAttachmentsDir(root);
    await vscode.workspace.fs.createDirectory(dir);
    const name = `${randomUUID()}.${ext}`;
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, name), bytes);
    todo.images.push(name);
    todo.updatedAt = Date.now();
    await this.persist(scope);
    return name;
  }

  /**
   * Writes an image into the scope's attachments folder without attaching it
   * to a todo. Returns the stored file name.
   */
  async saveAttachment(
    scope: Scope,
    bytes: Uint8Array,
    ext: string
  ): Promise<string | undefined> {
    const root = getScopeRoot(this.context, scope);
    if (!root) {
      return undefined;
    }
    const dir = getAttachmentsDir(root);
    await vscode.workspace.fs.createDirectory(dir);
    const name = `${randomUUID()}.${ext}`;
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, name), bytes);
    return name;
  }

  async removeImage(scope: Scope, todoId: string, name: string): Promise<void> {
    const todo = this.getTodo(scope, todoId);
    if (!todo || !todo.images.includes(name)) {
      return;
    }
    todo.images = todo.images.filter((n) => n !== name);
    todo.updatedAt = Date.now();
    await this.persist(scope);
    await this.deleteImageFiles(scope, [name]);
  }

  /** Deletes attachment files that are no longer referenced. */
  async deleteAttachments(scope: Scope, names: string[]): Promise<void> {
    await this.deleteImageFiles(scope, names);
  }

  private async deleteImageFiles(scope: Scope, names: string[]): Promise<void> {
    const root = getScopeRoot(this.context, scope);
    if (!root || names.length === 0) {
      return;
    }
    const dir = getAttachmentsDir(root);
    await Promise.all(
      names.map(async (name) => {
        try {
          await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, name));
        } catch {
          // File already gone — nothing to clean up.
        }
      })
    );
  }

  /** Reassigns `order` to match the given id sequence. Unknown ids are ignored. */
  async reorder(scope: Scope, orderedIds: string[]): Promise<void> {
    const list = this.cache.get(scope) ?? [];
    const position = new Map(orderedIds.map((id, index) => [id, index]));
    for (const todo of list) {
      const pos = position.get(todo.id);
      if (pos !== undefined) {
        todo.order = pos;
      }
    }
    await this.persist(scope);
  }

  private async persist(scope: Scope): Promise<void> {
    const root = getScopeRoot(this.context, scope);
    if (!root) {
      return;
    }
    await vscode.workspace.fs.createDirectory(root);
    const payload: TodoFile = {
      version: DATA_VERSION,
      todos: this.cache.get(scope) ?? [],
    };
    const bytes = encoder.encode(JSON.stringify(payload, null, 2));
    await vscode.workspace.fs.writeFile(getDataFileUri(root), bytes);
    this._onDidChange.fire(scope);
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}
