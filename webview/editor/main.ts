import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/common";
import type {
  EditorImage,
  EditorPatch,
  EditorTodo,
  FromEditor,
  ToEditor,
} from "../../src/messaging/editorProtocol";
import type {
  IssueComment,
  IssueMirror,
  IssueThread,
  ScriptBlock,
} from "../../src/model/types";
import { getVsCodeApi } from "../vscode-api";
import "../styles/editor.css";

const vscode = getVsCodeApi<FromEditor>();
const app = document.getElementById("app") as HTMLDivElement;
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

// Highlight fenced code blocks inside notes with the same engine scripts use.
md.set({
  highlight: (str, lang) => {
    const inner =
      lang && hljs.getLanguage(lang)
        ? hljs.highlight(str, { language: lang, ignoreIllegals: true }).value
        : md.utils.escapeHtml(str);
    return `<pre class="hljs"><code>${inner}</code></pre>`;
  },
});

/** Matches a `{{script:<id>}}` reference embedded in a note. */
const SCRIPT_TAG = /\{\{script:([0-9a-fA-F-]+)\}\}/;
const SCRIPT_TAG_SPLIT = /(\{\{script:[0-9a-fA-F-]+\}\})/g;

// Rewrite `attachments/<name>` image sources to their webview URI so pasted
// images render inline in the note preview.
const defaultImageRenderer = md.renderer.rules.image;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const srcIndex = token.attrIndex("src");
  if (srcIndex >= 0 && token.attrs) {
    const resolved = resolveImageSrc(token.attrs[srcIndex][1]);
    if (resolved) {
      token.attrs[srcIndex][1] = resolved;
    }
  }
  return defaultImageRenderer
    ? defaultImageRenderer(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
};

