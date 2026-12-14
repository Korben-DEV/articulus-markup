"use strict";

const folder = document.getElementById("folder");
const up = document.getElementById("up");
const status = document.getElementById("status");
const folders = document.getElementById("folders");
const documents = document.getElementById("documents");
const count = document.getElementById("count");
const all = document.getElementById("all");
const confirm = document.getElementById("confirm");

let current = null;
const selected = new Set();
const picker = chrome.runtime.connect({ name: "journal-autopilot/word-picker" });

function updateSelection() {
  count.textContent = `Выбрано ${selected.size}`;
  all.checked = selected.size > 0 && selected.size === current?.files.length;
  all.indeterminate = selected.size > 0 && selected.size < current?.files.length;
  all.disabled = !current?.files.length;
  confirm.disabled = !current || selected.size === 0;
}

function browse(path) {
  current = null;
  selected.clear();
  folders.replaceChildren();
  documents.replaceChildren();
  up.disabled = true;
  status.textContent = "Открываю папку…";
  updateSelection();
  picker.postMessage({ type: "browse", folder: path });
}

picker.onMessage.addListener(result => {
  if (result.type === "browse-error") {
    status.textContent = result.error;
    return;
  }
  if (result.type !== "listing") return;
  current = result;
  folder.value = result.directory;
  up.disabled = !result.parent;
  status.textContent = result.files.length ? "" : "В этой папке нет файлов DOC и DOCX.";
  for (const directory of result.folders) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = directory.name;
    button.addEventListener("click", () => browse(directory.path));
    folders.append(button);
  }
  for (const file of result.files) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = String(file.index);
    input.addEventListener("change", () => {
      if (input.checked) selected.add(file.index);
      else selected.delete(file.index);
      updateSelection();
    });
    const label = document.createElement("label");
    label.append(input, document.createTextNode(file.name));
    documents.append(label);
  }
  updateSelection();
});

picker.onDisconnect.addListener(() => {
  status.textContent = "Окно выбора больше не связано с Articulus. Откройте его кнопкой «Выбрать DOC/DOCX».";
  confirm.disabled = true;
  all.disabled = true;
});

document.getElementById("navigation").addEventListener("submit", event => {
  event.preventDefault();
  browse(folder.value.trim());
});
up.addEventListener("click", () => { if (current?.parent) browse(current.parent); });
all.addEventListener("change", () => {
  selected.clear();
  for (const input of documents.querySelectorAll("input")) {
    input.checked = all.checked;
    if (all.checked) selected.add(Number(input.value));
  }
  updateSelection();
});
confirm.addEventListener("click", () => {
  if (!current || !selected.size) return;
  confirm.disabled = true;
  picker.postMessage({ type: "selected", listing: current.listing, indices: [...selected] });
});
document.getElementById("cancel").addEventListener("click", () => picker.postMessage({ type: "cancel" }));
browse();
