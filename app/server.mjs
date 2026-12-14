import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { convertWord, listWordDocuments, takeWordSelection, openConvertedPdf } from "./word-pdf.mjs";
import { analyzeEvidence, defaultModel, ollamaInfo } from "./ollama.mjs";

const manifest = JSON.parse(await readFile(new URL("../extension/manifest.json", import.meta.url)));
const id = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32)
  .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
const origin = `chrome-extension://${id}`;
const host = "127.0.0.1:17664";
const base = `http://${host}`;
const identity = "articulus-markup-qwen";
const ui = await readFile(new URL("./index.html", import.meta.url));
let active = false;
const lastWordDirectory = new Map();

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

async function readRequest(request) {
  const parts = [];
  let bytes = 0;
  for await (const part of request) {
    bytes += part.length;
    if (bytes > 52_000) throw new Error("Слишком большой фрагмент для разметки.");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

async function handle(request, response) {
  const requestOrigin = request.headers.origin;
  const fromExtension = requestOrigin === origin;
  if (request.headers.host !== host || (requestOrigin && !fromExtension && requestOrigin !== base)) {
    json(response, 403, { error: "Локальный доступ разрешён только приложению и его расширению." });
    return;
  }
  if (fromExtension) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Markup-Autopilot");
    response.setHeader("Access-Control-Allow-Private-Network", "true");
    response.setHeader("Vary", "Origin");
  }
  const pathname = new URL(request.url, base).pathname;
  if (request.method === "OPTIONS" && fromExtension && ["/health", "/analyze", "/word/browse", "/word/convert", "/word/file"].includes(pathname)) {
    response.writeHead(204).end();
    return;
  }
  if (request.method === "GET" && pathname === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    response.end(ui);
    return;
  }
  if (request.method === "GET" && pathname === "/health") {
    json(response, 200, { app: identity, appVersion: manifest.version, defaultModel, wordPdf: process.platform === "win32", ...(await ollamaInfo()) });
    return;
  }
  if (request.method !== "POST" || !["/analyze", "/word/browse", "/word/convert", "/word/file"].includes(pathname)) {
    json(response, 404, { error: "Неизвестная команда." });
    return;
  }
  if (!fromExtension || request.headers["x-markup-autopilot"] !== "1" ||
      !request.headers["content-type"]?.startsWith("application/json")) {
    json(response, 403, { error: "Команда разметки доступна только расширению Markup." });
    return;
  }

  const controller = new AbortController();
  response.once("close", () => {
    if (!response.writableEnded) controller.abort();
  });
  let payload;
  try { payload = await readRequest(request); }
  catch { json(response, 400, { error: "Не удалось прочитать данные запроса." }); return; }
  if (pathname === "/word/file") {
    let exported;
    try { exported = await openConvertedPdf(payload?.job, payload?.index); }
    catch (error) { json(response, 409, { error: error.message }); return; }
    if (!exported) { json(response, 404, { error: "Подготовленный PDF недоступен. Его можно выбрать в сохранённой папке." }); return; }
    response.writeHead(200, {
      "Content-Type": "application/pdf", "Content-Length": exported.size, "Cache-Control": "no-store",
    });
    await pipeline(exported.stream, response);
    return;
  }
  if (pathname === "/word/browse") {
    if (!payload || Array.isArray(payload) || typeof payload !== "object" ||
        Object.keys(payload).some(key => key !== "projectId" && key !== "folder") ||
        (payload.projectId !== undefined && (typeof payload.projectId !== "string" || !/^\d{1,12}$/u.test(payload.projectId)))) {
      json(response, 400, { error: "Не удалось определить папку документов Word." });
      return;
    }
    try {
      json(response, 200, await listWordDocuments(payload.folder, wordStartDirectory(payload.projectId)));
    } catch (error) {
      json(response, 400, { error: error.message });
    }
    return;
  }
  if (pathname === "/word/convert") {
    if (!payload || Array.isArray(payload) || typeof payload !== "object" ||
        Object.keys(payload).some(key => !["projectId", "listing", "indices"].includes(key)) ||
        typeof payload.projectId !== "string" || !/^\d{1,12}$/u.test(payload.projectId) ||
        typeof payload.listing !== "string" || !/^[0-9a-f]{40}$/u.test(payload.listing)) {
      json(response, 400, { error: "Выберите документы в обновлённом окне Chrome. Если кнопка открывает старый диалог, перезагрузите расширение." });
      return;
    }
    try {
      const selection = takeWordSelection(payload.listing, payload.indices);
      lastWordDirectory.set(payload.projectId, selection.directory);
      await handleWordConversion(response, controller.signal, selection.paths);
    } catch (error) {
      json(response, 400, { error: error.message });
    }
    return;
  }
  if (active) { json(response, 409, { error: "Qwen уже обрабатывает другую статью. Повторите после её завершения." }); return; }
  active = true;
  response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const emit = object => {
    if (!response.destroyed) response.write(JSON.stringify(object) + "\n");
  };
  emit({ type: "working" });
  const ticker = setInterval(() => emit({ type: "working" }), 6500);
  try {
    const models = await ollamaInfo(controller.signal);
    if (!models.available) throw new Error("Ollama не отвечает на 127.0.0.1:11434.");
    if (!models.models.includes(payload?.model)) throw new Error("Выбранная локальная модель Qwen недоступна.");
    const result = await analyzeEvidence(payload.evidence, payload.model, controller.signal);
    emit({ type: "result", ...result });
  } catch (error) {
    if (error.name === "TimeoutError") emit({ type: "error", error: "Qwen не ответила за 150 секунд." });
    else if (!controller.signal.aborted) emit({ type: "error", error: error.message });
  } finally {
    active = false;
    clearInterval(ticker);
    response.end();
  }
}

function wordStartDirectory(projectId) {
  const previous = lastWordDirectory.get(projectId);
  if (previous && existsSync(previous)) return previous;
  const downloads = join(homedir(), "Downloads");
  return existsSync(downloads) ? downloads : homedir();
}

async function handleWordConversion(response, signal, paths) {
  response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const emit = event => {
    if (!response.destroyed) response.write(JSON.stringify(event) + "\n");
  };
  emit({ type: "working" });
  const ticker = setInterval(() => emit({ type: "working" }), 6500);
  try {
    const result = await convertWord(emit, signal, paths);
    emit({ type: "result", ...result });
  } catch (error) {
    if (!signal.aborted) emit({ type: "error", error: error.message });
  } finally {
    clearInterval(ticker);
    response.end();
  }
}

function openWindow() {
  if (process.platform !== "win32") return;
  const shell = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", base], { detached: true, stdio: "ignore", windowsHide: true });
  shell.on("error", () => console.log(base));
  shell.unref();
}

function startOllama() {
  if (process.platform !== "win32") return;
  const path = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "Programs", "Ollama", "ollama.exe");
  const service = spawn(existsSync(path) ? path : "ollama.exe", ["serve"], {
    detached: true, stdio: "ignore", windowsHide: true,
    env: { ...process.env, OLLAMA_HOST: "127.0.0.1:11434" },
  });
  service.on("error", () => console.log("Запустите установленную Ollama."));
  service.unref();
}

const server = createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) json(response, 500, { error: "Ошибка локального приложения." });
    else response.end();
  });
});
server.on("error", async error => {
  if (error.code === "EADDRINUSE") {
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
      const current = await response.json();
      if (current.app === identity) {
        if (process.platform === "win32" && (!current.wordPdf || current.appVersion !== manifest.version)) {
          console.log("На порту 17664 открыта прежняя версия Articulus Markup. Закройте её окно запуска и запустите это приложение.");
          process.exitCode = 1;
          return;
        }
        if (process.argv.includes("--open")) openWindow();
        return;
      }
    } catch { /* An unrelated process occupies the port. */ }
  }
  console.log(`Не удалось запустить локальное приложение (${error.code || error.message}).`);
  process.exitCode = 1;
});
server.listen(17664, "127.0.0.1", async () => {
  console.log(`Articulus Markup — Qwen: ${base}`);
  if (process.argv.includes("--open")) openWindow();
  if (!(await ollamaInfo()).available && process.argv.includes("--open")) startOllama();
});

