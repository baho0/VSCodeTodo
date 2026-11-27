import * as vscode from "vscode";
import { execFile } from "child_process";

const API = "https://api.github.com";
const MAX_PAGES = 10;

export interface RepoRef {
  owner: string;
  name: string;
}

export function repoSlug(repo: RepoRef): string {
  return `${repo.owner}/${repo.name}`;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: "open" | "closed";
  labels: Array<{ name: string } | string>;
  /** Present only when the "issue" is actually a pull request. */
  pull_request?: unknown;
}

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }

  /** Errors that may go away after signing in to GitHub. */
  get needsAuth(): boolean {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}

/** Parses "owner/repo" from common GitHub remote URL shapes. */
export function parseGitHubRemote(url: string): RepoRef | undefined {
  const match = url
    .trim()
    .match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match ? { owner: match[1], name: match[2] } : undefined;
}

export function parseRepoSlug(slug: string): RepoRef | undefined {
  const match = slug.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
  return match ? { owner: match[1], name: match[2] } : undefined;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 5000 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout.trim())
    );
  });
}

/** Finds the GitHub repo for a folder: `origin` first, then any other remote. */
export async function detectGitHubRepo(folder: vscode.Uri): Promise<RepoRef | undefined> {
  if (folder.scheme !== "file") {
    return undefined;
  }
  const cwd = folder.fsPath;
  let remotes: string[];
  try {
    remotes = (await git(cwd, ["remote"])).split(/\s+/).filter(Boolean);
  } catch {
    return undefined; // Not a git repository or git missing.
  }
  remotes.sort((a, b) => (a === "origin" ? -1 : b === "origin" ? 1 : 0));
  for (const remote of remotes) {
    try {
      const repo = parseGitHubRemote(await git(cwd, ["remote", "get-url", remote]));
      if (repo) {
        return repo;
      }
    } catch {
      // Try the next remote.
    }
  }
  return undefined;
}

/**
 * Returns a GitHub session. With `interactive` the user may be asked to sign
 * in; otherwise only an existing session is returned (or undefined).
 */
export async function getGitHubSession(
  interactive: boolean
): Promise<vscode.AuthenticationSession | undefined> {
  try {
    return await vscode.authentication.getSession(
      "github",
      ["repo"],
      interactive ? { createIfNone: true } : { silent: true }
    );
  } catch {
    return undefined; // User cancelled the sign-in.
  }
}

export class GitHubClient {
  constructor(private readonly token?: string) {}

  private async request(url: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "vscodetodo",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch(url, { headers });
    if (!res.ok) {
      let detail = res.statusText;
      try {
        detail = ((await res.json()) as { message?: string }).message ?? detail;
      } catch {
        // Keep the status text.
      }
      throw new GitHubError(`GitHub API ${res.status}: ${detail}`, res.status);
    }
    return res;
  }

  /** All open issues (pull requests excluded), following pagination. */
  async listOpenIssues(
    repo: RepoRef,
    options: { assignee?: string; labels?: string[] } = {}
  ): Promise<GitHubIssue[]> {
    const params = new URLSearchParams({ state: "open", per_page: "100" });
    if (options.assignee) {
      params.set("assignee", options.assignee);
    }
    if (options.labels && options.labels.length > 0) {
      params.set("labels", options.labels.join(","));
    }
    let url: string | undefined =
      `${API}/repos/${repo.owner}/${repo.name}/issues?${params}`;
    const issues: GitHubIssue[] = [];
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const res = await this.request(url);
      issues.push(...((await res.json()) as GitHubIssue[]));
      url = nextLink(res.headers.get("link"));
    }
    return issues.filter((issue) => !issue.pull_request);
  }

  async getIssue(repo: RepoRef, number: number): Promise<GitHubIssue> {
    const res = await this.request(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}`
    );
    return (await res.json()) as GitHubIssue;
  }
}

function nextLink(header: string | null): string | undefined {
  return header?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}
