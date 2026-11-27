import * as vscode from "vscode";
import { issueKey, IssueSource, NewTodoInput, Todo } from "../model/types";
import { TodoStore } from "../storage/TodoStore";
import {
  hasRemoteGitHubImages,
  localizeImages,
  LocalizeDeps,
} from "./issueImages";
import { buildIssueMirror, issueFingerprint } from "./issueMirror";
import {
  detectGitHubRepo,
  downloadImage,
  getGitHubSession,
  GitHubClient,
  GitHubError,
  GitHubIssue,
  issueNumberInRepo,
  parseRepoSlug,
  RepoRef,
  repoSlug,
} from "../integrations/github";

const CONFIG = "vscodetodo.issues";
/** Issue keys ever imported in this workspace, so deleted todos stay deleted. */
const IMPORTED_KEY = "vscodetodo.issues.imported";
/** Cap on per-issue lookups per sync when checking for closed issues. */
const MAX_CLOSE_CHECKS = 30;

interface SyncSettings {
  autoSync: boolean;
  intervalMinutes: number;
  repository: string;
  assignedToMeOnly: boolean;
  labels: string[];
  closeCompleted: boolean;
}

function readSettings(): SyncSettings {
  const c = vscode.workspace.getConfiguration(CONFIG);
  return {
    autoSync: c.get<boolean>("autoSync", true),
    intervalMinutes: Math.max(1, c.get<number>("syncIntervalMinutes", 10)),
    repository: c.get<string>("repository", "").trim(),
    assignedToMeOnly: c.get<boolean>("assignedToMeOnly", false),
    labels: c.get<string[]>("labels", []).filter((l) => l.trim()),
    closeCompleted: c.get<boolean>("closeCompleted", true),
  };
}

