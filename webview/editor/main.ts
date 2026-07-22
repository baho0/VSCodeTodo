import MarkdownIt from "markdown-it";
import type {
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

function patch(p: EditorPatch): void {
  vscode.postMessage({ type: "patch", patch: p });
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
  app.append(renderHeader(todo), renderNote(todo));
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

window.addEventListener("message", (event: MessageEvent<ToEditor>) => {
  const message = event.data;
  if (message.type === "load") {
    todo = message.todo;
    render();
  }
});

vscode.postMessage({ type: "ready" });