function resolveImageSrc(src: string): string | undefined {
  const match = /(?:^|\/)attachments\/([^/?#]+)$/.exec(src);
  const name = match ? match[1] : src;
  return (
    images.find((img) => img.name === name)?.src ??
    issueImages.find((img) => img.name === name)?.src
  );
}

const LANGUAGES = [
  "plaintext",
  "bash",
  "javascript",
  "typescript",
  "python",
  "json",
  "yaml",
  "html",
  "css",
  "sql",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "csharp",
  "php",
  "ruby",
  "dockerfile",
  "powershell",
];

let todo: EditorTodo | undefined;
let images: EditorImage[] = [];
let scripts: ScriptBlock[] = [];
let issue: IssueMirror | undefined;
let issueImages: EditorImage[] = [];
let issueEl: HTMLElement | undefined;
let doneCheckbox: HTMLInputElement | undefined;
/** Unsent comment text per issue number; survives re-renders from syncs. */
const drafts = new Map<number, string>();
/** Issue numbers with a GitHub request in flight. */
const pendingIssues = new Set<number>();
/** Last error per issue number, shown under its composer. */
const issueErrors = new Map<number, string>();
/** Sub-issues whose comment box the user opened. */
const openComposers = new Set<number>();
let galleryEl: HTMLElement | undefined;
let scriptsEl: HTMLElement | undefined;
let noteTextarea: HTMLTextAreaElement | undefined;
let notePreview: HTMLDivElement | undefined;
/** Pending note image insertions keyed by correlation token → cursor offset. */
const pendingNoteInserts = new Map<string, number>();

function send(message: FromEditor): void {
  vscode.postMessage(message);
}

function patch(p: EditorPatch): void {
  send({ type: "patch", patch: p });
}

function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): T {
  let handle: ReturnType<typeof setTimeout> | undefined;
  return ((...args: never[]) => {
    if (handle) {
      clearTimeout(handle);
    }
    handle = setTimeout(() => fn(...args), ms);
  }) as T;
}

function render(): void {
  app.replaceChildren();
  if (!todo) {
    return;
  }
  issueEl = renderIssue();
  app.append(renderHeader(todo), renderNote(todo), issueEl, renderImages(), renderScripts());
}

/** Swaps in a freshly synced issue section without touching the note. */
function updateIssue(): void {
  // Keep the caret in a comment box the user is typing in.
  const active = document.activeElement;
  const focused =
    active instanceof HTMLTextAreaElement && active.dataset.issue
      ? { issue: active.dataset.issue, start: active.selectionStart, end: active.selectionEnd }
      : undefined;
  const next = renderIssue();
  issueEl?.replaceWith(next);
  issueEl = next;
  if (focused) {
    const box = next.querySelector<HTMLTextAreaElement>(
      `textarea[data-issue="${focused.issue}"]`
    );
    box?.focus();
    box?.setSelectionRange(focused.start, focused.end);
  }
}

function parentState(): "open" | "closed" {
  return issue?.state ?? "open";
}

function renderIssue(): HTMLElement {
  const section = document.createElement("section");
  section.className = "issue-section";
  const source = todo?.source;
  if (!source) {
    section.hidden = true;
    return section;
  }

  const head = document.createElement("div");
  head.className = "images-toolbar";
  const label = document.createElement("span");
  label.className = "section-label";
  label.textContent = "From GitHub";
  const link = document.createElement("a");
  link.className = "hint";
  link.href = source.url;
  link.textContent = `#${source.number} on GitHub \u2197`;
  const pill = document.createElement("span");
  pill.className = `state-pill ${parentState()}`;
  pill.textContent = parentState() === "open" ? "Open" : "Closed";
  const synced = document.createElement("span");
  synced.className = "hint toolbar-right";
  synced.textContent = issue?.syncedAt
    ? `synced ${formatDate(new Date(issue.syncedAt).toISOString())}`
    : "";
  head.append(label, pill, link, synced);
  section.append(head);

  if (issue && issue.subIssues.length > 0) {
    const closed = issue.subIssues.filter((s) => s.state === "closed").length;
    section.append(
      subheading("Sub-issues", `${closed} of ${issue.subIssues.length} closed`),
      ...issue.subIssues.map(renderSubIssue)
    );
  }
  const comments = issue?.comments ?? [];
  section.append(
    subheading("Comments", comments.length > 0 ? String(comments.length) : "none yet"),
    ...comments.map(renderComment),
    renderComposer(source.number, parentState(), "issue")
  );
  return section;
}

/**
 * Comment box with Comment and Close/Reopen buttons, like the one on GitHub.
 * With text in the box, closing or reopening posts the comment first.
 */
function renderComposer(number: number, state: "open" | "closed", noun: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "composer";
  const pending = pendingIssues.has(number);

  const input = document.createElement("textarea");
  input.className = "composer-input";
  input.dataset.issue = String(number);
  input.placeholder = `Comment on #${number} in Markdown… (Ctrl+Enter to send)`;
  input.value = drafts.get(number) ?? "";
  input.disabled = pending;

  const actions = document.createElement("div");
  actions.className = "composer-actions";
  const status = document.createElement("span");
  status.className = "hint composer-status";
  const error = issueErrors.get(number);
  status.textContent = pending ? "Sending to GitHub…" : (error ?? "");
  status.classList.toggle("error", !pending && !!error);

  const stateBtn = document.createElement("button");
  stateBtn.className = "ghost-btn";
  const commentBtn = document.createElement("button");
  commentBtn.className = "primary-btn";
  commentBtn.textContent = "Comment";

  const sync = (): void => {
    const hasText = input.value.trim().length > 0;
    const verb = state === "open" ? "Close" : "Reopen";
    stateBtn.textContent = hasText ? `${verb} with comment` : `${verb} ${noun}`;
    commentBtn.disabled = pending || !hasText;
    stateBtn.disabled = pending;
  };
  sync();

  input.addEventListener("input", () => {
    drafts.set(number, input.value);
    sync();
  });
  const startRequest = (): void => {
    pendingIssues.add(number);
    issueErrors.delete(number);
    updateIssue();
  };
  const submitComment = (): void => {
    const body = input.value.trim();
    if (!body || pendingIssues.has(number)) {
      return;
    }
    startRequest();
    send({ type: "issueComment", number, body });
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submitComment();
    }
  });
  commentBtn.addEventListener("click", submitComment);
  stateBtn.addEventListener("click", () => {
    if (pendingIssues.has(number)) {
      return;
    }
    const comment = input.value.trim() || undefined;
    startRequest();
    send({
      type: "issueState",
      number,
      state: state === "open" ? "closed" : "open",
      reason: state === "open" ? "completed" : undefined,
      comment,
    });
  });

  actions.append(status, stateBtn, commentBtn);
  box.append(input, actions);
  return box;
}

