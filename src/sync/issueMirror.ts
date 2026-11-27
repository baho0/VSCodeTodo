import { IssueComment, IssueMirror, IssueThread } from "../model/types";
import {
  GitHubClient,
  GitHubComment,
  GitHubIssue,
  RepoRef,
} from "../integrations/github";
import { localizeImages, LocalizeDeps } from "./issueImages";

/**
 * Change marker for an issue's discussion. GitHub bumps a parent's
 * `updated_at` for its own comments, but not for activity on its sub-issues,
 * so open children (which are in the same listing) are folded in too.
 */
export function issueFingerprint(issue: GitHubIssue, openChildren: GitHubIssue[]): string {
  const summary = issue.sub_issues_summary;
  const children = openChildren
    .map((c) => `${c.number}:${c.updated_at}`)
    .sort()
    .join(",");
  return [
    issue.updated_at,
    issue.comments,
    summary ? `${summary.completed}/${summary.total}` : "-",
    children,
  ].join("|");
}

/**
 * Fetches comments and sub-issues (with their comments) of `issue` and
 * downloads every image they reference. Images already downloaded for the
 * previous mirror are reused. Returns the new mirror plus attachment files the
 * previous mirror used that are no longer needed. If fetching fails midway,
 * images downloaded by this call are passed to `discard` before rethrowing.
 */
export async function buildIssueMirror(
  client: GitHubClient,
  repo: RepoRef,
  issue: GitHubIssue,
  fingerprint: string,
  previous: IssueMirror | undefined,
  images: LocalizeDeps,
  discard: (names: string[]) => Promise<void>
): Promise<{ mirror: IssueMirror; staleAssets: string[] }> {
  const cache = new Map(Object.entries(previous?.assets ?? {}));
  const before = new Set(cache.values());
  try {
    return await build();
  } catch (err) {
    await discard([...cache.values()].filter((n) => !before.has(n)));
    throw err;
  }

  async function build(): Promise<{ mirror: IssueMirror; staleAssets: string[] }> {
    const used = new Set<string>();
    const deps: LocalizeDeps = { ...images, cache };

    const localize = async (body: string | null, html: string | undefined) => {
      const result = await localizeImages((body ?? "").trim(), html, deps);
      result.usedKeys.forEach((k) => used.add(k));
      return result.body;
    };

    const toComments = async (list: GitHubComment[]): Promise<IssueComment[]> => {
      const out: IssueComment[] = [];
      for (const c of list) {
        out.push({
          id: c.id,
          author: c.user?.login ?? "ghost",
          createdAt: c.created_at,
          url: c.html_url,
          body: await localize(c.body, c.body_html),
        });
      }
      return out;
    };

    const comments =
      issue.comments > 0 ? await toComments(await client.listComments(repo, issue.number)) : [];

    const subIssues: IssueThread[] = [];
    if ((issue.sub_issues_summary?.total ?? 0) > 0) {
      for (const sub of await client.listSubIssues(repo, issue.number)) {
        subIssues.push({
          number: sub.number,
          title: sub.title,
          state: sub.state,
          url: sub.html_url,
          author: sub.user?.login ?? "ghost",
          body: await localize(sub.body, sub.body_html),
          comments:
            sub.comments > 0
              ? await toComments(await client.listComments(repo, sub.number))
              : [],
        });
      }
    }

    const assets: Record<string, string> = {};
    for (const key of used) {
      const name = cache.get(key);
      if (name) {
        assets[key] = name;
      }
    }
    const kept = new Set(Object.values(assets));
    const staleAssets = Object.values(previous?.assets ?? {}).filter((n) => !kept.has(n));

    return {
      mirror: {
        state: issue.state,
        comments,
        subIssues,
        fingerprint,
        syncedAt: Date.now(),
        assets,
      },
      staleAssets,
    };
  }
}
