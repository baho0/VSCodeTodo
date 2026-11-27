/**
 * Finds images referenced in an issue body (GitHub `<img>` tags and Markdown
 * `![alt](url)`), downloads them and rewrites the body to point at local
 * attachments (`![alt](attachments/<name>)`), the same form pasted images use.
 */

export interface ImageRef {
  /** Exact text in the body to replace. */
  match: string;
  url: string;
  alt: string;
}

const IMG_TAG = /<img\b[^>]*>/gi;
const MD_IMAGE = /!\[([^\]]*)\]\(\s*<?(https?:\/\/[^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const GITHUB_HOST = /^https:\/\/([\w-]+\.)*(github\.com|githubusercontent\.com)\//i;

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : undefined;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Remote image references, in body order. */
export function findImageRefs(body: string): ImageRef[] {
  const refs: Array<ImageRef & { index: number }> = [];
  for (const m of body.matchAll(IMG_TAG)) {
    const url = attr(m[0], "src");
    if (url && /^https?:\/\//i.test(url)) {
      refs.push({ match: m[0], url, alt: attr(m[0], "alt") ?? "", index: m.index ?? 0 });
    }
  }
  for (const m of body.matchAll(MD_IMAGE)) {
    refs.push({ match: m[0], url: m[2], alt: m[1], index: m.index ?? 0 });
  }
  return refs
    .sort((a, b) => a.index - b.index)
    .map(({ match, url, alt }) => ({ match, url, alt }));
}

/** True when the body still has images hosted on GitHub that could be fetched. */
export function hasRemoteGitHubImages(body: string): boolean {
  return findImageRefs(body).some((ref) => GITHUB_HOST.test(ref.url));
}

/**
 * Maps asset UUIDs to the pre-signed URLs GitHub puts in `body_html`, so
 * private attachments can be fetched without browser cookies.
 */
export function signedUrlsByAsset(bodyHtml: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of bodyHtml?.match(IMG_TAG) ?? []) {
    const src = attr(tag, "src");
    const id = src?.match(UUID)?.[0].toLowerCase();
    if (src && id && !map.has(id)) {
      map.set(id, src);
    }
  }
  return map;
}

/** Stable cache key for a remote image: its asset UUID when it has one. */
export function imageKey(url: string): string {
  return url.match(UUID)?.[0].toLowerCase() ?? url;
}

export interface LocalizeDeps {
  /** Downloads one image; returns undefined on failure. */
  download(url: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined>;
  /** Stores bytes as an attachment; returns its file name. */
  save(bytes: Uint8Array, ext: string): Promise<string | undefined>;
  /** Optional sink for per-image failures. */
  onError?(url: string, err: unknown): void;
  /**
   * Already-downloaded images (key from `imageKey` → attachment name). Hits
   * are reused instead of downloaded again; new downloads are added to it.
   */
  cache?: Map<string, string>;
}

export interface LocalizeResult {
  body: string;
  /** Newly stored attachment names, in body order. */
  images: string[];
  /** Every image key this body now points at locally (cached or new). */
  usedKeys: string[];
}

/**
 * Downloads every remote image in `body` and rewrites it to a local
 * attachment. Images that cannot be fetched stay remote, but `<img>` tags are
 * turned into Markdown so the preview (which has raw HTML disabled) can still
 * show public ones.
 */
export async function localizeImages(
  body: string,
  bodyHtml: string | undefined,
  deps: LocalizeDeps
): Promise<LocalizeResult> {
  const signed = signedUrlsByAsset(bodyHtml);
  const byUrl = new Map<string, string | undefined>();
  const images: string[] = [];
  const usedKeys = new Set<string>();
  let result = body;

  for (const ref of findImageRefs(body)) {
    if (!byUrl.has(ref.url)) {
      const key = imageKey(ref.url);
      let local = deps.cache?.get(key);
      if (!local) {
        local = await fetchOne(ref.url, signed, deps, images);
        if (local) {
          deps.cache?.set(key, local);
        }
      }
      if (local) {
        usedKeys.add(key);
      }
      byUrl.set(ref.url, local);
    }
    const local = byUrl.get(ref.url);
    const alt = ref.alt.replace(/[[\]\r\n]/g, " ").trim();
    const replacement = local ? `![${alt}](attachments/${local})` : `![${alt}](${ref.url})`;
    result = result.replace(ref.match, () => replacement);
  }
  return { body: result, images, usedKeys: [...usedKeys] };
}

async function fetchOne(
  url: string,
  signed: Map<string, string>,
  deps: LocalizeDeps,
  images: string[]
): Promise<string | undefined> {
  const id = url.match(UUID)?.[0].toLowerCase();
  const candidates = [id ? signed.get(id) : undefined, url].filter(
    (u): u is string => !!u
  );
  for (const candidate of candidates) {
    try {
      const image = await deps.download(candidate);
      if (!image) {
        continue;
      }
      const name = await deps.save(image.bytes, extensionFor(image.contentType));
      if (name) {
        images.push(name);
        return name;
      }
    } catch (err) {
      deps.onError?.(candidate, err);
    }
  }
  return undefined;
}

function extensionFor(contentType: string): string {
  const sub = contentType.split("/")[1]?.toLowerCase() ?? "";
  switch (sub) {
    case "jpeg":
    case "pjpeg":
      return "jpg";
    case "svg+xml":
      return "svg";
    case "x-icon":
    case "vnd.microsoft.icon":
      return "ico";
    default:
      return /^[a-z0-9]+$/.test(sub) ? sub : "png";
  }
}
