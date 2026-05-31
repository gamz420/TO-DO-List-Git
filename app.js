const STORAGE_KEY = "todo.tasks.v1";
const DB_NAME = "todo_files_db";
const DB_VERSION = 1;
const FILE_STORE = "files";

/** -------------------- helpers -------------------- */

function uid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  // fallback
  return (
    "id-" + Math.random().toString(16).slice(2) + "-" + Date.now().toString(16)
  );
}

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** -------------------- IndexedDB -------------------- */

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILE_STORE)) {
        db.createObjectStore(FILE_STORE, { keyPath: "id" });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPutFile(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILE_STORE, "readwrite");
    tx.objectStore(FILE_STORE).put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetFile(fileId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILE_STORE, "readonly");
    const req = tx.objectStore(FILE_STORE).get(fileId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDeleteFile(fileId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FILE_STORE, "readwrite");
    tx.objectStore(FILE_STORE).delete(fileId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

/** -------------------- app state -------------------- */

let state = {
  filter: "all", // all | active | done
  tasks: loadTasks(),
  editingId: null,
  pendingFileTaskId: null,
};

function loadTasks() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    // минимальная нормализация
    return parsed.map((t) => ({
      id: String(t.id || uid()),
      title: String(t.title || "").slice(0, 120),
      note: String(t.note || ""),
      done: Boolean(t.done),
      createdAt: Number(t.createdAt || Date.now()),
      attachments: Array.isArray(t.attachments) ? t.attachments : [],
    }));
  } catch {
    return [];
  }
}

function saveTasks() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.tasks));
}

/** -------------------- DOM -------------------- */

const els = {
  addForm: document.getElementById("addForm"),
  newTitle: document.getElementById("newTitle"),
  list: document.getElementById("list"),
  stats: document.getElementById("stats"),
  clearDone: document.getElementById("clearDone"),

  modal: document.getElementById("modal"),
  editForm: document.getElementById("editForm"),
  editTitle: document.getElementById("editTitle"),
  editNote: document.getElementById("editNote"),

  filePicker: document.getElementById("filePicker"),
};

document.querySelectorAll(".chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.filter = btn.dataset.filter || "all";
    document
      .querySelectorAll(".chip")
      .forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    render();
  });
});

/** -------------------- CRUD -------------------- */

function addTask(title) {
  const task = {
    id: uid(),
    title: title.trim(),
    note: "",
    done: false,
    createdAt: Date.now(),
    attachments: [], // [{id, name, type, size, lastModified}]
  };
  state.tasks.unshift(task);
  saveTasks();
  render();
}

function toggleTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  t.done = !t.done;
  saveTasks();
  render();
}

function openEdit(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;

  state.editingId = id;
  els.editTitle.value = t.title;
  els.editNote.value = t.note || "";
  openModal();
}

function applyEdit(id, { title, note }) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  t.title = title.trim();
  t.note = (note || "").trim();
  saveTasks();
  render();
}

async function deleteTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;

  // удаляем файлы из indexedDB
  for (const a of t.attachments) {
    try {
      await idbDeleteFile(a.id);
    } catch {}
  }

  state.tasks = state.tasks.filter((x) => x.id !== id);
  saveTasks();
  render();
}

async function clearDone() {
  const doneTasks = state.tasks.filter((t) => t.done);
  for (const t of doneTasks) {
    for (const a of t.attachments) {
      try {
        await idbDeleteFile(a.id);
      } catch {}
    }
  }
  state.tasks = state.tasks.filter((t) => !t.done);
  saveTasks();
  render();
}

/** -------------------- attachments -------------------- */

function pickFileForTask(taskId) {
  state.pendingFileTaskId = taskId;
  els.filePicker.value = "";
  els.filePicker.click();
}

els.filePicker.addEventListener("change", async () => {
  const file = els.filePicker.files?.[0];
  const taskId = state.pendingFileTaskId;
  state.pendingFileTaskId = null;

  if (!file || !taskId) return;

  const t = state.tasks.find((x) => x.id === taskId);
  if (!t) return;

  const attachmentId = uid();

  // пишем blob в indexedDB
  await idbPutFile({
    id: attachmentId,
    blob: file,
  });

  // метаданные в задачу (localStorage)
  t.attachments.unshift({
    id: attachmentId,
    name: file.name,
    type: file.type || "application/octet-stream",
    size: file.size,
    lastModified: file.lastModified,
  });

  saveTasks();
  render();
});

async function removeAttachment(taskId, attachmentId) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t) return;

  t.attachments = t.attachments.filter((a) => a.id !== attachmentId);
  saveTasks();

  try {
    await idbDeleteFile(attachmentId);
  } catch {}

  render();
}

