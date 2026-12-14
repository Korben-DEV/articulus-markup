"use strict";

const engine = "http://127.0.0.1:17664";
const statusError = "Запустите локальное приложение через Launch Markup.cmd.";

function editorSender(sender) {
  const url = new URL(sender.url || "about:blank");
  return url.origin === "https://articulus.elibrary.ru" &&
    /^\/(?:Unit\/Unit|Project\/Titul)\/\d+\/?$/i.test(url.pathname) &&
    sender.frameId === 0 && sender.id === chrome.runtime.id;
}

async function engineStatus() {
  try {
    const response = await fetch(engine + "/health", { signal: AbortSignal.timeout(5000), redirect: "error" });
    const result = await response.json();
    if (!response.ok || result.app !== "articulus-markup-qwen") throw new Error(statusError);
    return result;
  } catch {
    throw new Error(statusError);
  }
}

function markupReport(projectId, report) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("articulus-markup-reports", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("markup");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("markup", report ? "readwrite" : "readonly");
      const store = transaction.objectStore("markup");
      const request = report ? store.put(report, projectId) : store.get(projectId);
      transaction.oncomplete = () => {
        db.close();
        resolve(report ? null : request.result ?? null);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const issueRequest = message?.type === "journal-autopilot/issue";
  const pagesRequest = message?.type === "journal-autopilot/open-pages";
  const readReport = message?.type === "journal-autopilot/read-markup-report";
  const writeReport = message?.type === "journal-autopilot/save-markup-report";
  const page = new URL(sender.url || "about:blank");
  const filesView = sender.id === chrome.runtime.id && sender.frameId === 0 &&
    page.origin === "https://articulus.elibrary.ru" && /^\/Serial\/(?:Files|Pages)\/\d+\/?$/i.test(page.pathname);
  if (!editorSender(sender) && !((issueRequest || pagesRequest || readReport || writeReport) && filesView)) return;
  if (readReport || writeReport) {
    const projectId = /\/(\d+)\/?$/u.exec(page.pathname)[1];
    const report = writeReport ? message.report : null;
    if (writeReport && (typeof report?.text !== "string" || typeof report?.name !== "string" ||
        !report.name.startsWith(`Articulus-${projectId}-`) || /[\\/:]/u.test(report.name))) {
      reply({ error: "Недопустимый отчёт разметки." });
      return;
    }
    markupReport(projectId, report).then(record => reply({ report: record }),
      () => reply({ error: "Не удалось открыть локальное хранилище отчётов." }));
    return true;
  }
  if (pagesRequest && Number.isInteger(sender.tab?.id)) {
    const projectId = /\/(\d+)\/?$/u.exec(page.pathname)[1];
    const url = new URL(`/Serial/Pages/${projectId}`, page.origin).href;
    chrome.tabs.get(sender.tab.id)
      .then(tab => chrome.tabs.create({ url, openerTabId: tab.id, windowId: tab.windowId, active: tab.active }))
      .then(() => reply({ opened: true }), () => reply({ opened: false }));
    return true;
  }
  if (issueRequest) {
    fetch(chrome.runtime.getURL("issue.json"))
      .then(response => {
        if (!response.ok) throw new Error("Пакет выпуска отсутствует");
        return response.json();
      })
      .then(issue => reply({ issue }), error => reply({ error: error.message }));
    return true;
  }
  if (message?.type === "journal-autopilot/model-status") {
    engineStatus().then(status => reply({ status }), error => reply({ error: error.message }));
    return true;
  }
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "journal-autopilot/qwen" || !editorSender(port.sender)) return;
  const controller = new AbortController();
  let started = false;
  let connected = true;
  port.onDisconnect.addListener(() => {
    connected = false;
    controller.abort();
  });
  port.onMessage.addListener(message => {
    if (message?.type !== "analyze" || started) return;
    started = true;
    relayAnalysis(port, message, controller.signal)
      .catch(error => { if (connected) port.postMessage({ type: "error", error: error.message }); });
  });
});

async function relayAnalysis(port, message, abort) {
  let response;
  try {
    response = await fetch(engine + "/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Markup-Autopilot": "1" },
      body: JSON.stringify({ model: message.model, evidence: message.evidence }),
      redirect: "error",
      signal: AbortSignal.any([abort, AbortSignal.timeout(165_000)]),
    });
  } catch {
    throw new Error(statusError);
  }
  if (!response.ok) {
    const issue = await response.json().catch(() => ({}));
    throw new Error(issue.error || `Локальное приложение ответило HTTP ${response.status}.`);
  }
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      port.postMessage(event);
      if (event.type === "result" || event.type === "error") return;
    }
  }
  throw new Error("Локальное приложение прервало обработку статьи.");
}
importScripts("word-bridge.js");
