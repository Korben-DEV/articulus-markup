"use strict";

(() => {
  const pickers = new Map();
  const pickerPage = chrome.runtime.getURL("word-picker.html");

  function allowed(sender) {
    if (editorSender(sender)) return true;
    const url = new URL(sender.url || "about:blank");
    return sender.frameId === 0 && sender.id === chrome.runtime.id &&
      url.origin === "https://articulus.elibrary.ru" && /^\/Serial\/(?:Files|Pages)\/\d+\/?$/iu.test(url.pathname);
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name === "journal-autopilot/word-picker") {
      attachPicker(port);
      return;
    }
    if (port.name !== "journal-autopilot/word" || !allowed(port.sender)) return;
    const controller = new AbortController();
    let started = false;
    port.onDisconnect.addListener(() => controller.abort());
    port.onMessage.addListener(message => {
      if (started || !["convert", "pdf"].includes(message?.type)) return;
      started = true;
      const task = message.type === "convert" ? streamConversion(port, message, controller.signal)
        : streamPdf(port, message, controller.signal);
      task.catch(error => {
        if (!controller.signal.aborted) port.postMessage({ type: "error", error: error.message });
      });
    });
  });

  async function request(path, payload, signal) {
    let response;
    try {
      response = await fetch(engine + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Markup-Autopilot": "1" },
        body: JSON.stringify(payload),
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(statusError);
    }
    if (response.ok) return response;
    const payloadError = await response.json().catch(() => ({}));
    if ((path === "/word/convert" || path === "/word/browse") && response.status === 404) {
      throw new Error("Запущена прежняя версия локального приложения. Закройте её и снова запустите Launch Markup.cmd.");
    }
    throw new Error(payloadError.error || `Локальное приложение ответило HTTP ${response.status}.`);
  }

  async function chooseInChrome(projectId, signal) {
    if (signal.aborted) return null;
    const token = crypto.randomUUID();
    let settle;
    const selection = new Promise(resolve => { settle = resolve; });
    const picker = { projectId, signal, settle, windowId: null, listing: null };
    pickers.set(token, picker);
    function close() { settle(null); }
    function removed(id) { if (picker.windowId === id) close(); }
    signal.addEventListener("abort", close, { once: true });
    chrome.windows.onRemoved.addListener(removed);
    try {
      const window = await chrome.windows.create({
        url: pickerPage + "?id=" + encodeURIComponent(token), type: "popup",
        focused: true, width: 650, height: 660,
      });
      if (!Number.isInteger(window?.id)) throw new Error("Chrome не открыл окно выбора документов.");
      picker.windowId = window.id;
      return await selection;
    } finally {
      pickers.delete(token);
      signal.removeEventListener("abort", close);
      chrome.windows.onRemoved.removeListener(removed);
      if (picker.windowId !== null) await chrome.windows.remove(picker.windowId).catch(() => {});
    }
  }

  function attachPicker(port) {
    const sender = new URL(port.sender?.url || "about:blank");
    if (port.sender?.id !== chrome.runtime.id || sender.href.split("?")[0] !== pickerPage) return;
    const picker = pickers.get(sender.searchParams.get("id"));
    if (!picker || (picker.windowId !== null && port.sender.tab?.windowId !== picker.windowId)) return;
    let connected = true;
    let requestId = 0;
    port.onDisconnect.addListener(() => {
      connected = false;
      picker.settle(null);
    });
    port.onMessage.addListener(async message => {
      if (message?.type === "cancel") {
        picker.settle(null);
        return;
      }
      if (message?.type === "selected") {
        if (picker.listing === message.listing && Array.isArray(message.indices) && message.indices.length) {
          picker.settle({ listing: message.listing, indices: message.indices });
        }
        return;
      }
      if (message?.type !== "browse") return;
      const current = ++requestId;
      try {
        const response = await request("/word/browse",
          { projectId: picker.projectId, folder: message.folder }, picker.signal);
        const listing = await response.json();
        if (!connected || current !== requestId) return;
        picker.listing = listing.listing;
        port.postMessage({ type: "listing", ...listing });
      } catch (error) {
        if (connected && current === requestId) port.postMessage({ type: "browse-error", error: error.message });
      }
    });
  }

  async function streamConversion(port, { projectId }, signal) {
    const match = /\/(\d{1,12})\/?$/u.exec(new URL(port.sender.url).pathname);
    if (!match || (projectId !== undefined && projectId !== match[1])) {
      throw new Error("Не удалось определить выпуск Articulus.");
    }
    port.postMessage({ type: "choosing" });
    const selection = await chooseInChrome(match[1], signal);
    if (!selection || signal.aborted) {
      if (!signal.aborted) port.postMessage({ type: "result", cancelled: true, files: [], folders: [], errors: [] });
      return;
    }
    const response = await request("/word/convert", { projectId: match[1], ...selection }, signal);
    let pending = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        port.postMessage(event);
        if (event.type === "result" || event.type === "error") return;
      }
    }
    throw new Error("Локальное приложение прервало конвертацию.");
  }

  async function streamPdf(port, { job, index }, signal) {
    if (typeof job !== "string" || !/^[0-9a-f]{40}$/u.test(job) || !Number.isSafeInteger(index) || index < 0) {
      throw new Error("Неверная ссылка на локальный PDF.");
    }
    const response = await request("/word/file", { job, index },
      AbortSignal.any([signal, AbortSignal.timeout(120000)]));
    for await (const chunk of response.body) {
      for (let start = 0; start < chunk.length; start += 32768) {
        const part = chunk.subarray(start, start + 32768);
        port.postMessage({ type: "chunk", data: btoa(String.fromCharCode(...part)) });
      }
    }
    port.postMessage({ type: "result" });
  }
})();
