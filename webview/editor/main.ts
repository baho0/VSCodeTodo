import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/common";
import type {
  EditorImage,
  EditorPatch,
  EditorTodo,
  FromEditor,
  ToEditor,
} from "../../src/messaging/editorProtocol";
import type { ScriptBlock } from "../../src/model/types";
import { getVsCodeApi } from "../vscode-api";
import "../styles/editor.css";

const vscode = getVsCodeApi<FromEditor>();
const app = document.getElementById("app") as HTMLDivElement;
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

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
  return images.find((img) => img.name === name)?.src;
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
  app.append(renderHeader(todo), renderNote(todo), renderImages(), renderScripts());
}

const pushScripts = debounce(() => patch({ scripts }), 400);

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

function renderScriptBlock(script: ScriptBlock): HTMLElement {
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
  });

  block.append(head, textarea, preview);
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
  toolbar.append(editBtn, previewBtn);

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
  return section;
}

function renderNotePreview(): void {
  if (notePreview && noteTextarea) {
    notePreview.innerHTML = md.render(noteTextarea.value || "*Nothing to preview.*");
  }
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

function insertNoteImage(name: string, pos: number): void {
  if (!noteTextarea) {
    return;
  }
  const value = noteTextarea.value;
  const at = Math.min(Math.max(pos, 0), value.length);
  const lead = at > 0 && value[at - 1] !== "\n" ? "\n" : "";
  const snippet = `${lead}![](attachments/${name})\n`;
  noteTextarea.value = value.slice(0, at) + snippet + value.slice(at);
  const caret = at + snippet.length;
  noteTextarea.setSelectionRange(caret, caret);
  if (todo) {
    todo.note = noteTextarea.value;
  }
  patch({ note: noteTextarea.value });
  if (notePreview && !notePreview.hidden) {
    renderNotePreview();
  }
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
    render();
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
