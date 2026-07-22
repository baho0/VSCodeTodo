import MarkdownIt from "markdown-it";
import type {
  EditorImage,
  EditorPatch,
  EditorTodo,
  FromEditor,
  ToEditor,
} from "../../src/messaging/editorProtocol";
import { getVsCodeApi } from "../vscode-api";
import "../styles/editor.css";

const vscode = getVsCodeApi<FromEditor>();
const app = document.getElementById("app") as HTMLDivElement;
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

let todo: EditorTodo | undefined;
let images: EditorImage[] = [];
let galleryEl: HTMLElement | undefined;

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
  app.append(renderHeader(todo), renderNote(todo), renderImages());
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
  textarea.placeholder = "Write a note in Markdown…";
  const pushNote = debounce(() => patch({ note: textarea.value }), 300);
  textarea.addEventListener("input", pushNote);

  const preview = document.createElement("div");
  preview.className = "note-preview markdown-body";
  preview.hidden = true;

  const showWrite = (): void => {
    editBtn.classList.add("active");
    previewBtn.classList.remove("active");
    textarea.hidden = false;
    preview.hidden = true;
  };
  const showPreview = (): void => {
    previewBtn.classList.add("active");
    editBtn.classList.remove("active");
    preview.innerHTML = md.render(textarea.value || "*Nothing to preview.*");
    textarea.hidden = true;
    preview.hidden = false;
  };
  editBtn.addEventListener("click", showWrite);
  previewBtn.addEventListener("click", showPreview);

  section.append(toolbar, textarea, preview);
  return section;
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
    render();
  } else if (message.type === "images") {
    images = message.images;
    updateGallery();
  }
});

send({ type: "ready" });
