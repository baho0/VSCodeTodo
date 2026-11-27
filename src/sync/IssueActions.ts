import * as vscode from "vscode";
import { IssueComment, IssueMirror, Scope, Todo } from "../model/types";
import { TodoStore } from "../storage/TodoStore";
import {
  getGitHubSession,
  GitHubClient,
  GitHubError,
  parseRepoSlug,
  RepoRef,
} from "../integrations/github";

export type IssueState = "open" | "closed";
export type CloseReason = "completed" | "not_planned";

/**
 * Writes back to GitHub from a todo: comments and closing/reopening the
 * linked issue or one of its sub-issues. On success the todo's mirror is
 * patched right away so the editor reflects it without waiting for a sync.
 */
export class IssueActions {
  constructor(
    private readonly store: TodoStore,
    private readonly log: vscode.OutputChannel
  ) {}

  async comment(scope: Scope, todoId: string, number: number, body: string): Promise<void> {
    const text = body.trim();
    if (!text) {
      throw new Error("The comment is empty.");
    }
    const { todo, repo } = this.target(scope, todoId, number);
    const client = await this.client();
    const created = await this.run(`comment on #${number}`, () =>
      client.createComment(repo, number, text)
    );
    const comment: IssueComment = {
      id: created.id,
      author: created.user?.login ?? "you",
      createdAt: created.created_at,
      url: created.html_url,
      body: (created.body ?? text).trim(),
    };
    const mirror = this.editableMirror(scope, todo.id);
    const thread =
      number === todo.source!.number
        ? mirror
        : mirror.subIssues.find((s) => s.number === number);
    thread?.comments.push(comment);
    await this.store.update(scope, todo.id, { issue: mirror });
  }

  async setState(
    scope: Scope,
    todoId: string,
    number: number,
    state: IssueState,
    reason?: CloseReason
  ): Promise<void> {
    const { todo, repo } = this.target(scope, todoId, number);
    const client = await this.client();
    await this.run(`${state === "closed" ? "close" : "reopen"} #${number}`, () =>
      client.setIssueState(repo, number, state, reason)
    );
    const mirror = this.editableMirror(scope, todo.id);
    if (number === todo.source!.number) {
      mirror.state = state;
      await this.store.update(scope, todo.id, { issue: mirror, done: state === "closed" });
    } else {
      const sub = mirror.subIssues.find((s) => s.number === number);
      if (sub) {
        sub.state = state;
      }
      await this.store.update(scope, todo.id, { issue: mirror });
    }
  }

  /** Resolves the repo and checks the number belongs to this todo's issue. */
  private target(scope: Scope, todoId: string, number: number): { todo: Todo; repo: RepoRef } {
    const todo = this.store.getTodo(scope, todoId);
    const source = todo?.source;
    if (!todo || source?.kind !== "github-issue") {
      throw new Error("This todo is not linked to a GitHub issue.");
    }
    const repo = parseRepoSlug(source.repo);
    const known =
      number === source.number || todo.issue?.subIssues.some((s) => s.number === number);
    if (!repo || !known) {
      throw new Error(`Issue #${number} does not belong to this todo.`);
    }
    return { todo, repo };
  }

  /** A copy of the current mirror (or an empty one) that is safe to modify. */
  private editableMirror(scope: Scope, todoId: string): IssueMirror {
    const current = this.store.getTodo(scope, todoId)?.issue;
    const mirror: IssueMirror = current
      ? structuredClone(current)
      : { comments: [], subIssues: [], fingerprint: "", syncedAt: 0, assets: {} };
    // A new syncedAt makes open editors refresh; the next sync sees GitHub's
    // new updated_at and rebuilds the mirror from the server anyway.
    mirror.syncedAt = Date.now();
    return mirror;
  }

  private async client(): Promise<GitHubClient> {
    const session = await getGitHubSession(true);
    if (!session) {
      throw new Error("Sign in to GitHub to comment on or close issues.");
    }
    return new GitHubClient(session.accessToken);
  }

  private async run<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      const result = await fn();
      this.log.appendLine(`[issues] ${what}: ok`);
      return result;
    } catch (err) {
      this.log.appendLine(`[issues] ${what} failed: ${String(err)}`);
      if (err instanceof GitHubError && (err.status === 403 || err.status === 404)) {
        throw new Error(
          `GitHub refused to ${what} (${err.status}). Check that your account can write to this repository.`
        );
      }
      throw err;
    }
  }
}
