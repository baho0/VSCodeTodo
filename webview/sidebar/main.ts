import type {
  FromSidebar,
  SidebarState,
  ToSidebar,
  TodoView,
} from "../../src/messaging/protocol";
import type { Scope } from "../../src/model/types";
import { getVsCodeApi } from "../vscode-api";
import "../styles/sidebar.css";

const vscode = getVsCodeApi<FromSidebar>();
const app = document.getElementById("app") as HTMLDivElement;

let state: SidebarState | undefined;
let searchTerm = "";
let draggingId: string | undefined;
let listContainer: HTMLElement | undefined;

function post(message: FromSidebar): void {
  vscode.postMessage(message);
}

const SCOPE_LABELS: Record<Scope, string> = {
  workspace: "Workspace",
  global: "Global",
};

function render(): void {
  app.replaceChildren();
  if (!state) {
    return;
  }
  listContainer = document.createElement("div");
  app.append(
    renderTabs(state),
    renderAddRow(state),
    renderSearch(state),
    listContainer
  );
  renderList();
}

function renderTabs(s: SidebarState): HTMLElement {
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  for (const scope of ["workspace", "global"] as Scope[]) {
    const btn = document.createElement("button");
    btn.className = "tab";
    btn.textContent = SCOPE_LABELS[scope];
    btn.classList.toggle("active", s.scope === scope);
    if (!s.available[scope]) {
      btn.disabled = true;
      btn.title = "Open a folder to use workspace todos";
    }
    btn.addEventListener("click", () => post({ type: "switchScope", scope }));
    tabs.append(btn);
  }
  return tabs;
}

function renderAddRow(s: SidebarState): HTMLElement {
  const row = document.createElement("div");
  row.className = "add-row";

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Add a todo…";
  input.disabled = !s.available[s.scope];

  const submit = (): void => {
    const title = input.value.trim();
    if (title) {
      post({ type: "add", title });
      input.value = "";
    }
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      submit();
    }
  });

  const btn = document.createElement("button");
  btn.className = "add-btn";
  btn.textContent = "+";
  btn.title = "Add todo";
  btn.disabled = !s.available[s.scope];
  btn.addEventListener("click", submit);

  row.append(input, btn);
  return row;
}

function renderSearch(s: SidebarState): HTMLElement {
  const row = document.createElement("div");
  row.className = "search-row";

  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "Filter…";
  input.value = searchTerm;
  input.disabled = !s.available[s.scope];
  input.addEventListener("input", () => {
    searchTerm = input.value.trim().toLowerCase();
    renderList();
  });

  row.append(input);
  return row;
}

function visibleTodos(s: SidebarState): TodoView[] {
  if (!searchTerm) {
    return s.todos;
  }
  return s.todos.filter(
    (t) =>
      t.title.toLowerCase().includes(searchTerm) ||
      (t.issueNumber !== undefined && `#${t.issueNumber}`.includes(searchTerm))
  );
}

function renderList(): void {
  if (!listContainer || !state) {
    return;
  }
  listContainer.replaceChildren();

  if (!state.available[state.scope]) {
    listContainer.append(emptyState("Open a folder to keep workspace todos here."));
    return;
  }
  if (state.todos.length === 0) {
    listContainer.append(emptyState("No todos yet. Add one above."));
    return;
  }

  const todos = visibleTodos(state);
  if (todos.length === 0) {
    listContainer.append(emptyState("No todos match your filter."));
    return;
  }

  const list = document.createElement("ul");
  list.className = "todo-list";
  const reorderable = searchTerm === "";
  for (const todo of todos) {
    list.append(renderItem(todo, reorderable));
  }
  listContainer.append(list);
}

function renderItem(todo: TodoView, reorderable: boolean): HTMLElement {
  const li = document.createElement("li");
  li.className = "todo-item" + (todo.done ? " done" : "");

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = todo.done;
  checkbox.className = "check";
  checkbox.addEventListener("change", () => post({ type: "toggle", id: todo.id }));

  let thumb: HTMLImageElement | undefined;
  if (todo.thumb) {
    thumb = document.createElement("img");
    thumb.className = "thumb";
    thumb.src = todo.thumb;
    thumb.addEventListener("click", () => post({ type: "open", id: todo.id }));
  }

  let issue: HTMLElement | undefined;
  if (todo.issueNumber !== undefined) {
    issue = document.createElement("span");
    issue.className = "issue";
    issue.textContent = `#${todo.issueNumber}`;
    issue.title = "Open issue on GitHub";
    const url = todo.issueUrl;
    if (url) {
      issue.addEventListener("click", () => post({ type: "openUrl", url }));
    }
  }

  const title = document.createElement("span");
  title.className = "title";
  title.textContent = todo.title;
  title.title = "Open";
  title.addEventListener("click", () => post({ type: "open", id: todo.id }));

  const meta = document.createElement("span");
  meta.className = "meta";
  const badges: string[] = [];
  if (todo.imageCount > 0) {
    badges.push(`\u{1F4F7} ${todo.imageCount}`);
  }
  if (todo.scriptCount > 0) {
    badges.push(`\u{1F4C4} ${todo.scriptCount}`);
  }
  if (todo.subIssues) {
    badges.push(`\u2611 ${todo.subIssues.done}/${todo.subIssues.total}`);
  }
  if (todo.commentCount) {
    badges.push(`\u{1F4AC} ${todo.commentCount}`);
  }
  meta.textContent = badges.join("  ");

  const del = document.createElement("button");
  del.className = "delete";
  del.textContent = "✕";
  del.title = "Delete";
  del.addEventListener("click", () => post({ type: "delete", id: todo.id }));

  if (reorderable) {
    enableDrag(li, todo.id);
  }

  const children: HTMLElement[] = [checkbox];
  if (thumb) {
    children.push(thumb);
  }
  if (issue) {
    children.push(issue);
  }
  children.push(title, meta, del);
  li.append(...children);
  return li;
}

function enableDrag(li: HTMLElement, id: string): void {
  li.draggable = true;
  li.addEventListener("dragstart", (e) => {
    draggingId = id;
    e.dataTransfer?.setData("text/plain", id);
    li.classList.add("dragging");
  });
  li.addEventListener("dragend", () => {
    draggingId = undefined;
    li.classList.remove("dragging");
  });
  li.addEventListener("dragover", (e) => {
    e.preventDefault();
    li.classList.add("drag-over");
  });
  li.addEventListener("dragleave", () => li.classList.remove("drag-over"));
  li.addEventListener("drop", (e) => {
    e.preventDefault();
    li.classList.remove("drag-over");
    dropOn(id);
  });
}

function dropOn(targetId: string): void {
  if (!state || !draggingId || draggingId === targetId) {
    return;
  }
  const ids = state.todos.map((t) => t.id);
  const from = ids.indexOf(draggingId);
  if (from < 0) {
    return;
  }
  ids.splice(from, 1);
  const insertAt = ids.indexOf(targetId);
  ids.splice(insertAt < 0 ? ids.length : insertAt, 0, draggingId);
  post({ type: "reorder", orderedIds: ids });
}

function emptyState(text: string): HTMLElement {
  const div = document.createElement("div");
  div.className = "empty";
  div.textContent = text;
  return div;
}

window.addEventListener("message", (event: MessageEvent<ToSidebar>) => {
  const message = event.data;
  if (message.type === "state") {
    state = message.state;
    render();
  }
});

post({ type: "ready" });