function subheading(text: string, detail: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "issue-subheading";
  const title = document.createElement("span");
  title.textContent = text;
  const count = document.createElement("span");
  count.className = "hint";
  count.textContent = detail;
  el.append(title, count);
  return el;
}

function renderSubIssue(sub: IssueThread): HTMLElement {
  const details = document.createElement("details");
  details.className = `sub-issue ${sub.state}`;
  details.open = sub.state === "open";

  const summary = document.createElement("summary");
  const dot = document.createElement("span");
  dot.className = `state-pill ${sub.state}`;
  dot.textContent = sub.state === "open" ? "Open" : "Closed";
  const number = document.createElement("span");
  number.className = "sub-number";
  number.textContent = `#${sub.number}`;
  const title = document.createElement("span");
  title.className = "sub-title";
  title.textContent = sub.title;
  const meta = document.createElement("span");
  meta.className = "hint";
  meta.textContent = sub.comments.length > 0 ? `\u{1F4AC} ${sub.comments.length}` : "";
  const open = document.createElement("a");
  open.className = "sub-link";
  open.href = sub.url;
  open.title = "Open on GitHub";
  open.textContent = "\u2197";
  summary.append(dot, number, title, meta, open);

  const body = document.createElement("div");
  body.className = "sub-body markdown-body";
  body.innerHTML = md.render(sub.body || "_No description._");

  details.append(summary, body);
  const list = document.createElement("div");
  list.className = "sub-comments";
  list.append(...sub.comments.map(renderComment));

  const showComposer =
    openComposers.has(sub.number) ||
    pendingIssues.has(sub.number) ||
    issueErrors.has(sub.number) ||
    !!drafts.get(sub.number);
  if (showComposer) {
    list.append(renderComposer(sub.number, sub.state, "sub-issue"));
  } else {
    const actions = document.createElement("div");
    actions.className = "sub-actions";
    const reply = document.createElement("button");
    reply.className = "ghost-btn";
    reply.textContent = "Comment";
    reply.addEventListener("click", () => {
      openComposers.add(sub.number);
      updateIssue();
      issueEl
        ?.querySelector<HTMLTextAreaElement>(`textarea[data-issue="${sub.number}"]`)
        ?.focus();
    });
    const toggle = document.createElement("button");
    toggle.className = "ghost-btn";
    toggle.textContent = sub.state === "open" ? "Close sub-issue" : "Reopen sub-issue";
    toggle.addEventListener("click", () => {
      pendingIssues.add(sub.number);
      issueErrors.delete(sub.number);
      updateIssue();
      send({
        type: "issueState",
        number: sub.number,
        state: sub.state === "open" ? "closed" : "open",
        reason: sub.state === "open" ? "completed" : undefined,
      });
    });
    actions.append(reply, toggle);
    list.append(actions);
  }
  details.append(list);
  return details;
}

