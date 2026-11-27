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
  /** Rendered body; requested so private image URLs come back pre-signed. */
  body_html?: string;
  html_url: string;
  state: "open" | "closed";
  labels: Array<{ name: string } | string>;
  user?: { login: string } | null;
  updated_at: string;
  /** Number of comments. */
  comments: number;
  /** Present on parents: how many sub-issues exist and are closed. */
  sub_issues_summary?: { total: number; completed: number };
  /** Present on sub-issues: API URL of the parent issue. */
  parent_issue_url?: string | null;
  /** Present only when the "issue" is actually a pull request. */
  pull_request?: unknown;
}

export interface GitHubComment {
  id: number;
  body: string | null;
  body_html?: string;
  html_url: string;
  created_at: string;
  user?: { login: string } | null;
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

  private async request(
    url: string,
    init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.full+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "vscodetodo",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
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
    const issues = await this.paginate<GitHubIssue>(
      `${API}/repos/${repo.owner}/${repo.name}/issues?${params}`
    );
    return issues.filter((issue) => !issue.pull_request);
  }

  /** All comments of an issue, oldest first. */
  listComments(repo: RepoRef, number: number): Promise<GitHubComment[]> {
    return this.paginate<GitHubComment>(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}/comments?per_page=100`
    );
  }

  /** Direct sub-issues of an issue, in their GitHub order. */
  listSubIssues(repo: RepoRef, number: number): Promise<GitHubIssue[]> {
    return this.paginate<GitHubIssue>(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}/sub_issues?per_page=100`
    );
  }

  /** Posts a new comment on an issue and returns it. */
  async createComment(repo: RepoRef, number: number, body: string): Promise<GitHubComment> {
    const res = await this.request(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}/comments`,
      { method: "POST", body: { body } }
    );
    return (await res.json()) as GitHubComment;
  }

  /** Closes (as completed / not planned) or reopens an issue. */
  async setIssueState(
    repo: RepoRef,
    number: number,
    state: "open" | "closed",
    reason?: "completed" | "not_planned"
  ): Promise<GitHubIssue> {
    const body: Record<string, string> = { state };
    if (state === "closed") {
      body.state_reason = reason ?? "completed";
    }
    const res = await this.request(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}`,
      { method: "PATCH", body }
    );
    return (await res.json()) as GitHubIssue;
  }

  private async paginate<T>(firstUrl: string): Promise<T[]> {
    const items: T[] = [];
    let url: string | undefined = firstUrl;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const res = await this.request(url);
      items.push(...((await res.json()) as T[]));
      url = nextLink(res.headers.get("link"));
    }
    return items;
  }

  async getIssue(repo: RepoRef, number: number): Promise<GitHubIssue> {
    const res = await this.request(
      `${API}/repos/${repo.owner}/${repo.name}/issues/${number}`
    );
    return (await res.json()) as GitHubIssue;
  }
}

/** Parses the issue number from an API issue URL if it belongs to `repo`. */
export function issueNumberInRepo(
  apiUrl: string | null | undefined,
  repo: RepoRef
): number | undefined {
  const m = apiUrl?.match(/\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/);
  if (!m || `${m[1]}/${m[2]}`.toLowerCase() !== repoSlug(repo).toLowerCase()) {
    return undefined;
  }
  return Number(m[3]);
}

export interface DownloadedImage {
  bytes: Uint8Array;
  contentType: string;
}

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

/**
 * Recognizes links to a file stored in a repository, which only the Contents
 * API serves for private repos:
 * - https://github.com/<owner>/<repo>/blob/<ref>/<path>?raw=true
 * - https://github.com/<owner>/<repo>/raw/<ref>/<path>
 * - https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>
 * `ref` is taken as a single path segment (a SHA, tag or simple branch name).
 */
function repoFileRef(
  url: URL
): { owner: string; repo: string; ref: string; path: string } | undefined {
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (url.hostname === "github.com" && parts.length >= 5 && /^(blob|raw)$/.test(parts[2])) {
    const [owner, repo, , ref, ...path] = parts;
    return { owner, repo, ref, path: path.join("/") };
  }
  if (url.hostname === "raw.githubusercontent.com" && parts.length >= 4) {
    const [owner, repo, ref, ...path] = parts;
    return { owner, repo, ref, path: path.join("/") };
  }
  return undefined;
}

async function downloadRepoFile(
  file: { owner: string; repo: string; ref: string; path: string },
  token: string
): Promise<DownloadedImage | undefined> {
  const ext = file.path.split(".").pop()?.toLowerCase() ?? "";
  const contentType = IMAGE_TYPES[ext];
  if (!contentType) {
    return undefined;
  }
  const encodedPath = file.path.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(
    `${API}/repos/${file.owner}/${file.repo}/contents/${encodedPath}?ref=${encodeURIComponent(file.ref)}`,
    {
      headers: {
        Accept: "application/vnd.github.raw",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "vscodetodo",
      },
    }
  );
  if (!res.ok) {
    return undefined;
  }
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
    return undefined;
  }
  return { bytes: new Uint8Array(buffer), contentType };
}

/**
 * Downloads an image. Requests to github.com (e.g. `user-attachments` URLs of
 * private repos) carry the token; the redirect target (a pre-signed storage
 * URL) is fetched without it, as it must not receive the token.
 */
export async function downloadImage(
  url: string,
  token?: string
): Promise<DownloadedImage | undefined> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  if (target.protocol !== "https:") {
    return undefined;
  }
  const repoFile = token ? repoFileRef(target) : undefined;
  if (repoFile && token) {
    const file = await downloadRepoFile(repoFile, token);
    if (file) {
      return file;
    }
    // Fall through: public files also download directly.
  }
  let res: Response;
  if (target.hostname === "github.com" && token) {
    res = await fetch(target, {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "vscodetodo" },
      redirect: "manual",
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      res = await fetch(new URL(location, target), {
        headers: { "User-Agent": "vscodetodo" },
      });
    }
  } else {
    res = await fetch(target, { headers: { "User-Agent": "vscodetodo" } });
  }
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!res.ok || !contentType.startsWith("image/")) {
    return undefined;
  }
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
    return undefined;
  }
  return { bytes: new Uint8Array(buffer), contentType };
}

function nextLink(header: string | null): string | undefined {
  return header?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}