/** Imports GitHub issues of the open workspace's repo as workspace todos. */
export class IssueSync implements vscode.Disposable {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly disposables: vscode.Disposable[] = [];
  /** Todos whose images could not be fetched this session (avoid retry loops). */
  private readonly imageFailures = new Set<string>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: TodoStore,
    private readonly log: vscode.OutputChannel
  ) {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(CONFIG)) {
          this.schedule();
        }
      })
    );
  }

  /** Starts automatic syncing according to the current settings. */
  start(): void {
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const settings = readSettings();
    if (!settings.autoSync) {
      return;
    }
    void this.sync(false);
    this.timer = setInterval(
      () => void this.sync(false),
      settings.intervalMinutes * 60_000
    );
  }

  /**
   * Runs one sync. `interactive` syncs (from the command) may prompt for
   * sign-in and report results; automatic ones stay quiet unless new issues
   * arrive. Concurrent calls share the in-flight run.
   */
  sync(interactive: boolean): Promise<void> {
    if (!this.running) {
      this.running = this.run(interactive).finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private async run(interactive: boolean): Promise<void> {
    const work = () => this.syncOnce(interactive);
    try {
      if (interactive) {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Window, title: "Syncing GitHub issues…" },
          work
        );
      } else {
        await work();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(`[sync] failed: ${message}`);
      if (interactive) {
        void vscode.window.showErrorMessage(`Issue sync failed: ${message}`);
      }
    }
  }

  private async syncOnce(interactive: boolean): Promise<void> {
    const settings = readSettings();
    const notify = (msg: string) => {
      this.log.appendLine(`[sync] ${msg}`);
      if (interactive) {
        void vscode.window.showInformationMessage(msg);
      }
    };

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || !this.store.isAvailable("workspace")) {
      notify("Open a folder to sync issues into workspace todos.");
      return;
    }

    const repo = await this.resolveRepo(folder.uri, settings);
    if (!repo) {
      notify(
        settings.repository
          ? `Invalid "vscodetodo.issues.repository": expected "owner/repo".`
          : "No GitHub remote found for this workspace."
      );
      return;
    }

    let session = await getGitHubSession(interactive && settings.assignedToMeOnly);
    if (settings.assignedToMeOnly && !session) {
      notify("Sign in to GitHub to sync issues assigned to you.");
      return;
    }

    let issues: GitHubIssue[];
    try {
      issues = await this.fetchIssues(repo, settings, session);
    } catch (err) {
      // Private repos look like 404 without a token: offer to sign in once.
      if (!(err instanceof GitHubError && err.needsAuth && !session && interactive)) {
        throw err;
      }
      session = await getGitHubSession(true);
      if (!session) {
        throw err;
      }
      issues = await this.fetchIssues(repo, settings, session);
    }

    const slug = repoSlug(repo);
    const client = new GitHubClient(session?.accessToken);
    const linked = new Map<string, Todo>();
    for (const todo of this.store.getTodos("workspace")) {
      if (todo.source?.kind === "github-issue") {
        linked.set(issueKey(todo.source), todo);
      }
    }
    const imported = new Set(this.context.workspaceState.get<string[]>(IMPORTED_KEY, []));

    // Sub-issues whose parent is also synced are shown inside the parent's
    // todo instead of becoming todos of their own.
    const byNumber = new Map(issues.map((i) => [i.number, i]));
    const childrenOf = new Map<number, GitHubIssue[]>();
    for (const issue of issues) {
      const parent = issueNumberInRepo(issue.parent_issue_url, repo);
      if (parent !== undefined && byNumber.has(parent)) {
        childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), issue]);
      }
    }
    const isNestedChild = (issue: GitHubIssue) => {
      const parent = issueNumberInRepo(issue.parent_issue_url, repo);
      return parent !== undefined && byNumber.has(parent);
    };

    // 1. Import open issues we have never seen before.
    const fresh = issues.filter((issue) => {
      const key = issueKey({ repo: slug, number: issue.number });
      return !isNestedChild(issue) && !linked.has(key) && !imported.has(key);
    });
    const images = this.imageDeps(session?.accessToken);
    const inputs: NewTodoInput[] = [];
    for (const issue of fresh) {
      inputs.push(await toTodoInput(slug, issue, images));
    }
    const added = await this.store.addMany("workspace", inputs);
    for (const issue of fresh) {
      imported.add(issueKey({ repo: slug, number: issue.number }));
    }
    for (const key of linked.keys()) {
      imported.add(key);
    }
    await this.context.workspaceState.update(IMPORTED_KEY, [...imported]);

    // 2. Download images still referenced by URL in earlier imports.
    const htmlByNumber = new Map(issues.map((i) => [i.number, i.body_html]));
    let localized = 0;
    for (const todo of linked.values()) {
      if (
        todo.source!.repo.toLowerCase() !== slug.toLowerCase() ||
        this.imageFailures.has(todo.id) ||
        !hasRemoteGitHubImages(todo.note)
      ) {
        continue;
      }
      const result = await localizeImages(
        todo.note,
        htmlByNumber.get(todo.source!.number),
        images
      );
      const current = this.store.getTodo("workspace", todo.id);
      if (result.images.length === 0 || !current) {
        this.imageFailures.add(todo.id);
        continue;
      }
      await this.store.update("workspace", todo.id, {
        note: result.body,
        images: [...current.images, ...result.images],
      });
      localized++;
    }

    // 3. Refresh comments and sub-issues of open issues that changed.
    let discussions = 0;
    for (const todo of this.store.getTodos("workspace")) {
      if (
        todo.source?.kind !== "github-issue" ||
        todo.source.repo.toLowerCase() !== slug.toLowerCase()
      ) {
        continue;
      }
      const issue = byNumber.get(todo.source.number);
      if (!issue) {
        continue; // Closed or filtered out: keep the last mirror.
      }
      const fingerprint = issueFingerprint(issue, childrenOf.get(issue.number) ?? []);
      if (todo.issue?.fingerprint === fingerprint) {
        continue;
      }
      const discard = (names: string[]) => this.store.deleteAttachments("workspace", names);
      try {
        const { mirror, staleAssets } = await buildIssueMirror(
          client,
          repo,
          issue,
          fingerprint,
          todo.issue,
          images,
          discard
        );
        if (!this.store.getTodo("workspace", todo.id)) {
          // Deleted while we were fetching.
          await discard(Object.values(mirror.assets));
          continue;
        }
        await this.store.update("workspace", todo.id, { issue: mirror });
        await discard(staleAssets);
        discussions++;
      } catch (err) {
        this.log.appendLine(
          `[sync] could not load comments of #${issue.number}: ${String(err)}`
        );
      }
    }

    // 4. Complete todos whose issue has been closed.
    let closed = 0;
    if (settings.closeCompleted) {
      const openNumbers = new Set(issues.map((i) => i.number));
      const candidates = [...linked.values()]
        .filter(
          (t) =>
            !t.done &&
            t.source!.repo.toLowerCase() === slug.toLowerCase() &&
            !openNumbers.has(t.source!.number)
        )
        .slice(0, MAX_CLOSE_CHECKS);
      const toClose: string[] = [];
      for (const todo of candidates) {
        try {
          const issue = await client.getIssue(repo, todo.source!.number);
          if (issue.state === "closed") {
            toClose.push(todo.id);
          }
        } catch (err) {
          this.log.appendLine(
            `[sync] could not check #${todo.source!.number}: ${String(err)}`
          );
        }
      }
      closed = await this.store.markDone("workspace", toClose);
    }

    const parts: string[] = [];
    if (added.length > 0) {
      parts.push(`${added.length} new issue${added.length === 1 ? "" : "s"} added`);
    }
    if (closed > 0) {
      parts.push(`${closed} closed issue${closed === 1 ? "" : "s"} marked done`);
    }
    if (discussions > 0) {
      parts.push(
        `comments/sub-issues updated for ${discussions} todo${discussions === 1 ? "" : "s"}`
      );
    }
    if (localized > 0) {
      parts.push(`images downloaded for ${localized} todo${localized === 1 ? "" : "s"}`);
    }
    const summary = parts.length > 0 ? `${slug}: ${parts.join(", ")}.` : `${slug}: up to date.`;
    this.log.appendLine(`[sync] ${summary}`);
    if (interactive || added.length > 0) {
      void vscode.window.showInformationMessage(summary);
    }
  }

  private async resolveRepo(
    folder: vscode.Uri,
    settings: SyncSettings
  ): Promise<RepoRef | undefined> {
    if (settings.repository) {
      return parseRepoSlug(settings.repository);
    }
    return detectGitHubRepo(folder);
  }

  private fetchIssues(
    repo: RepoRef,
    settings: SyncSettings,
    session: vscode.AuthenticationSession | undefined
  ): Promise<GitHubIssue[]> {
    return new GitHubClient(session?.accessToken).listOpenIssues(repo, {
      assignee: settings.assignedToMeOnly ? session?.account.label : undefined,
      labels: settings.labels,
    });
  }

  private imageDeps(token: string | undefined): LocalizeDeps {
    return {
      download: (url) => downloadImage(url, token),
      save: (bytes, ext) => this.store.saveAttachment("workspace", bytes, ext),
      onError: (url, err) =>
        this.log.appendLine(`[sync] image download failed (${url.split("?")[0]}): ${String(err)}`),
    };
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.disposables.forEach((d) => d.dispose());
  }
}

async function toTodoInput(
  repo: string,
  issue: GitHubIssue,
  imageDeps: LocalizeDeps
): Promise<NewTodoInput> {
  const source: IssueSource = {
    kind: "github-issue",
    repo,
    number: issue.number,
    url: issue.html_url,
  };
  const labels = issue.labels
    .map((l) => (typeof l === "string" ? l : l.name))
    .filter(Boolean);
  const footer = [
    `[#${issue.number} on GitHub](${issue.html_url})`,
    ...(labels.length > 0 ? [`Labels: ${labels.map((l) => `\`${l}\``).join(" ")}`] : []),
  ].join(" · ");
  const { body, images } = await localizeImages(
    (issue.body ?? "").trim(),
    issue.body_html,
    imageDeps
  );
  return {
    title: issue.title,
    note: body ? `${body}\n\n---\n${footer}` : footer,
    images,
    source,
  };
}