function renderComment(comment: IssueComment): HTMLElement {
  const card = document.createElement("div");
  card.className = "comment";
  const head = document.createElement("div");
  head.className = "comment-head";
  const author = document.createElement("strong");
  author.textContent = `@${comment.author}`;
  const when = document.createElement("a");
  when.href = comment.url;
  when.textContent = formatDate(comment.createdAt);
  head.append(author, when);
  const body = document.createElement("div");
  body.className = "comment-body markdown-body";
  body.innerHTML = md.render(comment.body || "_No content._");
  card.append(head, body);
  return card;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const pushScripts = debounce(() => patch({ scripts }), 400);

/** Re-renders the note preview so embedded scripts reflect the latest edits. */
function refreshNoteScripts(): void {
  if (notePreview && !notePreview.hidden) {
    renderNotePreview();
  }
}

function highlight(code: string, language: string): string {
  if (language && language !== "plaintext" && hljs.getLanguage(language)) {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  }
  return hljs.highlightAuto(code).value;
}

function renderScripts(): HTMLElement {
  const section = document.createElement("section");
  section.className = "scripts-section";

  const toolbar = document.createElement("div");
  toolbar.className = "images-toolbar";
  const label = document.createElement("span");
  label.className = "section-label";
  label.textContent = "Scripts";
  const addBtn = document.createElement("button");
  addBtn.className = "ghost-btn";
  addBtn.textContent = "+ Add script";
  addBtn.addEventListener("click", () => {
    const script: ScriptBlock = {
      id: crypto.randomUUID(),
      title: "",
      language: "bash",
      code: "",
    };
    scripts.push(script);
    scriptsEl?.append(renderScriptBlock(script));
    pushScripts();
  });
  toolbar.append(label, addBtn);

  scriptsEl = document.createElement("div");
  scriptsEl.className = "scripts";
  for (const script of scripts) {
    scriptsEl.append(renderScriptBlock(script));
  }

  section.append(toolbar, scriptsEl);
  return section;
}

function renderScriptBlock(script: ScriptBlock, startInView = true): HTMLElement {
  const block = document.createElement("div");
  block.className = "script-block";

  const head = document.createElement("div");
  head.className = "script-head";

  const title = document.createElement("input");
  title.type = "text";
  title.className = "script-title";
  title.placeholder = "Untitled script";
  title.value = script.title;
  title.addEventListener("input", () => {
    script.title = title.value;
    pushScripts();
    refreshNoteScripts();
  });

  const lang = document.createElement("select");
  lang.className = "script-lang";
  for (const language of LANGUAGES) {
    const opt = document.createElement("option");
    opt.value = language;
    opt.textContent = language;
    lang.append(opt);
  }
  lang.value = LANGUAGES.includes(script.language) ? script.language : "plaintext";

  const writeBtn = document.createElement("button");
  writeBtn.className = "seg active";
  writeBtn.textContent = "Edit";
  const previewBtn = document.createElement("button");
  previewBtn.className = "seg";
  previewBtn.textContent = "View";

  const copyBtn = document.createElement("button");
  copyBtn.className = "icon-btn";
  copyBtn.textContent = "Copy";
  copyBtn.title = "Copy code";
  copyBtn.addEventListener("click", () => send({ type: "copyScript", code: script.code }));

  const removeBtn = document.createElement("button");
  removeBtn.className = "icon-btn danger";
  removeBtn.textContent = "✕";
  removeBtn.title = "Remove script";
  removeBtn.addEventListener("click", () => {
    scripts = scripts.filter((s) => s.id !== script.id);
    block.remove();
    pushScripts();
    refreshNoteScripts();
  });

  head.append(title, lang, writeBtn, previewBtn, copyBtn, removeBtn);

  const textarea = document.createElement("textarea");
  textarea.className = "script-code";
  textarea.value = script.code;
  textarea.placeholder = "Paste or write code…";
  textarea.spellcheck = false;
  textarea.addEventListener("input", () => {
    script.code = textarea.value;
    pushScripts();
    refreshNoteScripts();
  });

  const preview = document.createElement("pre");
  preview.className = "script-preview hljs";
  preview.hidden = true;
  const previewCode = document.createElement("code");
  preview.append(previewCode);

  const showWrite = (): void => {
    writeBtn.classList.add("active");
    previewBtn.classList.remove("active");
    textarea.hidden = false;
    preview.hidden = true;
  };
  const showPreview = (): void => {
    previewBtn.classList.add("active");
    writeBtn.classList.remove("active");
    previewCode.innerHTML = highlight(script.code, script.language);
    textarea.hidden = true;
    preview.hidden = false;
  };
  writeBtn.addEventListener("click", showWrite);
  previewBtn.addEventListener("click", showPreview);
  lang.addEventListener("change", () => {
    script.language = lang.value;
    pushScripts();
    if (!preview.hidden) {
      previewCode.innerHTML = highlight(script.code, script.language);
    }
    refreshNoteScripts();
  });

  block.append(head, textarea, preview);
  if (startInView && script.code.trim()) {
    showPreview();
  } else {
    showWrite();
  }
  return block;
}

function renderHeader(t: EditorTodo): HTMLElement {
  const header = document.createElement("header");
  header.className = "editor-header";

  const done = document.createElement("input");
  done.type = "checkbox";
  done.className = "done-check";
  done.checked = t.done;
  done.addEventListener("change", () => patch({ done: done.checked }));
  doneCheckbox = done;

  const title = document.createElement("input");
  title.type = "text";
  title.className = "title-input";
  title.value = t.title;
  title.placeholder = "Title";
  const pushTitle = debounce(() => patch({ title: title.value }), 300);
  title.addEventListener("input", pushTitle);

  header.append(done, title);
  return header;
}

function renderNote(t: EditorTodo): HTMLElement {
  const section = document.createElement("section");
  section.className = "note-section";

  const toolbar = document.createElement("div");
  toolbar.className = "note-toolbar";
  const editBtn = document.createElement("button");
  editBtn.textContent = "Write";
  editBtn.className = "seg active";
  const previewBtn = document.createElement("button");
  previewBtn.textContent = "Preview";
  previewBtn.className = "seg";

  const insertScriptBtn = document.createElement("button");
  insertScriptBtn.className = "ghost-btn toolbar-right";
  insertScriptBtn.textContent = "</> Insert script";
  insertScriptBtn.title = "Add a script block and embed it here";

  toolbar.append(editBtn, previewBtn, insertScriptBtn);

  const textarea = document.createElement("textarea");
  textarea.className = "note-input";
  textarea.value = t.note;
  textarea.placeholder = "Write a note in Markdown… (paste an image to embed it)";
  const pushNote = debounce(() => patch({ note: textarea.value }), 300);
  textarea.addEventListener("input", pushNote);
  noteTextarea = textarea;

  const preview = document.createElement("div");
  preview.className = "note-preview markdown-body";
  preview.hidden = true;
  notePreview = preview;

  const showWrite = (): void => {
    editBtn.classList.add("active");
    previewBtn.classList.remove("active");
    textarea.hidden = false;
    preview.hidden = true;
  };
  const showPreview = (): void => {
    previewBtn.classList.add("active");
    editBtn.classList.remove("active");
    renderNotePreview();
    textarea.hidden = true;
    preview.hidden = false;
  };
  editBtn.addEventListener("click", showWrite);
  previewBtn.addEventListener("click", showPreview);

  // Insert script: create a new (editable) script block and embed a reference
  // tag in the note at the caret. It renders inline whenever the note is previewed.
  insertScriptBtn.addEventListener("click", () => {
    const script: ScriptBlock = {
      id: crypto.randomUUID(),
      title: "",
      language: "bash",
      code: "",
    };
    scripts.push(script);
    scriptsEl?.append(renderScriptBlock(script, false));
    pushScripts();
    const pos = preview.hidden ? textarea.selectionStart : textarea.value.length;
    insertNoteSnippet(`{{script:${script.id}}}`, pos);
  });

  // Pasting or dropping an image into the note embeds it inline and attaches it.
  textarea.addEventListener("paste", (e) => {
    const file = firstImageFile(e.clipboardData?.items);
    if (!file) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    pasteImageIntoNote(file, textarea.selectionStart);
  });
  textarea.addEventListener("drop", (e) => {
    const files = e.dataTransfer?.files;
    const imageFiles = files
      ? Array.from(files).filter((f) => f.type.startsWith("image/"))
      : [];
    if (imageFiles.length === 0) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const pos = textarea.selectionStart ?? textarea.value.length;
    for (const file of imageFiles) {
      pasteImageIntoNote(file, pos);
    }
  });

  section.append(toolbar, textarea, preview);
  // Open in preview by default when there is something to show.
  if (t.note.trim()) {
    showPreview();
  } else {
    showWrite();
  }
  return section;
}

function renderNotePreview(): void {
  if (!notePreview || !noteTextarea) {
    return;
  }
  const text = noteTextarea.value;
  notePreview.replaceChildren();
  if (!text.trim()) {
    notePreview.innerHTML = md.render("*Nothing to preview.*");
    return;
  }
  // Split the note around `{{script:<id>}}` tags and render each part: markdown
  // for text, an inline highlighted block for each referenced script.
  for (const part of text.split(SCRIPT_TAG_SPLIT)) {
    if (!part) {
      continue;
    }
    const match = SCRIPT_TAG.exec(part);
    if (match) {
      const script = scripts.find((s) => s.id === match[1]);
      if (script) {
        notePreview.append(renderInlineScript(script));
      }
      continue;
    }
    const holder = document.createElement("div");
    holder.innerHTML = md.render(part);
    while (holder.firstChild) {
      notePreview.append(holder.firstChild);
    }
  }
}

/** Read-only highlighted script block used inline inside the note preview. */
function renderInlineScript(script: ScriptBlock): HTMLElement {
  const block = document.createElement("div");
  block.className = "script-block inline-script";

  const head = document.createElement("div");
  head.className = "script-head";
  const title = document.createElement("span");
  title.className = "inline-script-title";
  title.textContent = script.title || "script";
  const lang = document.createElement("span");
  lang.className = "inline-script-lang";
  lang.textContent = script.language;
  const copyBtn = document.createElement("button");
  copyBtn.className = "icon-btn";
  copyBtn.textContent = "Copy";
  copyBtn.title = "Copy code";
  copyBtn.addEventListener("click", () => send({ type: "copyScript", code: script.code }));
  head.append(title, lang, copyBtn);

  const pre = document.createElement("pre");
  pre.className = "script-preview hljs";
  const code = document.createElement("code");
  code.innerHTML = highlight(script.code, script.language);
  pre.append(code);

  block.append(head, pre);
  return block;
}

function firstImageFile(items?: DataTransferItemList): File | undefined {
  if (!items) {
    return undefined;
  }
  for (const item of Array.from(items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        return file;
      }
    }
  }
  return undefined;
}

