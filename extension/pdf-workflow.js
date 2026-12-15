"use strict";

(() => {
  const clean = window.MarkupSource.clean;
  const key = text => clean(text).toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
  const stem = text => clean(text).replace(/\.pdfx?$/iu, "");
  const fileKey = text => stem(text).toLocaleLowerCase("ru").replace(/[\s_]+/gu, " ").trim()
    .replace(/[‐‑‒–—]/gu,"-").replace(/\s*-\s*/gu,"-");
  const prefix = text => /^(?:№\s*)?(\d{1,4})(?=[\s_.)‐‑‒–—-]|$)/u.exec(stem(text));
  const stopError = "Операция остановлена пользователем.";
  const rowNumber = row => Number(/^\d+$/u.test(clean(row.cells[0]?.textContent)) ? clean(row.cells[0].textContent) : 0);
  const planKey = projectId => "markup-pdf-plan:" + projectId;

  function nativeUrl(value, pattern) {
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin || !pattern.test(url.pathname)) {
      throw new Error("Articulus указал неподдерживаемый адрес штатной операции.");
    }
    return url;
  }

  async function getView(section, projectId, signal) {
    const path = `/Serial/${section}/${projectId}`;
    const label = section === "Files" ? "Файлы" : "Страницы и типы";
    const login = "Откройте выпуск заново и проверьте вход в eLIBRARY.";
    const timeout = AbortSignal.timeout(20000);
    const options = { mode: "same-origin", credentials: "same-origin", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    const failure = message => new Error(`Articulus, раздел «${label}» (${path}). ${message}`);
    let response, html;
    try {
      try {
        response = await fetch(path, options);
      } catch (error) {
        // Inspect a rejected redirect without following it out of Articulus.
        if (!(error instanceof TypeError) || options.signal.aborted) throw error;
        response = await fetch(path, { ...options, redirect: "manual" });
      }
      if (response.ok) html = await response.text();
    } catch {
      if (signal?.aborted) throw new Error(stopError);
      if (timeout.aborted) throw failure("Сайт не ответил за 20 секунд. Повторите попытку.");
      throw failure("Не удалось прочитать страницу. Проверьте, что выпуск открывается в браузере, и повторите попытку.");
    }
    if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
      throw failure(login);
    }
    if (!response.ok) throw failure(`Сайт ответил HTTP ${response.status}.`);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const flag = clean(doc.getElementById("projectNumber")?.textContent);
    if (!new RegExp(`(?:^|\\D)${projectId}(?:\\D|$)`, "u").test(flag)) {
      throw failure(`Не удалось подтвердить номер проекта. ${login}`);
    }
    return doc;
  }

  function readIssueViews(projectId, signal) {
    return Promise.all([getView("Files", projectId, signal), getView("Pages", projectId, signal)]);
  }

  function orderMap(entries, label, allowEmpty) {
    const list = [...entries].sort((a, b) => a.order - b.order);
    if (!list.length && !allowEmpty) throw new Error(`${label}: готовых записей статей нет. Сначала создайте статьи.`);
    if (list.some((item, index) => item.order !== index + 1)) {
      throw new Error(`${label}: номера записей повторяются или содержат пропуски.`);
    }
    return list;
  }

  function articleAliases(cell) {
    return [...new Set([clean(cell?.textContent),
      ...[...cell?.querySelectorAll("a,b,strong,i,em,span,div") ?? []].map(node => clean(node.textContent)),
    ].filter(Boolean))];
  }

  function readFiles(doc, allowEmpty) {
    const rows = new Map();
    for (const row of doc.querySelectorAll("table tr")) {
      const order = rowNumber(row);
      const input = row.querySelector('input[type="file"][id^="id-"]');
      const box = row.querySelector('[id^="did-"]');
      if (!order || (!input && !box)) continue;
      const slot = /^id-(\d+)-(\d+)$/u.exec(input?.id || box?.id.slice(1) || "");
      if (!slot || rows.has(order) || !box || box.id !== "d" + slot[0]) {
        throw new Error(`Статья № ${order}: не удалось сопоставить штатное поле загрузки.`);
      }
      const select = doc.getElementById("o" + slot[0]);
      const canUpload = Boolean(input?.name && !input.disabled && select?.querySelector('option[value="3"]'));
      const files = [...box.querySelectorAll(".fileInfo a.file, a.file")].map(anchor => ({
        name: clean(anchor.textContent), href: anchor.getAttribute("href"),
      })).filter(file => /\.pdfx?$/iu.test(file.name));
      rows.set(order, { order, publishId: slot[1], number: slot[2], inputName: input?.name,
        canUpload, aliases: articleAliases(row.cells[2]), files });
    }
    return orderMap(rows.values(), "Файлы", allowEmpty);
  }

  function readPages(doc, allowEmpty) {
    const rows = [...doc.querySelectorAll(".pgs[id]")].map(cell => {
      const row = cell.closest("tr");
      return { order: row ? rowNumber(row) : 0, unitId: cell.id.slice(3), pages: clean(cell.textContent),
        aliases: articleAliases(row?.cells[2] === cell ? null : row?.cells[2]) };
    }).filter(row => row.order);
    if (rows.some(row => !/^\d+$/u.test(row.unitId))) throw new Error("Articulus вернул некорректный идентификатор статьи.");
    return orderMap(rows, "Страницы и типы", allowEmpty);
  }

  function readViewOption(doc, name, pattern, message) {
    const optionPattern = new RegExp(`(?:["']?${name}["']?)\\s*[:=]\\s*(['"])([^'"]+)\\1`, "u");
    for (const script of doc.scripts) {
      const option = optionPattern.exec(script.textContent);
      if (option) return nativeUrl(option[2], pattern).href;
    }
    throw new Error(message);
  }

  function readSavePagesUrl(doc) {
    return readViewOption(doc, "urlSaveSerialPages", /^\/Serial\/Save[\w-]*Pages\/?$/iu,
      "Articulus не показал штатную команду сохранения страниц.");
  }

  function matching(files, rows, issue) {
    if (files.length !== rows.length) {
      throw new Error(`PDF в папке: ${files.length}; статей в проекте: ${rows.length}. Нужен один отдельный PDF на статью.`);
    }
    const names = new Set(), mapping = new Map();
    const prepared = new Map((issue?.articles ?? []).map(article => [article.number, article]));
    const allAliases = rows.map(row => {
      const article = prepared.get(row.order);
      const fallbackNames = article ? [article.file.replace(/\.[^.]+$/u, ""), article.ru.title, article.en.title] : [];
      return new Set([...row.aliases, ...fallbackNames].map(key).filter(Boolean));
    });
    for (const file of files) {
      const name = fileKey(file.name);
      if (names.has(name)) throw new Error(`Имя «${file.name}» встречается в папке несколько раз.`);
      names.add(name);
      const number = prefix(file.name);
      const unnumbered = number ? stem(file.name).slice(number[0].length).replace(/^[\s_.)‐‑‒–—-]+/u, "") : stem(file.name);
      const candidates = rows.filter((row, i) => allAliases[i].has(key(unnumbered)));
      const explicit = number ? rows.find(row => row.order === Number(number[1])) : null;
      if (number && !explicit) throw new Error(`В файле «${file.name}» указан номер, которого нет в проекте.`);
      if (explicit && candidates.length === 1 && candidates[0].order !== explicit.order) {
        throw new Error(`Номер и название файла «${file.name}» указывают на разные статьи.`);
      }
      const row = explicit ?? (candidates.length === 1 ? candidates[0] : null);
      if (!row) throw new Error(`Имя «${file.name}» не указало однозначную статью. Добавьте её номер в начало имени.`);
      if (mapping.has(row.order)) throw new Error(`К статье № ${row.order} относятся два PDF.`);
      if (row.files) {
        if (row.files.length > 1 || row.files.some(item => fileKey(item.name) !== name)) {
          throw new Error(`Статья № ${row.order}: уже привязан другой PDF. Требуется сверка перед заменой.`);
        }
        if (!row.files.length && !row.canUpload) {
          throw new Error(`Статья № ${row.order}: Articulus не разрешает добавление PDF.`);
        }
      }
      mapping.set(row.order, { ...row, file, existing: row.files?.[0] ?? null });
    }
    return rows.map(row => mapping.get(row.order));
  }

  async function pageCount(bytes) {
    let doc;
    try {
      doc = await window.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    } catch {
      doc = await window.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    }
    const pages = doc.getPageCount();
    if (!Number.isSafeInteger(pages) || pages < 1) throw new Error("В PDF не найдено страниц.");
    return pages;
  }

  function computeRanges(items, startPage = 1) {
    const start = Number.isSafeInteger(Number(startPage)) && Number(startPage) >= 1 ? Number(startPage) : 1;
    let next = start;
    const rows = items.map((item, index) => {
      const order = index + 1;
      if (!Number.isSafeInteger(item.count) || item.count < 1) {
        return { ...item, order, range: "" };
      }
      const end = next + item.count - 1;
      const range = next === end ? String(next) : `${next}-${end}`;
      next = end + 1;
      return { ...item, order, range };
    });
    const valid = rows.filter(row => row.count > 0);
    return {
      startPage: start,
      endPage: valid.length ? next - 1 : start - 1,
      totalPages: valid.length ? next - start : 0,
      rows,
    };
  }

  function sortPdfFiles(files, serverRows, issue) {
    const pdfs = files.filter(file => /\.pdf$/iu.test(file.name) && !file.name.startsWith("~$"));
    if (!pdfs.length) throw new Error("В выбранной папке нет файлов PDF.");
    if (serverRows.length === pdfs.length && serverRows.length > 0) {
      try {
        const matched = matching(pdfs, serverRows, issue);
        return { ordered: matched.map(item => item.file), matchedByArticulus: true };
      } catch {}
    }
    const prefixed = pdfs.map(file => {
      const m = prefix(file.name);
      return { file, num: m ? Number(m[1]) : null };
    });
    const allPrefixed = prefixed.every(item => Number.isSafeInteger(item.num) && item.num >= 1) &&
      new Set(prefixed.map(item => item.num)).size === prefixed.length;
    if (allPrefixed) {
      prefixed.sort((a, b) => a.num - b.num);
      return { ordered: prefixed.map(item => item.file), matchedByArticulus: false };
    }
    const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
    return { ordered: [...pdfs].sort((a, b) => collator.compare(a.name, b.name)), matchedByArticulus: false };
  }

  async function countFolder({ projectId, files, issue, signal, progress }) {
    progress("Читаю данные выпуска…");
    let serverRows = [];
    let endpoint = null;
    let readOnly = false;
    let caption = document.getElementById("caption")?.textContent || "";
    try {
      const pageDoc = await getView("Pages", projectId, signal);
      caption = pageDoc.getElementById("caption")?.textContent || caption;
      readOnly = /только\s+(?:для\s+)?чтени[ея]/iu.test(pageDoc.getElementById("projectNumber")?.textContent || "");
      serverRows = readPages(pageDoc, true);
      if (!readOnly && serverRows.length) {
        try { endpoint = readSavePagesUrl(pageDoc); } catch {}
      }
    } catch (error) {
      if (signal?.aborted) throw new Error(stopError);
    }
    const { ordered, matchedByArticulus } = sortPdfFiles(files, serverRows, issue);
    const items = [];
    for (const [index, file] of ordered.entries()) {
      if (signal?.aborted) throw new Error(stopError);
      progress(`Считаю страницы PDF ${index + 1} из ${ordered.length}…`);
      try {
        const count = await pageCount(await (await pdfFile(file, signal)).arrayBuffer());
        items.push({ file, name: file.name, count, error: "" });
      } catch (error) {
        items.push({ file, name: file.name, count: 0, error: error.message || "Не удалось прочитать PDF." });
      }
    }
    const current = nativePage(caption);
    return {
      projectId,
      startPage: current.from,
      captionTo: current.to,
      readOnly,
      endpoint,
      serverRows,
      items,
      matchedByArticulus,
    };
  }

  async function applyPagePlan({ projectId, endpoint, rows, startPage, captionTo, signal, progress }) {
    const report = { projectId, attach: false, rows: [], messages: [], verified: 0 };
    try {
      if (!rows.length) throw new Error("Нет статей для записи страниц.");
      progress("Проверяю список статей в Articulus…");
      const pageDoc = await getView("Pages", projectId, signal);
      if (/только\s+(?:для\s+)?чтени[ея]/iu.test(pageDoc.getElementById("projectNumber")?.textContent || "")) {
        throw new Error("Выпуск открыт только для чтения.");
      }
      const saveUrl = endpoint || readSavePagesUrl(pageDoc);
      const refreshed = readPages(pageDoc, true);
      if (refreshed.length < rows.length) {
        throw new Error("Количество статей в Articulus уменьшилось. Страницы не записаны.");
      }
      for (const row of rows) {
        const target = refreshed[row.order - 1];
        if (!target || target.unitId !== row.unitId) {
          throw new Error("Состав статей изменился после подсчёта. Страницы не записаны.");
        }
        report.rows.push({
          ...row,
          original: target.pages,
          serverName: row.name,
        });
      }
      const totalPages = report.rows.reduce((sum, r) => sum + r.count, 0);
      const endPage = startPage + totalPages - 1;
      report.messages.push(`PDF: ${report.rows.length}. Нумерация: ${startPage}–${endPage}. Всего физических страниц: ${totalPages}.`);
      if (captionTo && report.rows.length === refreshed.length && captionTo !== endPage) {
        report.warning = `В карточке выпуска последняя страница ${captionTo}, по PDF получается ${endPage}.`;
        report.messages.push(report.warning);
      }
      if (signal?.aborted) throw new Error(stopError);
      progress("Сохраняю диапазоны страниц…");
      await savePages(saveUrl, projectId, report.rows);
      if (report.rows.length === refreshed.length) savePlan(projectId, report.rows, false);
    } catch (error) {
      report.messages.push(`Остановка: ${error.message}`);
    }
    if (report.rows.length) {
      progress("Сверяю сохранённые диапазоны…");
      try {
        const remotePages = readPages(await getView("Pages", projectId), true);
        for (const row of report.rows) {
          const savedPage = remotePages.find(item => item.unitId === row.unitId);
          row.actual = savedPage?.pages || "";
          if (sameRange(row.actual, row.range)) report.verified++;
        }
      } catch (error) {
        report.messages.push(`Повторное чтение: ${error.message}`);
      }
    }
    report.messages.push(`Подтверждены диапазоны страниц: ${report.verified} из ${report.rows.length}.`);
    return report;
  }

  async function nativeJson(url, body, timeout) {
    const deadline = AbortSignal.timeout(timeout);
    let response, raw;
    try {
      response = await fetch(url, { method: "POST", credentials: "same-origin", redirect: "error",
        headers: { "X-Requested-With": "XMLHttpRequest" }, body, signal: deadline });
      if (response.ok) raw = await response.text();
    } catch {
      throw new Error(deadline.aborted ? "Articulus не подтвердил операцию вовремя." :
        "Связь с Articulus прервалась до подтверждения операции.");
    }
    if (!response.ok) throw new Error(`Articulus ответил HTTP ${response.status}.`);
    let result;
    try { result = JSON.parse(raw); }
    catch {
      const enclosed = new DOMParser().parseFromString(raw, "text/html").querySelector("pre")?.textContent;
      try { result = JSON.parse(enclosed); }
      catch { throw new Error("Articulus не вернул подтверждение операции."); }
    }
    if (result?.success !== true) {
      const reason = Array.isArray(result?.errorsMessages) ? result.errorsMessages.join(" ") : result?.errorMessage;
      throw new Error(clean(reason || "Articulus отклонил операцию.").slice(0, 360));
    }
    return result.data;
  }

  async function pdfFile(file, signal) {
    return typeof file.load === "function" ? file.load(signal) : file;
  }

  async function upload(item, signal) {
    const body = new FormData();
    body.append("publishId", item.publishId);
    body.append("number", item.number);
    body.append("fileType", "3");
    body.append("fileName", item.file.name);
    const file = await pdfFile(item.file, signal);
    if (signal.aborted) throw new Error(stopError);
    body.append(item.inputName, file, item.file.name);
    const data = await nativeJson("/Serial/SaveSingleFile", body, 180000);
    if (!data || typeof data.filename !== "string" || !/\.pdfx?$/iu.test(data.filename)) {
      throw new Error("Сервер подтвердил загрузку, но не вернул имя PDF. Сверьте привязку перед повтором.");
    }
    return data.filename;
  }

  async function savePages(endpoint, projectId, rows) {
    const changed = rows.filter(row => !sameRange(row.original, row.range));
    if (!changed.length) return;
    const body = new URLSearchParams({ "serialPagesVm[projectId]": projectId });
    changed.forEach((row, index) => {
      const key = `serialPagesVm[pages][${index}]`;
      body.set(key + "[unitId]", row.unitId);
      body.set(key + "[page]", row.range);
      body.set(key + "[artType]", "");
    });
    await nativeJson(endpoint, body, 60000);
  }

  function sameRange(left, right) {
    const normalize = value => {
      const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/u.exec(clean(value));
      return match ? `${Number(match[1])}-${Number(match[2] || match[1])}` : null;
    };
    return Boolean(normalize(left)) && normalize(left) === normalize(right);
  }

  function nativePage(value) {
    const match = /,\s*(\d+)\s*[-–—]\s*(\d+)(?=\s|$)/u.exec(clean(value));
    const from = match ? Number(match[1]) : 1;
    return { from: Number.isSafeInteger(from) && from > 0 ? from : 1, to: match ? Number(match[2]) : null };
  }

  async function inspectAttachment(file, expected, signal) {
    if (!file?.href) return { status: "unreadable", message: "нет ссылки для чтения PDF" };
    try {
      const url = nativeUrl(file.href, /^\/(?:Project\/DownloadFile|Serial\/DownloadFile)(?:\/|$)/iu);
      const response = await fetch(url, { credentials: "same-origin", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!response.ok) return { status: "unreadable", message: `PDF не удалось прочитать (HTTP ${response.status})` };
      const bytes = await response.arrayBuffer();
      const count = await pageCount(bytes);
      return count === expected
        ? { status: "confirmed", message: "объём PDF подтверждён" }
        : { status: "mismatch", message: `серверный PDF содержит ${count}, ожидается ${expected} страниц` };
    } catch {
      return signal.aborted
        ? { status: "notChecked", message: "чтение PDF остановлено" }
        : { status: "unreadable", message: "PDF не удалось прочитать" };
    }
  }

  function savePlan(projectId, rows, attach) {
    const previous = attach ? null : getPlan(projectId);
    const planned = rows.map(row => {
      const saved = previous?.get(row.order);
      const previousName = saved?.unitId === row.unitId ? saved.name : null;
      return { order: row.order, unitId: row.unitId, name: attach ? row.serverName || row.file.name : previousName,
        pages: row.range, count: row.count };
    });
    try { sessionStorage.setItem(planKey(projectId), JSON.stringify(planned)); } catch {}
  }

  function getPlan(projectId) {
    try {
      const plan = JSON.parse(sessionStorage.getItem(planKey(projectId)) || "[]");
      if (!Array.isArray(plan)) return new Map();
      return new Map(plan.filter(item => Number.isSafeInteger(item.order) && (item.name === null || typeof item.name === "string") &&
        typeof item.pages === "string" && Number.isSafeInteger(item.count)).map(item => [item.order, item]));
    } catch { return new Map(); }
  }

  function exportReport(report) {
    const subject = report.attach ? "PDF и страниц" : "страниц";
    const detail = [
      `Журнал ${subject} Articulus, проект № ${report.projectId}`,
      `Создан: ${new Date().toLocaleString("ru-RU")}`,
      ...report.messages, "",
      ...report.rows.map(row => {
        const name = row.serverName || row.file.name;
        const pages = `${row.order}. ${name} | PDF: ${row.count} стр. | план: ${row.range} | предыдущие страницы: ${row.original || "—"} | фактические: ${row.actual || "—"}`;
        return report.attach ? `${pages} | файл: ${row.binding || "не проверен"} | ${row.readback?.message || "объём не проверен"}` : pages;
      }),
    ].join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", detail], { type: "text/plain;charset=utf-8" }));
    const name = `Articulus-${report.projectId}-${report.attach ? "PDF-и-страницы" : "страницы"}-${new Date().toISOString().slice(0,19).replace(/:/gu,"-")}.txt`;
    return { url, name };
  }

  async function processFolder({ projectId, files, issue, attach, signal, progress }) {
    const report = { projectId, attach, rows: [], messages: [], verified: 0 };
    try {
      const articles = files.filter(file => /\.pdf$/iu.test(file.name));
      progress(attach ? "Читаю файлы и страницы выпуска…" : "Читаю страницы выпуска…");
      const [fileDoc, pageDoc] = attach
        ? await readIssueViews(projectId, signal)
        : [null, await getView("Pages", projectId, signal)];
      if ([pageDoc, fileDoc].some(doc => /только\s+чтение/iu.test(doc?.getElementById("projectNumber")?.textContent || ""))) {
        throw new Error("Выпуск открыт только для чтения.");
      }
      const byPage = readPages(pageDoc);
      const targets = fileDoc ? readFiles(fileDoc) : byPage;
      if (byPage.length !== targets.length) throw new Error("Списки статей на страницах файлов и диапазонов расходятся.");
      const matched = matching(articles, targets, issue);
      const endpoint = readSavePagesUrl(pageDoc);
      const current = nativePage(pageDoc.getElementById("caption")?.textContent);
      let next = current.from;
      for (const item of matched) {
        if (signal.aborted) throw new Error(stopError);
        progress(`Читаю PDF ${item.order} из ${matched.length}…`);
        let count;
        try { count = await pageCount(await (await pdfFile(item.file, signal)).arrayBuffer()); }
        catch (error) { throw new Error(`«${item.file.name}»: ${error.message}`); }
        const end = next + count - 1;
        const range = next === end ? String(next) : `${next}-${end}`;
        const page = byPage[item.order - 1];
        report.rows.push({ ...item, count, range, unitId: page.unitId,
          original: page.pages, serverName: item.existing?.name });
        next = end + 1;
      }
      report.messages.push(`PDF: ${matched.length}. Нумерация: ${current.from}–${next - 1}. Всего физических страниц: ${next-current.from}.`);
      if (current.to && current.to !== next - 1) {
        report.warning = `В карточке выпуска последняя страница ${current.to}, по PDF получается ${next - 1}.`;
        report.messages.push(report.warning);
      }
      if (attach) {
        for (const row of report.rows) {
          if (signal.aborted) throw new Error(stopError);
          if (!row.existing) continue;
          row.binding = "PDF с тем же именем уже привязан";
          row.readback = await inspectAttachment(row.existing, row.count, signal);
          if (row.readback.status === "mismatch") throw new Error(`Статья № ${row.order}: ${row.readback.message}.`);
        }
        for (const row of report.rows) {
          if (signal.aborted) throw new Error(stopError);
          if (row.existing) continue;
          progress(`Загружаю PDF ${row.order} из ${report.rows.length}…`);
          try { row.serverName = await upload(row, signal); }
          catch (error) {
            if (signal.aborted) throw new Error(stopError);
            throw new Error(`Загрузка PDF для статьи № ${row.order}. ${error.message}`);
          }
          row.binding = "загрузка подтверждена сервером";
        }
      }
      if (signal.aborted) throw new Error(stopError);
      progress("Сохраняю диапазоны страниц…");
      const refreshed = readPages(await getView("Pages", projectId, signal));
      if (refreshed.length !== report.rows.length || refreshed.some((row, i) => row.unitId !== report.rows[i].unitId)) {
        throw new Error("Состав статей изменился после начала операции. Страницы не записаны.");
      }
      try {
        await savePages(endpoint, projectId, report.rows.map((row, i) => ({ ...row, original: refreshed[i].pages })));
      } catch (error) {
        throw new Error(`Сохранение диапазонов страниц. ${error.message}`);
      }
      savePlan(projectId, report.rows, attach);
    } catch (error) {
      report.messages.push(`Остановка: ${error.message}`);
    }

    // Сверяем запись даже после ошибки по тем строкам, для которых уже построен план.
    if (report.rows.length) {
      progress(attach ? "Сверяю сохранённые PDF и диапазоны…" : "Сверяю сохранённые диапазоны…");
      try {
        const [fileDoc, pageDoc] = attach
          ? await readIssueViews(projectId)
          : [null, await getView("Pages", projectId)];
        const remoteFiles = fileDoc ? readFiles(fileDoc) : null;
        const remotePages = readPages(pageDoc);
        for (const row of report.rows) {
          const savedPage = remotePages.find(item => item.unitId === row.unitId);
          row.actual = savedPage?.pages || "";
          if (!remoteFiles) {
            if (sameRange(row.actual, row.range)) report.verified++;
            continue;
          }
          const remote = remoteFiles.find(item => item.publishId === row.publishId && item.number === row.number);
          const filename = fileKey(row.serverName || row.file.name);
          const files = remote?.files.filter(file => fileKey(file.name) === filename) || [];
          row.binding = files.length === 1 && remote.files.length === 1 ? "привязка подтверждена" : "привязка расходится с планом";
          if (savedPage && files.length === 1 && (!row.readback || row.readback.status === "unreadable")) {
            row.readback = signal.aborted
              ? { status: "notChecked", message: "объём не проверен при остановке" }
              : await inspectAttachment(files[0], row.count, signal);
          }
          if (sameRange(row.actual, row.range) && files.length === 1 && remote.files.length === 1) report.verified++;
        }
      } catch (error) {
        report.messages.push(`Повторное чтение: ${error.message}`);
      }
    }
    const verification = attach ? "Совпали привязка и сохранённый диапазон" : "Подтверждены диапазоны страниц";
    report.messages.push(`${verification}: ${report.verified} из ${report.rows.length}.`);
    if (attach) {
      const counts = { confirmed: 0, unreadable: 0, mismatch: 0, notChecked: 0 };
      for (const row of report.rows) counts[row.readback?.status ?? "notChecked"]++;
      report.pdf = counts;
      report.messages.push(pdfVerification(report));
    }
    return report;
  }

  function pdfVerification(report) {
    const { confirmed, unreadable, mismatch, notChecked } = report.pdf;
    return [`Объём PDF подтверждён: ${confirmed} из ${report.rows.length}.`,
      unreadable ? `PDF не удалось прочитать: ${unreadable}.` : "",
      mismatch ? `Число страниц расходится: ${mismatch}.` : "",
      notChecked ? `Чтение PDF не выполнено: ${notChecked}.` : "",
    ].filter(Boolean).join(" ");
  }

  function bind({ anchor, projectId, getIssue = () => null, progress, setBusy, onLog, onSaved }) {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = true;
    input.hidden = true;
    anchor.after(input);
    let active = null;
    let attachSelection = false;
    async function submit(files, attach) {
      if (!files.length || active) return false;
      if (/только\s+чтение/iu.test(document.getElementById("projectNumber")?.textContent || "")) {
        progress("Выпуск открыт только для чтения.");
        return false;
      }
      active = new AbortController();
      setBusy(true, attach);
      let complete = false;
      try {
        if (!navigator.locks) throw new Error("Браузер не предоставляет блокировку параллельной загрузки.");
        await navigator.locks.request(`journal-autopilot:${projectId}`,{ifAvailable:true},async lock=>{
          if (!lock) throw new Error("Выпуск уже обрабатывается в другой вкладке.");
          const report = await processFolder({ projectId, files, issue: getIssue(), attach, signal: active.signal, progress });
          const stopped = report.messages.find(message => message.startsWith("Остановка:"));
          const saved = !stopped && report.rows.length > 0 && report.verified === report.rows.length;
          complete = saved && (!attach || report.pdf.confirmed === report.rows.length);
          onLog(exportReport(report));
          const result = attach ? `Привязки и диапазоны совпали: ${report.verified} из ${report.rows.length}.`
            : `Страницы подтверждены в Articulus для ${report.verified} из ${report.rows.length} статей.`;
          const content = attach && report.rows.length ? pdfVerification(report) : "";
          progress([stopped || result, content, report.warning].filter(Boolean).join(" "));
          if (saved) {
            const tableIsCurrent = /^\/Serial\/Pages\//iu.test(location.pathname) &&
              document.querySelectorAll(".pgs[id]").length === report.rows.length && report.rows.every(row =>
                sameRange(document.getElementById(`pg_${row.unitId}`)?.textContent, row.actual));
            onSaved(!tableIsCurrent);
          }
        });
      } catch (error) { progress(error.message); }
      finally { active = null; setBusy(false, attach); }
      return complete;
    }
    input.addEventListener("change", () => {
      const files = [...input.files];
      input.value = "";
      void submit(files, attachSelection);
    });
    return {
      submit,
      choose(attach) {
        if (active) return;
        attachSelection = attach;
        input.click();
      },
      abort() { if (!active) return false; active.abort(); return true; },
    };
  }

  async function readSaved(projectId) {
    const [files, pages] = await readIssueViews(projectId);
    const pageRows = readPages(pages);
    const fileRows = readFiles(files);
    if (fileRows.length !== pageRows.length) throw new Error("Списки PDF и страниц Articulus расходятся.");
    return new Map(pageRows.map((row, i) => [row.order, { pages: row.pages, files: fileRows[i].files.map(file => file.name) }]));
  }

  async function countSaved(projectId, signal) {
    const doc = await getView("Files", projectId, signal);
    const rows = readFiles(doc);
    return { total: rows.length, pdfs: rows.filter(row => row.files.length > 0).length };
  }

  async function removalUnit(projectId, order, id = "0") {
    const body = new URLSearchParams({
      "unitKeyVm[projectId]": id === "0" ? projectId : "0",
      "unitKeyVm[unitId]": id,
      "unitKeyVm[unitOrder]": String(id === "0" ? order : -order),
      "unitKeyVm[dt]": String(Date.now()),
    });
    const route = id === "0" ? "/Unit/GetUnitUO" : "/Unit/DelUnit";
    const data = await nativeJson(route, body, 30000);
    if (typeof data?.count !== "number" && !/^\d+$/u.test(data?.count || "")) {
      throw new Error("Articulus не подтвердил количество оставшихся статей.");
    }
    const count = Number(data.count);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Некорректное количество статей в Articulus.");
    const target = new DOMParser().parseFromString(data.navigator || "", "text/html").getElementById("a-unit-target");
    return { count, id: target?.dataset.unitid, order: Number(target?.dataset.uo) };
  }

  async function readRemovalPlan(projectId) {
    const [filesDoc, pagesDoc] = await readIssueViews(projectId);
    const docs = [filesDoc, pagesDoc];
    if (docs.some(doc => /только\s+(?:для\s+)?чтени[ея]/iu.test(doc.getElementById("projectNumber")?.textContent || ""))) {
      throw new Error("Сборник открыт только для чтения.");
    }
    const pages = readPages(pagesDoc, true);
    const fileRows = readFiles(filesDoc, true);
    if (pages.length !== fileRows.length || new Set(pages.map(row => row.unitId)).size !== pages.length) {
      throw new Error("Списки статей и файлов расходятся. Удаление недоступно.");
    }
    const first = await removalUnit(projectId, 1);
    if (first.count !== pages.length || (pages.length && (first.order !== 1 || first.id !== pages[0].unitId))) {
      throw new Error("Articulus вернул разные составы сборника. Удаление недоступно.");
    }
    const files = [];
    const seenFiles = new Set();
    for (const { order, publishId, number } of fileRows) {
      const box = filesDoc.getElementById(`did-${publishId}-${number}`);
      for (const anchor of box.closest("tr").querySelectorAll("a.file")) {
        const slot = /^did-(\d+)-(\d+)$/u.exec(anchor.closest('[id^="did-"]')?.id || "");
        const name = anchor.textContent;
        if (!slot || slot[1] !== publishId || !name.trim() || !anchor.nextElementSibling?.matches(".symDel")) {
          throw new Error(`У статьи № ${order} есть файл без штатной команды удаления.`);
        }
        const key = JSON.stringify([publishId, slot[2], name]);
        if (seenFiles.has(key)) throw new Error(`Articulus повторно показал один и тот же файл статьи № ${order}.`);
        seenFiles.add(key);
        files.push({ order, publishId, number: slot[2], name });
      }
    }
    const endpoint = files.length ? readViewOption(filesDoc, "urlDeleteSingleFile",
      /^\/Serial\/(?:Delete|Del)SingleFile\/?$/iu, "Articulus не показал штатную команду удаления файла.") : null;
    return { units: pages.map(({ order, unitId }) => ({ order, unitId })), files, endpoint };
  }

  async function removeArticles(projectId, plan, signal, progress, log) {
    signal.throwIfAborted();
    const current = await readRemovalPlan(projectId);
    if (JSON.stringify(current) !== JSON.stringify(plan)) {
      throw new Error("Состав сборника изменился после подтверждения. Запустите проверку снова.");
    }
    for (const [index, file] of plan.files.entries()) {
      signal.throwIfAborted();
      progress(`Удаляю файл ${index + 1} из ${plan.files.length}…`);
      const body = new URLSearchParams({
        "singleFileVm[publishId]": file.publishId, "singleFileVm[number]": file.number,
        "singleFileVm[fileType]": "3", "singleFileVm[fileName]": file.name,
      });
      await nativeJson(plan.endpoint, body, 30000);
      log.push(`Статья № ${file.order}. Articulus подтвердил удаление файла «${file.name}».`);
    }
    if (plan.files.length) {
      signal.throwIfAborted();
      const afterFiles = await readRemovalPlan(projectId);
      if (afterFiles.files.length || JSON.stringify(afterFiles.units) !== JSON.stringify(plan.units)) {
        throw new Error("Повторная сверка списка файлов или статей выявила расхождение.");
      }
    }
    for (const row of plan.units.slice().reverse()) {
      signal.throwIfAborted();
      const unit = await removalUnit(projectId, row.order);
      signal.throwIfAborted();
      if (unit.count !== row.order || unit.order !== row.order || unit.id !== row.unitId) {
        throw new Error("Состав сборника изменился во время удаления. Запустите проверку снова.");
      }
      progress(`Удаляю статью № ${row.order}. Осталось: ${row.order}…`);
      const result = await removalUnit(projectId, row.order, row.unitId);
      if (result.count !== row.order - 1) throw new Error("Articulus вернул неожиданное количество статей после удаления.");
      log.push(`Articulus подтвердил удаление статьи № ${row.order}.`);
    }
    const checked = await readRemovalPlan(projectId);
    if (checked.units.length || checked.files.length) throw new Error("В сборнике по-прежнему есть статьи или файлы.");
    try { sessionStorage.removeItem(planKey(projectId)); } catch {}
  }

  window.MarkupPdf = Object.freeze({
    bind, getPlan, readSaved, countSaved, fileKey, readRemovalPlan, removeArticles,
    countFolder, computeRanges, applyPagePlan, exportReport, sameRange,
  });
})();