async function downloadAttachment(attachment) {
  const rec = await idbGetFile(attachment.id);
  if (!rec?.blob) {
    alert("Файл не найден (возможно, удалён).");
    return;
  }
  const url = URL.createObjectURL(rec.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.name || "file";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** -------------------- modal -------------------- */

function openModal() {
  els.modal.classList.add("is-open");
  els.modal.setAttribute("aria-hidden", "false");
  setTimeout(() => els.editTitle.focus(), 0);
}

function closeModal() {
  els.modal.classList.remove("is-open");
  els.modal.setAttribute("aria-hidden", "true");
  state.editingId = null;
}

els.modal.addEventListener("click", (e) => {
  const target = e.target;
  if (target?.dataset?.close === "true") closeModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && els.modal.classList.contains("is-open"))
    closeModal();
});

/** -------------------- events -------------------- */

els.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const title = els.newTitle.value.trim();
  if (!title) return;
  addTask(title);
  els.newTitle.value = "";
  els.newTitle.focus();
});

els.editForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const id = state.editingId;
  if (!id) return;
  const title = els.editTitle.value.trim();
  if (!title) return;
  applyEdit(id, { title, note: els.editNote.value });
  closeModal();
});

els.clearDone.addEventListener("click", clearDone);

// Делегирование кликов по списку
els.list.addEventListener("click", async (e) => {
  const btn = e.target.closest("button, a, input");
  if (!btn) return;

  const li = e.target.closest("li[data-id]");
  const taskId = li?.dataset?.id;
  if (!taskId) return;

  if (btn.matches('input[type="checkbox"][data-action="toggle"]')) {
    toggleTask(taskId);
    return;
  }

  const action = btn.dataset.action;

  if (action === "edit") openEdit(taskId);
  if (action === "delete") deleteTask(taskId);
  if (action === "attach") pickFileForTask(taskId);

  if (action === "remove-attachment") {
    const attachmentId = btn.dataset.attachmentId;
    if (attachmentId) removeAttachment(taskId, attachmentId);
  }

  if (btn.matches('a[data-action="download-attachment"]')) {
    e.preventDefault();
    const attachmentId = btn.dataset.attachmentId;
    const t = state.tasks.find((x) => x.id === taskId);
    const a = t?.attachments?.find((x) => x.id === attachmentId);
    if (a) downloadAttachment(a);
  }
});

/** -------------------- render -------------------- */

function getFilteredTasks() {
  if (state.filter === "active") return state.tasks.filter((t) => !t.done);
  if (state.filter === "done") return state.tasks.filter((t) => t.done);
  return state.tasks;
}

function renderStats() {
  const total = state.tasks.length;
  const done = state.tasks.filter((t) => t.done).length;
  const active = total - done;
  els.stats.textContent = `Всего: ${total} • Активные: ${active} • Готовые: ${done}`;
}

function taskTemplate(t) {
  const titleClass = t.done ? "title is-done" : "title";

  const noteHtml = t.note ? `<p class="note">${escapeHtml(t.note)}</p>` : "";

  const attachmentsHtml = (t.attachments || []).length
    ? `<div class="attachments">
        ${t.attachments
          .map(
            (a) => `
          <span class="attachment">
            <span class="attachment__name">
              <a href="#" data-action="download-attachment" data-attachment-id="${a.id}">
                ${escapeHtml(a.name)}
              </a>
              <span class="muted">(${formatBytes(a.size)})</span>
            </span>
            <button class="iconBtn" type="button" data-action="remove-attachment" data-attachment-id="${a.id}" aria-label="Удалить файл">
              🗑
            </button>
          </span>
        `,
          )
          .join("")}
      </div>`
    : `<div class="muted">Файлы не прикреплены</div>`;

  return `
    <li class="item" data-id="${t.id}">
      <div class="item__top">
        <input class="check" type="checkbox" data-action="toggle" ${t.done ? "checked" : ""} aria-label="Готово" />
        <div class="${titleClass}">${escapeHtml(t.title)}</div>
        <div class="actions">
          <button class="btn" type="button" data-action="attach">Файл</button>
          <button class="btn" type="button" data-action="edit">Редакт.</button>
          <button class="btn danger" type="button" data-action="delete">Удалить</button>
        </div>
      </div>

      <div class="meta">
        ${noteHtml}
        ${attachmentsHtml}
      </div>
    </li>
  `;
}

function render() {
  renderStats();
  const tasks = getFilteredTasks();

  if (tasks.length === 0) {
    els.list.innerHTML = `<li class="muted">Здесь пока пусто. Добавь первую задачу 👇</li>`;
    return;
  }

  els.list.innerHTML = tasks.map(taskTemplate).join("");
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// старт
render();