function pasteImageIntoNote(file: File, pos: number): void {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== "string") {
      return;
    }
    const token = crypto.randomUUID();
    pendingNoteInserts.set(token, pos);
    send({ type: "addImage", dataUrl: reader.result, token });
  };
  reader.readAsDataURL(file);
}

/** Inserts text into the note at `pos` (own line) and syncs state + preview. */
function insertNoteSnippet(snippet: string, pos: number): void {
  if (!noteTextarea) {
    return;
  }
  const value = noteTextarea.value;
  const at = Math.min(Math.max(pos, 0), value.length);
  const lead = at > 0 && value[at - 1] !== "\n" ? "\n" : "";
  const full = `${lead}${snippet}\n`;
  noteTextarea.value = value.slice(0, at) + full + value.slice(at);
  const caret = at + full.length;
  noteTextarea.setSelectionRange(caret, caret);
  if (todo) {
    todo.note = noteTextarea.value;
  }
  patch({ note: noteTextarea.value });
  if (notePreview && !notePreview.hidden) {
    renderNotePreview();
  }
}

function insertNoteImage(name: string, pos: number): void {
  insertNoteSnippet(`![](attachments/${name})`, pos);
}

function renderImages(): HTMLElement {
  const section = document.createElement("section");
  section.className = "images-section";

  const toolbar = document.createElement("div");
  toolbar.className = "images-toolbar";
  const label = document.createElement("span");
  label.className = "section-label";
  label.textContent = "Images";
  const addBtn = document.createElement("button");
  addBtn.className = "ghost-btn";
  addBtn.textContent = "+ Add image";
  addBtn.addEventListener("click", () => send({ type: "pickImage" }));
  const hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = "or paste / drop images anywhere";
  toolbar.append(label, addBtn, hint);

  galleryEl = document.createElement("div");
  galleryEl.className = "gallery";
  updateGallery();

  section.append(toolbar, galleryEl);
  return section;
}

