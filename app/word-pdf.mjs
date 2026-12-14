import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdtemp, readdir, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../tools/word-to-pdf.ps1", import.meta.url));
const jobs = new Map();
const listings = new Map();
const listingTtl = 30 * 60 * 1000;
const ttl = 8 * 60 * 60 * 1000;
let active = false;
let shell;

function locatePowerShell() {
  const local = process.env.LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles;
  const candidates = [
    ...(process.env.PATH || "").split(delimiter).filter(Boolean).map(folder => join(folder.replace(/^"|"$/g, ""), "pwsh.exe")),
    programFiles && join(programFiles, "PowerShell", "7", "pwsh.exe"),
    local && join(local, "Microsoft", "WindowsApps", "pwsh.exe"),
  ];
  const found = candidates.find(file => file && isAbsolute(file) && existsSync(file));
  if (found) return found;
  try {
    const installed = execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      '$p=Get-AppxPackage -Name OpenAI.CodexPrimaryRuntime | Select-Object -First 1; if ($p) { Join-Path $p.InstallLocation "dependencies\\native\\powershell\\pwsh.exe" }',
    ], { encoding: "utf8", windowsHide: true, timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (installed && existsSync(installed)) return installed;
  } catch {
    // The local launcher may be used independently of Codex.
  }
  throw new Error("Для конвертации нужны Microsoft Word и PowerShell 7 (pwsh.exe).");
}

export function pruneWordJobs() {
  const earliest = Date.now() - ttl;
  for (const [id, job] of jobs) if (job.at < earliest) jobs.delete(id);
}

const localFolder = /^[a-z]:[\\/]/iu;
const sortNames = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

function pruneListings() {
  const oldest = Date.now() - listingTtl;
  for (const [id, listing] of listings) if (listing.at < oldest) listings.delete(id);
}

export async function listWordDocuments(folder, initialDirectory) {
  const candidate = folder ?? initialDirectory ?? join(homedir(), "Downloads");
  if (typeof candidate !== "string" || !localFolder.test(candidate) || candidate.includes("\0")) {
    throw new Error("Укажите полный путь к локальной папке Windows.");
  }
  let directory;
  let entries;
  try {
    directory = await realpath(candidate);
    if (!localFolder.test(directory) || !(await stat(directory)).isDirectory()) throw new Error();
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    throw new Error("Папка не найдена или недоступна.");
  }
  const names = entries.filter(entry => entry.isFile() && !entry.name.startsWith("~$") &&
    /\.(?:docx|doc)$/iu.test(entry.name)).map(entry => entry.name).sort(sortNames.compare);
  const folders = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(sortNames.compare);
  pruneListings();
  const listing = randomBytes(20).toString("hex");
  listings.set(listing, { at: Date.now(), directory, names });
  const parent = dirname(directory);
  return { listing, directory, parent: parent === directory ? null : parent,
    folders: folders.map(name => ({ name, path: join(directory, name) })),
    files: names.map((name, index) => ({ index, name })) };
}

export function takeWordSelection(listing, indices) {
  pruneListings();
  const source = listings.get(listing);
  if (!source || !Array.isArray(indices) || !indices.length || indices.length > source.names.length ||
      new Set(indices).size !== indices.length ||
      indices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= source.names.length)) {
    throw new Error("Выберите документы Word из открытого списка файлов.");
  }
  listings.delete(listing);
  return { directory: source.directory, paths: indices.map(index => join(source.directory, source.names[index])) };
}

export async function convertWord(emit, signal, paths) {
  if (process.platform !== "win32") throw new Error("Преобразование через Microsoft Word доступно в Windows.");
  if (active) throw new Error("Уже открыта другая операция преобразования Word.");
  active = true;
  let directory;
  let cancelFile;
  let cancelSignal;
  let selectionFile;
  const stop = () => {
    if (cancelFile) cancelSignal ??= writeFile(cancelFile, "").catch(() => {});
  };
  try {
    shell ??= locatePowerShell();
    directory = await mkdtemp(join(tmpdir(), "articulus-word-"));
    cancelFile = join(directory, "cancel");
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) { stop(); return { cancelled: true, files: [], errors: [], folders: [] }; }

    selectionFile = join(directory, "selected.json");
    await writeFile(selectionFile, JSON.stringify(paths), { flag: "wx" });
    const args = ["-NoLogo", "-NoProfile", "-STA", "-File", script,
      "-JobDirectory", directory, "-SelectionJson", selectionFile];
    const child = spawn(shell, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let outcome;
    let failure;
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    createInterface({ input: child.stdout }).on("line", line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "done") outcome = event;
      else if (event.type === "error") failure = event.error;
      else if (event.type === "progress") emit(event);
    });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (failure || code !== 0 || !outcome) {
      throw new Error(failure || stderr.trim().slice(0, 360) || "Microsoft Word не закончил преобразование.");
    }

    pruneWordJobs();
    const results = [];
    const errors = [];
    for (const item of outcome.results ?? []) {
      if (!item.ok) {
        errors.push({ source: item.source, error: item.error });
        continue;
      }
      if (!isAbsolute(item.output) || !/\.pdf$/iu.test(item.output)) continue;
      const info = await stat(item.output);
      if (!info.isFile() || info.size === 0) continue;
      results.push({ ...item, size: info.size, mtimeMs: info.mtimeMs });
    }
    const job = randomBytes(20).toString("hex");
    if (results.length) jobs.set(job, { at: Date.now(), files: results });
    return {
      job,
      cancelled: Boolean(outcome.cancelled),
      files: results.map(({ name, size }, index) => ({ index, name, size })),
      folders: [...new Set(results.map(item => dirname(item.output)))],
      errors,
    };
  } finally {
    signal.removeEventListener("abort", stop);
    await cancelSignal;
    if (cancelFile) await unlink(cancelFile).catch(() => {});
    if (selectionFile) await unlink(selectionFile).catch(() => {});
    if (directory) await rmdir(directory).catch(() => {});
    active = false;
  }
}

export async function openConvertedPdf(jobId, index) {
  if (typeof jobId !== "string" || !/^[0-9a-f]{40}$/u.test(jobId) || !Number.isSafeInteger(index) || index < 0) return null;
  pruneWordJobs();
  const job = jobs.get(jobId);
  const item = job?.files[index];
  if (!item) return null;
  const info = await stat(item.output);
  if (!info.isFile() || info.size !== item.size || info.mtimeMs !== item.mtimeMs) {
    throw new Error("Сохранённый PDF изменился. Выберите его через «Загрузить папку PDF».");
  }
  job.at = Date.now();
  return { stream: createReadStream(item.output), size: item.size };
}
