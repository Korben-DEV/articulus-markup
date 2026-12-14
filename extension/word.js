"use strict";

(() => {
  function request(message, signal, onEvent = () => {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const port = chrome.runtime.connect({ name: "journal-autopilot/word" });
      let finished = false;
      const keepalive = setInterval(() => {
        if (!finished) port.postMessage({ type: "ping" });
      }, 9000);
      function abort() { finish(signal.reason); }
      function finish(error, result) {
        if (finished) return;
        finished = true;
        clearInterval(keepalive);
        signal?.removeEventListener("abort", abort);
        port.disconnect();
        if (error) reject(error); else resolve(result);
      }
      signal?.addEventListener("abort", abort, { once: true });
      port.onMessage.addListener(event => {
        if (event.type === "error") finish(new Error(event.error));
        else if (event.type === "result") finish(null, event);
        else onEvent(event);
      });
      port.onDisconnect.addListener(() => finish(new Error(
        chrome.runtime.lastError?.message || "Связь с локальным конвертером прервалась.")));
      port.postMessage(message);
    });
  }

  async function load(job, file, signal) {
    const parts = [];
    let size = 0;
    await request({ type: "pdf", job, index: file.index }, signal, event => {
      if (event.type !== "chunk") return;
      const bytes = Uint8Array.from(atob(event.data), character => character.charCodeAt(0));
      parts.push(bytes);
      size += bytes.length;
    });
    if (size !== file.size) throw new Error(`Локальный PDF «${file.name}» прочитан не полностью.`);
    return new File(parts, file.name, { type: "application/pdf" });
  }

  async function convert(signal, progress) {
    const result = await request({ type: "convert" }, signal, event => {
      if (event.type === "choosing") progress("Выберите документы Word в открывшемся окне Chrome.");
      else if (event.type === "progress") progress(`Документ ${event.index} из ${event.total}: ${event.name}`);
    });
    return { ...result, files: result.files.map(file => ({
      name: file.name,
      load: signal => load(result.job, file, signal),
    })) };
  }

  window.MarkupWord = Object.freeze({ convert });
})();