function updateGallery(): void {
  if (!galleryEl) {
    return;
  }
  galleryEl.replaceChildren();
  if (images.length === 0) {
    galleryEl.classList.add("empty");
    return;
  }
  galleryEl.classList.remove("empty");
  for (const image of images) {
    const figure = document.createElement("figure");
    figure.className = "thumb";

    const img = document.createElement("img");
    img.src = image.src;
    img.alt = image.name;
    img.title = "Open image";
    img.addEventListener("click", () => send({ type: "openImage", name: image.name }));

    const remove = document.createElement("button");
    remove.className = "thumb-remove";
    remove.textContent = "✕";
    remove.title = "Remove";
    remove.addEventListener("click", () => send({ type: "removeImage", name: image.name }));

    figure.append(img, remove);
    galleryEl.append(figure);
  }
}

function sendImageFile(file: File): void {
  if (!file.type.startsWith("image/")) {
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string") {
      send({ type: "addImage", dataUrl: reader.result });
    }
  };
  reader.readAsDataURL(file);
}

// Paste and drop capture images from anywhere in the editor.
document.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) {
    return;
  }
  for (const item of Array.from(items)) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) {
        sendImageFile(file);
      }
    }
  }
});

document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (!files) {
    return;
  }
  for (const file of Array.from(files)) {
    sendImageFile(file);
  }
});

window.addEventListener("message", (event: MessageEvent<ToEditor>) => {
  const message = event.data;
  if (message.type === "load") {
    todo = message.todo;
    images = message.todo.images;
    scripts = message.todo.scripts;
    issue = message.todo.issue;
    issueImages = message.todo.issueImages ?? [];
    render();
  } else if (message.type === "issue") {
    issue = message.issue;
    issueImages = message.issueImages;
    if (todo) {
      todo.issue = message.issue;
    }
    updateIssue();
  } else if (message.type === "done") {
    if (todo) {
      todo.done = message.done;
    }
    if (doneCheckbox) {
      doneCheckbox.checked = message.done;
    }
  } else if (message.type === "issueActionResult") {
    pendingIssues.delete(message.number);
    if (message.ok || message.commentPosted) {
      drafts.delete(message.number);
      openComposers.delete(message.number);
    }
    if (message.ok) {
      issueErrors.delete(message.number);
    } else {
      issueErrors.set(message.number, message.error ?? "Something went wrong.");
    }
    updateIssue();
  } else if (message.type === "images") {
    images = message.images;
    updateGallery();
  } else if (message.type === "imageAdded") {
    images = message.images;
    updateGallery();
    const token = message.token;
    if (token !== undefined && pendingNoteInserts.has(token)) {
      const pos = pendingNoteInserts.get(token)!;
      pendingNoteInserts.delete(token);
      insertNoteImage(message.image.name, pos);
    }
  }
});

send({ type: "ready" });
