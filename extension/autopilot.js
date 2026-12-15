"use strict";

(() => {
  const match = /^\/(Unit\/Unit|Project\/Titul|Serial\/(?:Files|Pages))\/(\d+)\/?$/i.exec(location.pathname);
  if (!match) return;
  const onTitle = /^project/i.test(match[1]);
  const onSerial = /^serial/i.test(match[1]);
  const projectId = match[2];
  const project = document.getElementById("projectNumber");
  if (!project) return;

  const pendingKey = "articulus-journal-autopilot:opening";
  let running = false;
  let stop = false;
  let recoveries = [];
  let completed = 0;
  let issue = null;
  const rubricNames = new Map();
  let inference = null;
  let writing = false;
  let rubricLoad = Promise.resolve();
  let auditAbort = null;
  let wordAbort = null;
  let removalAbort = null;
  let removedIssue = false;
  let loadingMarkupLog = false;
  let pendingPdfs = [];
  let initialized = false;
  let counters = { saved: null, pdf: null, serverTotal: null, fileTotal: null };
  let counterFetch = null;
  let countedAt = 0;
  let confirmedByAudit = false;
  const panelStateKey = "articulus-autopilot:collapsed:" + projectId;
  const countersKey = "articulus-autopilot:counters:" + projectId;
  const counterTtl = 5 * 60 * 1000;
  try {
    const cached = JSON.parse(sessionStorage.getItem(countersKey));
    if (cached?.at > 0 && cached.at <= Date.now()) {
      countedAt = cached.at;
      for (const key of Object.keys(counters)) {
        const value = cached.values?.[key];
        if (Number.isSafeInteger(value) && value >= 0) counters[key] = value;
      }
    }
  } catch {}

  const host = document.createElement("aside");
  host.id = "journal-autopilot";
  host.style.cssText = "position:fixed;right:16px;bottom:16px;max-width:calc(100vw - 24px);z-index:2147483640";
  const panel = host.attachShadow({ mode: "open" });
  panel.innerHTML = `
    <style>
      :host { font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:#19191b; }
      .surface { width:min(340px,calc(100vw - 26px)); background:#fff; border:1px solid #dedee2;
        border-radius:14px; box-shadow:0 12px 32px #0002,0 1px 3px #0001; }
      .surface.is-compact { width:max-content; max-width:calc(100vw - 26px); }
      header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:11px 12px; }
      h2 { margin:0; font-size:14px; font-weight:650; letter-spacing:-.02em; }
      header p { margin:2px 0 0; color:#57575e; font-variant-numeric:tabular-nums; }
      .surface.is-compact h2 { display:none; }
      .surface.is-compact header p { margin:0; }
      section { padding:0 12px 12px; }
      p[role="status"] { margin:8px 0 0; overflow-wrap:anywhere; color:#48484e; }
      button,a { box-sizing:border-box; font:inherit; color:inherit; border:1px solid #e4e4e7;
        border-radius:8px; background:#f7f7f8; padding:6px 9px; cursor:pointer; text-decoration:none; }
      button:hover:not(:disabled),a:hover { background:#eeeef0; }
      button:focus-visible,a:focus-visible { outline:2px solid #414149; outline-offset:2px; }
      button:disabled { color:#74747b; cursor:default; }
      #toggle { white-space:nowrap; padding:4px 8px; font-size:12px; }
      #actions,#pdf-actions { display:grid; gap:6px; }
      #actions button { width:100%; min-height:32px; text-align:center; }
      #actions #primary { min-height:38px; border-color:#252527; background:#252527;
        color:#fff; font-weight:650; }
      #actions #primary:hover:not(:disabled) { background:#404043; }
      #actions #primary:disabled { border-color:#e4e4e7; color:#74747b; background:#f5f5f5; }
      #pdf-actions { margin-top:4px; padding-top:9px; border-top:1px solid #e4e4e7; }
      #actions #remove-all,#confirm-remove { color:#fff; background:#a52222; border-color:#a52222; }
      #actions #remove-all:hover:not(:disabled),#confirm-remove:hover:not(:disabled) { background:#881b1b; }
      #actions #remove-all:disabled,#confirm-remove:disabled { color:#74747b; background:#f5f5f5; border-color:#e4e4e7; }
      #remove-all { margin-top:6px; }
      dialog { color:inherit; width:min(360px,calc(100vw - 56px)); padding:16px; border:1px solid #dedee2; border-radius:12px; }
      dialog::backdrop { background:#0006; }
      #review-dialog { width:min(580px,calc(100vw - 56px)); }
      #review-list { max-height:56vh; overflow:auto; margin:10px 0; }
      #review-list details { padding:8px 0; border-top:1px solid #ddd; overflow-wrap:anywhere; }
      #review-list summary { cursor:pointer; }
      #review-list p { white-space:pre-wrap; margin:7px 0; }
      #review-list input { width:100%; box-sizing:border-box; padding:6px; margin:4px 0; font:inherit; }
      #review-apply { color:white; background:#252527; }
      #pages-dialog { width:min(700px,calc(100vw - 40px)); }
      #pages-dialog .pages-toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:10px 0 8px; }
      #pages-dialog .pages-toolbar label { display:inline-flex; align-items:center; gap:6px; font-weight:500; }
      #pages-dialog #pages-start { width:72px; padding:5px 7px; font:inherit; border:1px solid #d4d4d8; border-radius:6px; }
      #pages-dialog #pages-note { margin:6px 0 0; font-size:12px; color:#57575e; }
      #pages-dialog #pages-note.is-warn { color:#9a3412; }
      #pages-table-wrap { max-height:52vh; overflow:auto; border:1px solid #e4e4e7; border-radius:8px; margin-top:8px; }
      #pages-table { width:100%; border-collapse:collapse; font-size:12.5px; }
      #pages-table th,#pages-table td { padding:6px 8px; border-bottom:1px solid #eeeef0; text-align:left; vertical-align:middle; }
      #pages-table th { position:sticky; top:0; background:#f7f7f8; font-weight:600; z-index:1; }
      #pages-table tr:last-child td { border-bottom:none; }
      #pages-table .col-num { white-space:nowrap; width:1%; }
      #pages-table .col-file { max-width:280px; }
      #pages-table .file-name { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:500; }
      #pages-table .art-hint { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; color:#6b6b73; }
      #pages-table .col-count { white-space:nowrap; font-variant-numeric:tabular-nums; text-align:right; }
      #pages-table .col-range { white-space:nowrap; font-variant-numeric:tabular-nums; }
      #pages-table .range-val { display:inline-block; min-width:52px; font-weight:650; font-family:ui-monospace,Consolas,monospace; user-select:all; }
      #pages-table .col-saved { white-space:nowrap; font-variant-numeric:tabular-nums; color:#57575e; }
      #pages-table .mini-btn { padding:2px 6px; font-size:11.5px; border-radius:6px; min-height:24px; }
      #pages-table .err-text { color:#a52222; font-size:11.5px; }
      #pages-apply { color:#fff; background:#252527; border-color:#252527; }
      #pages-apply:hover:not(:disabled) { background:#404043; }
      #pages-apply:disabled { color:#74747b; background:#f5f5f5; border-color:#e4e4e7; }
      #remove-project { box-sizing:border-box; width:100%; margin-top:4px; padding:7px; font:inherit; }
      .dialog-actions { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:6px; margin-top:12px; }
      #stop { min-height:34px; }
      .tools { display:flex; flex-wrap:wrap; gap:6px; margin:9px 0 0; }
      .tools:not(:has(> :not([hidden]))) { display:none; }
      .tools > button,.tools > a { display:inline-flex; align-items:center; min-height:30px; }
      progress { width:100%; margin:8px 0 0; accent-color:#323234; }
      [hidden] { display:none !important; }
    </style>
    <div class="surface" id="surface">
      <header>
        <div><h2>Разметка сборника · 0.5.8</h2><p id="counts" aria-live="polite">Разметка — · PDF —</p></div>
        <button id="toggle" type="button" aria-controls="panel-body" aria-expanded="true">Свернуть</button>
      </header>
      <section id="panel-body" aria-label="Действия Articulus">
        <div id="actions">
          <button id="primary" type="button" disabled>Разметить сборник</button>
          <button id="source" type="button" hidden>Выбрать HTM сборника</button>
          <button id="contents" type="button" hidden>Рубрики из содержания DOCX</button>
          <button id="rubrics" type="button" disabled>Разметить рубрики</button>
          <button id="repairRefs" type="button" hidden>Исправить разрывы ссылок</button>
          <button id="reviews" type="button" disabled>Разметить рецензии</button>
          <input id="review-folder" type="file" webkitdirectory multiple hidden>
          <button id="audit" type="button" disabled>Проверка сборника</button>
          <div id="pdf-actions" role="group" aria-label="PDF и страницы">
            <button id="count-pages" type="button" disabled>Подсчитать страницы по PDF</button>
            <input id="count-pages-folder" type="file" webkitdirectory multiple hidden>
            <button id="word" type="button" disabled>Конвертация DOCX/DOC в PDF</button>
            <button id="pages" type="button" disabled>Разметить страницы</button>
            <button id="upload-pdf" type="button" disabled>Загрузить PDF и разметить страницы</button>
          </div>
          <button id="remove-all" type="button" disabled>Удалить все статьи и файлы</button>
        </div>
        <button id="stop" type="button" hidden>Остановить</button>
        <p id="status" role="status" aria-live="polite" hidden></p>
        <progress hidden value="0" max="1" aria-label="Обработано статей"></progress>
        <div class="tools">
          <button id="discard" type="button" hidden>Убрать из очереди</button>
          <a id="pages-view" target="_blank" rel="noopener" hidden>Открыть страницы в Articulus</a>
          <a id="markup-log" href="#" aria-disabled="true">Скачать лог разметки</a>
          <a id="audit-log" hidden>Скачать лог проверки</a>
          <a id="review-log" hidden>Скачать лог рецензий</a>
          <a id="log" hidden>Скачать лог PDF и страниц</a>
          <a id="removal-log" hidden>Скачать лог удаления</a>
          <a id="after-removal" hidden>Открыть карточку сборника</a>
        </div>
      </section>
    </div>
    <dialog id="review-dialog" aria-labelledby="review-title">
      <form method="dialog">
        <h2 id="review-title">Рецензии</h2>
        <div id="review-list"></div>
        <div class="dialog-actions">
          <button type="button" id="review-cancel" autofocus>Отмена</button>
          <button value="apply" id="review-apply">Записать в Articulus</button>
        </div>
      </form>
    </dialog>
    <dialog id="pages-dialog" aria-labelledby="pages-dialog-title">
      <form method="dialog">
        <h2 id="pages-dialog-title">Подсчёт страниц по PDF</h2>
        <div class="pages-toolbar">
          <label for="pages-start">Начальная стр.:<input id="pages-start" type="number" min="1" step="1" value="1"></label>
          <button type="button" id="pages-copy-ranges">Копировать диапазоны</button>
          <button type="button" id="pages-copy-table">Копировать таблицу</button>
        </div>
        <p id="pages-note"></p>
        <div id="pages-table-wrap">
          <table id="pages-table">
            <thead>
              <tr>
                <th class="col-num">№</th>
                <th>Файл PDF / статья</th>
                <th class="col-count">Стр.</th>
                <th class="col-range">Диапазон</th>
                <th class="col-saved">В Articulus</th>
              </tr>
            </thead>
            <tbody id="pages-tbody"></tbody>
          </table>
        </div>
        <div class="dialog-actions">
          <button type="button" id="pages-pick-other">Другая папка</button>
          <button type="button" id="pages-cancel" autofocus>Закрыть</button>
          <button type="button" id="pages-apply" disabled>Записать в Articulus</button>
        </div>
      </form>
    </dialog>
    <dialog id="removal-dialog" aria-labelledby="removal-title" aria-describedby="removal-summary">
      <form method="dialog">
        <h2 id="removal-title">Удалить все статьи и файлы?</h2>
        <p id="removal-summary"></p>
        <label for="remove-project">Введите номер проекта для подтверждения</label>
        <input id="remove-project" inputmode="numeric" autocomplete="off">
        <div class="dialog-actions">
          <button value="cancel" autofocus>Отмена</button>
          <button id="confirm-remove" value="remove" disabled>Удалить</button>
        </div>
      </form>
    </dialog>`;
  document.body.append(host);

  const status = panel.getElementById("status");
  const actions = panel.getElementById("actions");
  const primary = panel.getElementById("primary");
  const sourceButton = panel.getElementById("source");
  const contentsButton = panel.getElementById("contents");
  const reviewsButton = panel.getElementById("reviews");
  const reviewFolder = panel.getElementById("review-folder");
  const reviewDialog = panel.getElementById("review-dialog");
  const contentsKey = "articulus-autopilot:contents:" + projectId;
  let readingContents = false;
  const rubrics = panel.getElementById("rubrics");
  const cancel = panel.getElementById("stop");
  const audit = panel.getElementById("audit");
  const uploadPdf = panel.getElementById("upload-pdf");
  const pages = panel.getElementById("pages");
  const countPages = panel.getElementById("count-pages");
  const countPagesFolder = panel.getElementById("count-pages-folder");
  const pagesDialog = panel.getElementById("pages-dialog");
  const pagesDialogTitle = panel.getElementById("pages-dialog-title");
  const pagesStartInput = panel.getElementById("pages-start");
  const pagesCopyRanges = panel.getElementById("pages-copy-ranges");
  const pagesCopyTable = panel.getElementById("pages-copy-table");
  const pagesNote = panel.getElementById("pages-note");
  const pagesTbody = panel.getElementById("pages-tbody");
  const pagesPickOther = panel.getElementById("pages-pick-other");
  const pagesCancel = panel.getElementById("pages-cancel");
  const pagesApply = panel.getElementById("pages-apply");
  let pageCountAbort = null;
  let pagePlanState = null;
  const word = panel.getElementById("word");
  const discard = panel.getElementById("discard");
  const counts = panel.getElementById("counts");
  const pagesView = panel.getElementById("pages-view");
  const log = panel.getElementById("log");
  const markupLog = panel.getElementById("markup-log");
  const auditLog = panel.getElementById("audit-log");
  const removeAll = panel.getElementById("remove-all");
  const removalDialog = panel.getElementById("removal-dialog");
  const removalSummary = panel.getElementById("removal-summary");
  const removalProject = panel.getElementById("remove-project");
  const confirmRemove = panel.getElementById("confirm-remove");
  const removalLog = panel.getElementById("removal-log");
  const afterRemoval = panel.getElementById("after-removal");
  const progress = panel.querySelector("progress");
  const toggle = panel.getElementById("toggle");
  const panelBody = panel.getElementById("panel-body");
  const surface = panel.getElementById("surface");

  function setCollapsed(collapsed) {
    panelBody.hidden = collapsed;
    surface.classList.toggle("is-compact", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "Развернуть" : "Свернуть";
  }
  try { setCollapsed(sessionStorage.getItem(panelStateKey) === "1"); } catch {}
  toggle.addEventListener("click", () => {
    const collapsed = !panelBody.hidden;
    setCollapsed(collapsed);
    try { sessionStorage.setItem(panelStateKey, collapsed ? "1" : "0"); } catch {}
  });
  const show = text => { status.textContent = text; status.hidden = !text; };
  const clean = window.MarkupSource.clean;
  const key = text => clean(text).toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
  const readOnly = () => /только\s+(?:для\s+)?чтени[ея]/iu.test(project.textContent);
  const number = () => Number(document.getElementById("a-unit-target")?.dataset.uo || 0);
  const unitId = () => document.getElementById("a-unit-target")?.dataset.unitid;
  const saveButton = () => document.getElementById("a-markup-save");
  const dirty = () => (saveButton()?.style.backgroundImage ?? "").includes("_save2.gif");
  const rootList = () => document.querySelector("#tree #nART > ul.Container");
  const label = (branch, id) => Array.from(branch?.children || []).filter(child => child.id === id);
  const value = leaf => clean(leaf.querySelector(":scope > .Content > p")?.textContent);
  const branches = list => Array.from(list?.children || []);

  function existing(list, path) {
    for (const id of path.slice(0, -1)) list = label(list, id)[0]?.querySelector(":scope > ul");
    return label(list, path.at(-1)).map(value);
  }

  function projectMatches() {
    if (!issue) return false;
    if (issue.projectId && String(issue.projectId) !== projectId) return false;
    const heading = clean(document.getElementById("caption")?.textContent);
    if (issue.caption !== undefined) return heading === issue.caption;
    return key(heading).includes(key(issue.journal)) &&
      new RegExp(`(?:^|\\D)${issue.year}(?:\\D|$)`).test(heading) &&
      new RegExp(`№\\s*${issue.issue}(?!\\d)`).test(heading);
  }

  const matchingIssue = () => issue && projectMatches() ? issue : null;
  const totalArticles = () => Math.max(matchingIssue()?.articles.length ?? 0,
    counters.serverTotal ?? 0, counters.fileTotal ?? 0);
  const knownEmpty = () => counters.serverTotal === 0 && !counters.fileTotal && !matchingIssue();
  const canFillContents = target => Boolean(target && counters.serverTotal === target.articles.length && counters.saved);

  function updateButtons() {
    const total = totalArticles();
    const fraction = count => total ? `${count ?? "—"}/${total}` : count ?? "—";
    counts.textContent = `Разметка ${fraction(counters.saved)} · PDF ${fraction(counters.pdf)}`;
    counts.title = countedAt ? `Последняя сверка: ${new Date(countedAt).toLocaleTimeString("ru-RU")}.` : "Подтверждённые данные Articulus.";
    const target = matchingIssue();
    const locked = readOnly();
    const noArticles = counters.serverTotal === 0 && !counters.fileTotal && !number();
    const differentCount = target && (counters.serverTotal ?? 0) > target.articles.length;
    markupLog.setAttribute("aria-disabled", String(!initialized));
    actions.hidden = running || removedIssue;
    const openEditor = !target && (onTitle || onSerial) && !locked;
    sourceButton.hidden = (target && target.articles.every(a=>a.rubricCode && a.pages && a.doi)) || onTitle || onSerial || locked;
    contentsButton.hidden = !target || locked || onSerial || onTitle || target.articles.every(a => a.rubricCode || a.rubricConflict);
    contentsButton.disabled = readingContents || differentCount;
    contentsButton.textContent = canFillContents(target)
      ? "Проставить рубрики из DOCX" : "Рубрики из содержания DOCX";
    primary.textContent = openEditor ? "Открыть источник сборника" : "Разметить сборник";
    primary.disabled = readingContents || !initialized || locked || (!target && !openEditor) || differentCount;
    rubrics.hidden = !target || !target.articles.some(article => article.rubricCode && !article.rubricConflict);
    rubrics.disabled = readingContents || !initialized || locked || noArticles || differentCount;
    panel.getElementById("repairRefs").hidden = !target?.articles.some(a=>a.originalReferences) || onTitle || onSerial || locked || differentCount;
    reviewsButton.hidden = onTitle || onSerial;
    reviewsButton.disabled = readingContents || !initialized || locked || !number();
    primary.title = !initialized ? "Читаю данные сборника."
      : locked ? "Сборник открыт только для чтения."
      : !target ? "Откройте источник или выберите HTM сборника."
      : differentCount ? "В Articulus больше статей, чем в подготовленном пакете." : "";
    audit.disabled = readingContents || !initialized;
    countPages.disabled = readingContents || !initialized;
    word.disabled = !initialized;
    pages.disabled = uploadPdf.disabled = !initialized || locked || noArticles;
    removeAll.disabled = !initialized || locked || noArticles;
    discard.hidden = running || !pendingPdfs.length;
    cancel.hidden = !running;
    cancel.disabled = stop;
    progress.hidden = !running;
  }

  function cancelCounters() {
    counterFetch?.abort();
    counterFetch = null;
  }

  function rememberCounters() {
    try {
      sessionStorage.setItem(countersKey, JSON.stringify({ at: countedAt, values: counters }));
    } catch {}
  }

  async function refreshCounters({ pdfOnly = false } = {}) {
    if (running) return;
    cancelCounters();
    const current = new AbortController();
    counterFetch = current;
    const readMarkup = !pdfOnly || counters.saved === null;
    let verified = false;
    function accept(value) {
      if (counterFetch !== current) return;
      verified = true;
      Object.assign(counters, value);
      updateButtons();
    }
    await Promise.allSettled([
      ...(readMarkup ? [window.MarkupAudit.countSaved({ projectId, issue: matchingIssue(), stage, signal: current.signal })
        .then(data => accept({ saved: data.saved, serverTotal: data.total }))] : []),
      window.MarkupPdf.countSaved(projectId, current.signal)
        .then(data => accept({ pdf: data.pdfs, fileTotal: data.total })),
    ]);
    if (counterFetch !== current) return;
    if (counters.serverTotal === 0 && counters.fileTotal === null) {
      counters.pdf = 0;
    }
    if (!status.textContent && knownEmpty()) show("Сначала создайте записи статей в выпуске.");
    if (!status.textContent && counters.saved === null && counters.pdf === null) {
      show("Сейчас не удалось прочитать счётчики Articulus.");
    }
    if (verified) {
      if (readMarkup) countedAt = Date.now();
      rememberCounters();
    }
    counterFetch = null;
    updateButtons();
  }

  async function selectModel() {
    const info = await window.MarkupQwen.status();
    if (!info.available) return null;
    return info.models.includes(info.defaultModel) ? info.defaultModel : info.models[0] || null;
  }

  async function retryModel(signal) {
    let reason = "Локальная Qwen недоступна.";
    for (const delay of [0, 1000, 2500, 4000, 6000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      signal.throwIfAborted();
      try {
        const model = await selectModel();
        if (model) return { model };
      } catch (error) {
        reason = error.message || reason;
      }
    }
    return { reason };
  }

  function ready(requireSource = true) {
    if (readOnly()) throw new Error("Выпуск открыт только для чтения.");
    if (requireSource && !projectMatches()) throw new Error("Журнал, год или номер открытого выпуска расходятся с пакетом.");
    if (dirty()) throw new Error("В редакторе есть несохранённые изменения. Проверьте их перед запуском.");
    if (!saveButton() || document.documentElement.dataset.journalAutopilotObserver !== "1") {
      throw new Error("Не загружены штатные инструменты записи Articulus.");
    }
  }

  function waitRequest(action, click, expectedId = null, afterResult = () => {}, expectedOrder = null) {
    return new Promise((resolve, reject) => {
      const eventName = "journal-autopilot:unit-result";
      const timer = setTimeout(() => {
        cleanup();
        reject(Object.assign(new Error("Articulus не вернул подтверждение вовремя."), { uncertain: true }));
      }, 25000);
      function cleanup() {
        clearTimeout(timer);
        document.removeEventListener(eventName, done);
      }
      function done(event) {
        let reply;
        try { reply = JSON.parse(event.detail); } catch { return; }
        if (reply.action !== action || (expectedId !== null && reply.unitId !== expectedId) ||
            (expectedOrder !== null && Number(reply.order) !== expectedOrder)) return;
        cleanup();
        if (!reply.ok) {
          const uncertain = !reply.error && (reply.status === 0 || reply.status === 408 || reply.status === 429 || reply.status >= 500);
          const message = reply.error || (reply.status === 0 ? "Ответ Articulus потерян (HTTP 0)."
            : `Articulus отклонил операцию (HTTP ${reply.status}).`);
          reject(Object.assign(new Error(message), { uncertain }));
          return;
        }
        try {
          afterResult();
          resolve();
        } catch (error) {
          reject(error);
        }
      }
      document.addEventListener(eventName, done);
      try { click(); } catch (error) { cleanup(); reject(error); }
    });
  }

  async function readSavedUnit(order, waitForRecord = false) {
    let result, failure;
    for (const delay of [0, 400, 1200]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        result = await window.MarkupAudit.readUnit(projectId, order, AbortSignal.timeout(10000));
        if (!waitForRecord || result.id) return result;
        failure = null;
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
    return result;
  }

  function restoreEditor(unit, order) {
    const nav = document.getElementById("unit_nav");
    const article = document.getElementById("nART");
    if (!nav || !article || !unit.id || typeof unit.navigator !== "string" || typeof unit.tree !== "string") {
      throw new Error(`Не удалось восстановить редактор статьи № ${order}.`);
    }
    const verified = document.createElement("template");
    verified.innerHTML = unit.navigator;
    const target = verified.content.querySelector("#a-unit-target");
    if (target?.dataset.unitid !== unit.id || Number(target?.dataset.uo) !== order) {
      throw new Error(`Навигатор Articulus вернул другую статью вместо № ${order}.`);
    }
    nav.innerHTML = unit.navigator;
    article.innerHTML = unit.tree;
    finishRecoveredSave();
  }

  function finishRecoveredSave() {
    saveButton().style.backgroundImage = 'url("/Content/images/_save.gif")';
    document.dispatchEvent(new Event("journal-autopilot:restore-editor"));
  }

  async function navigateExisting(order) {
    if (number() === order) return;
    if (!Number.isSafeInteger(order) || order < 1 || dirty()) {
      throw new Error(`Не нашёл статью № ${order}.`);
    }
    const previousId = unitId();
    const open = () => document.dispatchEvent(new CustomEvent("journal-autopilot:open-unit", { detail: String(order) }));
    if (order <= lastOrder()) {
      try {
        await waitRequest("/unit/getunituo", open, null, () => {
          if (number() !== order || !unitId() || unitId() === previousId) {
            throw Object.assign(new Error(`Редактор не открыл статью № ${order}.`), { uncertain: true });
          }
        }, order);
        return;
      } catch (error) {
        if (!error.uncertain || stop) throw error;
      }
    }
    const saved = await readSavedUnit(order, true);
    if (saved.id === previousId) throw new Error(`Articulus не подтвердил переход к статье № ${order}.`);
    restoreEditor(saved, order);
    recoveries.push(`Статья № ${order}: редактор восстановлен по записи Articulus.`);
  }

  function lastOrder() {
    const ordinals = [...document.querySelectorAll("#unit_nav a[href]")]
      .map(anchor => /^javascript:getUnitUO\((\d+)\)$/.exec(anchor.getAttribute("href")))
      .filter(Boolean).map(match => Number(match[1]));
    return Math.max(number(), ...ordinals);
  }

  async function loadRubrics() {
    const source = issue;
    const titles = new Map();
    for (const article of issue.articles) {
      if (article.rubricConflict || !/^\d{2}\.\d{2}\.\d{2}$/u.test(article.rubricCode || "")) continue;
      if (!titles.has(article.rubricCode) || !titles.get(article.rubricCode)) {
        titles.set(article.rubricCode, clean(article.rubricTitle));
      }
    }
    const entries = [...titles];
    for (let start = 0; start < entries.length; start += 4) {
      await Promise.all(entries.slice(start, start + 4).map(async ([code, titleFromSource]) => {
        const digits = code.replace(/\D/gu, "");
        const searches = [...new Set([code, digits, titleFromSource].filter(Boolean))].map(rubric => ({rubric,code:""}));
        searches.push({rubric:"",code:digits.slice(0,4)+"00"}, {rubric:"",code:digits});
        let error = "Нет точного совпадения в рубрикаторе Articulus.";
        for (const params of searches) {
          if (source !== issue) return;
          try {
            const response = await fetch("/Serial/FindRubricNeb", {
              method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
              headers: { "X-Requested-With": "XMLHttpRequest" },
              body: new URLSearchParams(params),
              signal: AbortSignal.timeout(6000),
            });
            if (!response.ok) {
              error = "Рубрикатор вернул HTTP " + response.status + ".";
              break;
            }
            const result = await response.json();
            if (!result.success || typeof result.data !== "string") continue;
            const parsed = new DOMParser().parseFromString(result.data, "text/html");
            const matches = new Set();
            for (const item of parsed.querySelectorAll(".rubname")) {
              const label = clean(item.textContent);
              const title = clean(item.title);
              if (!label) continue;
              if (!title && label.startsWith(code + " ")) {
                matches.add(label);
                continue;
              }
              if (!title) continue;
              if (/^(?:\d{6}|\d{2}\.\d{2}\.\d{2})$/u.test(title)) {
                if (title.replace(/\D/gu, "") === digits) matches.add(`${label} ${title}`);
                continue;
              }
              if (/^(?:\d{6}|\d{2}\.\d{2}\.\d{2})(?=\s|$)/u.exec(label)?.[0].replace(/\D/gu, "") === digits) {
                matches.add(`${label} ${title}`);
              }
            }
            if (source !== issue) return;
            if (matches.size === 1) {
              rubricNames.set(code, [...matches][0]);
              break;
            }
          } catch (reason) {
            error = "Не удалось прочитать рубрикатор. " + reason.message;
            break;
          }
        }
        for (const article of source.articles.filter(a => a.rubricCode === code)) {
          article.rubricError = rubricNames.has(code) ? "" : error;
        }
      }));
    }
  }

  function stage(article) {
    const fields = [];
    const branch = (id, name, elementId = "e00111") => ({ id, name, elementId });
    const lang = (id, code) => branch(id + code, "Язык " + code, "e10111");
    const add = (path, text, elementId = "e01111") => {
      const value = String(text || "").trim();
      if (value) fields.push({ path, value, elementId });
    };
    add([branch("n002", "Страницы"), branch("n002DAT")], article.pages);
    add([branch("n003", "Тип статьи"), branch("n003DAT")], "RAR", "e00111");
    const authorPath = index => [
      branch("n004", "Авторы"), branch("n004" + String(index + 1).padStart(3, "0"), `Автор ${index + 1}`),
    ];
    const supervisors = new Set();
    for (const [source, code] of [[article.ru, "RUS"], [article.en, "ENG"]]) {
      source.authors.forEach((author, index) => {
        const path = authorPath(index);
        const id = path[1].id;
        const base = [...path, lang(id, code)];
        for (const [suffix, name, field] of [
          ["A01", "Фамилия", "surname"], ["A02", "Имя Отчество", "initials"],
          ["A03", "Место работы", "organization"], ["A04", "Email", "email"],
        ]) {
          const fieldId = id + code + suffix;
          const text = field === "organization" ? window.MarkupSource.workplace(author[field]) : author[field];
          add([...base, branch(fieldId, name), branch(fieldId + "DAT")], text);
        }
        if (author.scientificSupervisor === true) supervisors.add(index);
      });
      for (const [id, name, values] of [
        ["n005", "Заглавие", [source.title]], ["n006", "Аннотация", [source.abstract]],
        ["n009", "Ключевые слова", source.keywords],
      ]) {
        for (const text of values) add([branch(id, name), lang(id, code), branch(id + code + "DAT")], text);
      }
    }
    for (const index of supervisors) {
      const path = authorPath(index);
      const role = "Научный руководитель";
      add([...path, branch(path[1].id + "A07DAT", role)], role, "e00111");
    }
    add([branch("n007", "Текст"), lang("n007", "RUS"), branch("n007RUSDAT")], article.body);
    for (const [code, name, text] of [
      ["802", "УДК", article.udc], ["803", "ББК", article.bbk],
      ["804", "DOI", article.doi], ["807", "EDN", article.edn],
    ]) {
      add([branch("n008", "Коды"), branch("n008" + code, name), branch("n008" + code + "DAT")], text);
    }
    const fundingLanguage = article.fundingLanguage ?? "RUS";
    add([branch("n018", "Финансирование"), lang("n018", fundingLanguage),
      branch("n018" + fundingLanguage + "DAT")], article.funding);
    for (const ref of article.references) add([branch("n010", "Ссылки"), branch("n010DAT")], ref);
    for (const [field, id, name] of [["received", "n014DT1", "Дата поступления"], ["accepted", "n014DT2", "Дата принятия"]]) {
      add([branch("n014", "Даты"), branch(id, name), branch(id + "DAT")], article.dates[field]);
    }
    if (!article.rubricConflict) {
      add([branch("n017", "Рубрики"), branch("n017DAT")], rubricNames.get(article.rubricCode), "e00111");
    }
    return fields.sort((a, b) => a.path[0].id.localeCompare(b.path[0].id));
  }

  function makeNode(spec, terminal, text, elementId) {
    const li = document.createElement("li");
    li.id = spec.id;
    li.className = "Node " + (terminal ? "ExpandLeaf" : "ExpandOpen");
    const expand = document.createElement("div");
    expand.className = "Expand";
    const content = document.createElement("div");
    content.className = "Content";
    const a = document.createElement("a");
    a.id = terminal ? elementId : spec.elementId;
    a.href = "#";
    a.className = "BiblElement";
    a.textContent = terminal ? (clean(text).length > 15 ? clean(text).slice(0, 15) + "…" : clean(text)) : spec.name;
    if (!terminal && spec.name.startsWith("Язык ")) {
      a.textContent = "Язык ";
      const bold = document.createElement("b");
      bold.textContent = spec.name.slice(5);
      a.append(bold);
    }
    content.append(a);
    li.append(expand, content);
    if (terminal) {
      const p = document.createElement("p");
      p.id = "p" + spec.id.slice(1);
      p.textContent = text.replace(/\r?\n+/g, "\x15");
      content.append(p);
    } else {
      const list = document.createElement("ul");
      list.className = "Container";
      if (spec.id === "n010") list.id = "ulRefWithNumOrder";
      li.append(list);
    }
    return li;
  }

  const workplace = id => /^n004\d{3}(?:RUS|ENG)A03DAT$/u.test(id);
  const articleTitle = article => article.ru.title || article.en.title;
  const primaryTitleSpec = article => article.ru.title
    ? { path: ["n005", "n005RUS", "n005RUSDAT"], text: article.ru.title }
    : { path: ["n005", "n005ENG", "n005ENGDAT"], text: article.en.title };

  function articlePresent(list, article, includeRubric = false, allowBlankWorkplaces = false) {
    const primary = primaryTitleSpec(article);
    const titles = existing(list, primary.path);
    if (!titles.length) return false;
    if (titles.length !== 1 || key(titles[0]) !== key(primary.text)) {
      throw new Error(`Статья № ${article.number} уже содержит другое заглавие.`);
    }
    const excluded = includeRubric ? ["n002", "n003"] : ["n002", "n003", "n017"];
    const checks = stage(article).filter(field => !excluded.includes(field.path[0].id));
    const groups = new Map();
    for (const field of checks) {
      const ids = field.path.map(x => x.id);
      const group = groups.get(ids.join("/")) || { ids, values: [] };
      group.values.push(clean(field.value));
      groups.set(ids.join("/"), group);
    }
    for (const { ids, values } of groups.values()) {
      let actual = existing(list, ids);
      if (workplace(ids.at(-1))) actual = actual.map(window.MarkupSource.workplace);
      if (allowBlankWorkplaces && workplace(ids.at(-1)) && !actual.some(Boolean)) continue;
      if (JSON.stringify(actual.map(window.MarkupAudit.comparable)) !== JSON.stringify(values.map(window.MarkupAudit.comparable))) {
        throw new Error(`Статья № ${article.number} заполнена частично или изменена. Проверьте поле ${ids[0]}.`);
      }
    }
    return true;
  }

  function appendField(list, field, replaceBlank = false) {
    let parent = list;
    field.path.forEach((spec, index) => {
      const terminal = index === field.path.length - 1;
      let node = terminal ? null : label(parent, spec.id)[0];
      if (!node) {
        if (terminal && replaceBlank) label(parent, spec.id).forEach(existing => {
          if (!value(existing)) existing.remove();
        });
        node = makeNode(spec, terminal, field.value, field.elementId);
        const higher = branches(parent).find(child => child.id.localeCompare(spec.id) > 0);
        parent.insertBefore(node, higher ?? null);
      }
      if (!terminal) parent = node.querySelector(":scope > ul");
    });
  }

  function prepareTree(list, article) {
    const copy = list.cloneNode(true);
    const allowed = new Set(["n002", "n003", "n012"]);
    if (branches(copy).some(child => !allowed.has(child.id))) {
      throw new Error(`В записи № ${article.number} уже есть поля разметки.`);
    }
    const fields = stage(article);
    for (const field of fields) {
      const [top] = field.path;
      if (allowed.has(top.id)) {
        const ids = field.path.map(part => part.id);
        const current = existing(copy, ids);
        if (current.some(Boolean)) continue;
        label(copy, top.id).forEach(node => node.remove());
      }
      appendField(copy, field);
    }
    if (!articlePresent(copy, article, true)) throw new Error("Не удалось сформировать дерево статьи.");
    return copy;
  }

  async function applyCurrent(article) {
    ready();
    const list = rootList();
    const id = unitId();
    if (!list || !id || number() !== article.number) throw new Error("Текущая статья изменилась во время разметки.");
    if (articlePresent(list, article)) return false;
    await saveTree(list, prepareTree(list, article), id, article.number);
    return true;
  }

  async function fillBlankWorkplaces(article) {
    const list = rootList();
    const missing = stage(article).filter(field => workplace(field.path.at(-1).id) &&
      !existing(list, field.path.map(part => part.id)).some(Boolean));
    if (!missing.length) return false;
    ready();
    if (number() !== article.number || !unitId()) throw new Error("Запись изменилась перед добавлением мест работы.");
    const copy = list.cloneNode(true);
    for (const field of missing) appendField(copy, field, true);
    articlePresent(copy, article);
    await saveTree(list, copy, unitId(), article.number);
    return true;
  }

  function treeState(list) {
    if (!list) return null;
    const fields = [];
    function collect(branch, path) {
      for (const node of branches(branch)) {
        const ids = [...path, node.id];
        const child = node.querySelector(":scope > ul");
        if (child) collect(child, ids);
        else {
          const paragraph = node.querySelector(":scope > .Content > p");
          const links = [...paragraph?.querySelectorAll("a[href]") ?? []].map(link => link.getAttribute("href"));
          fields.push([ids.join("/"), value(node), links]);
        }
      }
    }
    collect(list, []);
    return JSON.stringify(fields.sort((left, right) => left[0].localeCompare(right[0])));
  }

  async function saveTree(list, prepared, id, order) {
    const baseline = treeState(list);
    const expected = treeState(prepared);
    list.replaceWith(prepared);
    saveButton().style.backgroundImage = 'url("/Content/images/_save2.gif")';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await waitRequest("/unit/savetree", () => saveButton().click(), id, () => {
          if (unitId() !== id || number() !== order || dirty()) {
            throw Object.assign(new Error("Редактор не подтвердил сохранение текущей статьи."), { uncertain: true });
          }
        });
        return;
      } catch (error) {
        if (!error.uncertain) throw error;
        show(`Сверяю сохранение статьи № ${order} в Articulus…`);
        const saved = await readSavedUnit(order, true);
        if (saved.id !== id || number() !== order || unitId() !== id || rootList() !== prepared) {
          throw new Error(`Не удалось подтвердить, что открыта та же запись статьи № ${order}.`);
        }
        const savedList = [...saved.root.children].find(node => node.matches("ul.Container"));
        const actual = treeState(savedList);
        if (actual === expected) {
          finishRecoveredSave();
          recoveries.push(`Статья № ${order}: сохранение подтверждено повторным чтением после потери ответа.`);
          return;
        }
        if (actual !== baseline || attempt || stop || treeState(prepared) !== expected) {
          throw new Error(`Сохранение статьи № ${order} не подтверждено. Обновите статью и повторите разметку после сверки.`);
        }
        document.dispatchEvent(new Event("journal-autopilot:restore-editor"));
        recoveries.push(`Статья № ${order}: сохранение повторено после сверки прежнего состояния.`);
      }
    }
  }

  async function openFromTitle() {
    const firstSaved = await readSavedUnit(1);
    if (firstSaved.count) {
      sessionStorage.setItem(pendingKey, JSON.stringify({ projectId, time: Date.now() }));
      location.assign(`/Unit/Unit/${projectId}?uo=1`);
      return;
    }
    const first = document.getElementById("a-unit-plus");
    if (!first) throw new Error("В титуле отсутствует инструмент создания первой статьи.");
    sessionStorage.setItem(pendingKey, JSON.stringify({ projectId, time: Date.now() }));
    try {
      await waitRequest("/unit/addunit", () => first.click());
    } catch (error) {
      sessionStorage.removeItem(pendingKey);
      if (error.uncertain && !stop) {
        const saved = await readSavedUnit(1, true);
        if (saved.count === 1 && saved.id) {
          sessionStorage.setItem(pendingKey, JSON.stringify({ projectId, time: Date.now() }));
          location.assign(`/Unit/Unit/${projectId}?uo=1`);
          return;
        }
      }
      throw error;
    }
  }

  async function createNextArticle(order) {
    ready();
    const add = document.getElementById("a-unit-add");
    if (!add || number() + 1 !== order) throw new Error("Порядок статей в редакторе изменился.");
    const previous = unitId();
    try {
      await waitRequest("/unit/addunit", () => add.click(), null, () => {
        if (number() !== order || !unitId() || unitId() === previous) {
          throw Object.assign(new Error(`После создания не открылась статья № ${order}.`), { uncertain: true });
        }
      });
    } catch (error) {
      if (!error.uncertain || stop) throw error;
      show(`Проверяю, создана ли статья № ${order}…`);
      const saved = await readSavedUnit(order, true);
      if (saved.count !== order || !saved.id || saved.id === previous) {
        throw new Error(`Articulus не подтвердил создание статьи № ${order}. Нажмите «Разметить сборник» для новой сверки.`);
      }
      restoreEditor(saved, order);
      recoveries.push(`Статья № ${order}: использована уже созданная запись после потери ответа.`);
    }
  }

  async function fillRubrics(articles, written, missed) {
    if (!articles.length) return;
    show("Сверяю коды в рубрикаторе Articulus…");
    await rubricLoad;
    for (const [index, article] of articles.entries()) {
      if (stop) break;
      progress.value = index + 1;
      const field = stage(article).find(field => field.path[0].id === "n017");
      if (!field) continue;
      show(`Размечаю рубрики. Статья № ${article.number}…`);
      if (number() !== article.number) await navigateExisting(article.number);
      if (stop) break;
      ready();
      const list = rootList();
      const primary = primaryTitleSpec(article);
      const titles = existing(list, primary.path);
      if (!unitId() || number() !== article.number || titles.length !== 1 ||
          key(titles[0]) !== key(primary.text)) continue;
      if (!existing(list, ["n017", "n017DAT"]).some(Boolean)) {
        const copy = list.cloneNode(true);
        appendField(copy, field, true);
        await saveTree(list, copy, unitId(), article.number);
        if (!written.has(article.number)) written.set(article.number, { ...article, rubricsOnly: true });
      }
      missed.delete(article.number);
    }
  }

  async function fillIssue(written, rubricsOnly, modelChecks) {
    if (rubricsOnly && (onTitle || onSerial)) {
      sessionStorage.setItem(pendingKey, JSON.stringify({ projectId, time: Date.now(), rubricsOnly }));
      location.assign(`/Unit/Unit/${projectId}?uo=1`);
      return;
    }
    if (onSerial) {
      sessionStorage.setItem(pendingKey, JSON.stringify({ projectId, time: Date.now(), fromSerial: true }));
      location.assign(`/Project/Titul/${projectId}`);
      return;
    }
    if (onTitle) {
      show("Открываю первую статью…");
      await openFromTitle();
      return;
    }
    if (!number() || !rootList()) throw new Error("Откройте первую статью выпуска.");
    if (number() !== 1) {
      show("Открываю первую статью…");
      await navigateExisting(1);
    }
    const total = issue.articles.length;
    const last = (await readSavedUnit(1, true)).count;
    if (last > total) throw new Error("В проекте больше статей, чем в пакете. Требуется сверка состава.");
    if (rubricsOnly) {
      await rubricLoad;
      if (issue.articles.some(a => a.rubricError)) rubricLoad = loadRubrics();
      const candidates = issue.articles.filter(article => article.number <= last && article.rubricCode && !article.rubricConflict);
      await fillRubrics(candidates, written, new Set());
      completed = written.size;
      return;
    }
    const missedRubrics = new Set();
    const rubricFollowup = [];
    let saved = 0;
    let toCheck = 0;
    let processed = 0;
    let model = null;
    let unavailable = "";
    let nextProbe = 0;
    let modelQueue = Promise.resolve();

    function report() {
      const count = `Сохранено сейчас: ${saved}.`;
      const confirmed = [...modelChecks.values()].reduce((sum, check) => sum + (check.confirmed?.length ?? 0), 0);
      const modelText = toCheck ? ` Подтверждено полей Qwen: ${confirmed}. Обработано в очереди: ${processed} из ${toCheck} статей.` : "";
      if (stop) show(`Остановлено. ${count}${modelText}`);
      else if (writing) show(`Статья ${Math.min(completed + 1, total)} из ${total}. ${count}`);
      else if (processed < toCheck) show(`${count}${modelText}`);
      else {
        const rubrics = missedRubrics.size ? ` Рубрик для сверки: ${missedRubrics.size}.` : "";
        show(`Готово. Обработано ${completed} из ${total}. ${count}${modelText}${rubrics}`);
      }
    }

    function enqueue(article) {
      toCheck++;
      const task = modelQueue.then(async () => {
        if (stop) return null;
        const controller = new AbortController();
        inference = controller;
        try {
          if (!model && Date.now() >= nextProbe) {
            const available = await retryModel(controller.signal);
            controller.signal.throwIfAborted();
            model = available.model;
            unavailable = available.reason;
            if (!model) nextProbe = Date.now() + 15000;
          }
          if (!model) {
            modelChecks.set(article.number, { error: unavailable });
            return null;
          }
          const result = await window.MarkupQwen.analyze(article, model, controller.signal);
          modelChecks.set(article.number, { model, confirmed: result.confirmed, review: result.review,
            extraFields: result.extraFields });
          return result;
        } catch (error) {
          if (!stop) {
            modelChecks.set(article.number, { model, error: error.message || "Qwen не вернула результат." });
            model = null;
            nextProbe = 0;
          }
          return null;
        } finally {
          inference = null;
          processed++;
          if (!writing && !stop) report();
        }
      });
      modelQueue = task.then(() => {});
      return task;
    }

    try {
      for (const article of issue.articles) {
        if (stop) break;
        const order = article.number;
        report();
        if (order <= last && number() !== order) await navigateExisting(order);
        if (stop) break;
        const present = order <= last && articlePresent(rootList(), article, false, true);
        if (present) {
          modelChecks.set(order, { skipped: "Статья уже размечена. Сверка Qwen в этом запуске не выполнялась." });
          if (await fillBlankWorkplaces(article)) {
            written.set(order, article);
            saved++;
          }
        } else {
          if (order > last) await createNextArticle(order);
          if (stop) break;
          const hasExtraEvidence = !issue.caption && Boolean(article.evidence?.extra?.length);
          const verification = hasExtraEvidence ? enqueue(article) : null;
          const parsed = verification ? await verification : null;
          if (stop) break;
          const prepared = parsed?.article ?? article;
          if (await applyCurrent(prepared)) {
            written.set(order, prepared);
            saved++;
            if (counters.saved !== null) counters.saved++;
            updateButtons();
          }
          if (!issue.caption && !verification && !stop) enqueue(article);
        }
        if (!existing(rootList(), ["n017", "n017DAT"]).some(Boolean)) {
          missedRubrics.add(order);
          if (article.rubricCode && !article.rubricConflict) rubricFollowup.push(article);
        }
        completed++;
        progress.value = completed;
      }
      if (!stop) await fillRubrics(rubricFollowup, written, missedRubrics);
      writing = false;
      if (completed === total) {
        counters.saved = total;
        counters.serverTotal = total;
        updateButtons();
      }
      report();
      await modelQueue;
      report();
    } catch (error) {
      stop = true;
      inference?.abort();
      throw error;
    }
  }

  function showLog(file, link = log) {
    if (link.href.startsWith("blob:")) URL.revokeObjectURL(link.href);
    link.href = file.url;
    link.download = file.name;
    link.hidden = false;
  }

  function displayTextLog(report, link) {
    const url = URL.createObjectURL(new Blob(["\uFEFF", report.text], { type: "text/plain;charset=utf-8" }));
    showLog({ url, name: report.name }, link);
  }

  async function saveTextLog(text, kind, link, at = new Date()) {
    const stamp = at.toISOString().slice(0, 19).replace(/:/gu, "-");
    const report = { text, name: `Articulus-${projectId}-${kind}-${stamp}.txt` };
    displayTextLog(report, link);
    if (link !== markupLog) return;
    const response = await chrome.runtime.sendMessage({ type: "journal-autopilot/save-markup-report", report })
      .catch(() => null);
    markupLog.title = response && !response.error ? "" : "Этот отчёт доступен в открытой вкладке.";
  }

  function confirmRemoval(plan) {
    removalSummary.textContent = `Проект № ${projectId}. Статей: ${plan.units.length}. Файлов статей: ${plan.files.length}. Отменить удаление после записи нельзя.`;
    removalProject.value = "";
    confirmRemove.disabled = true;
    removalDialog.returnValue = "";
    removalDialog.showModal();
    return new Promise(resolve => {
      removalDialog.addEventListener("close", () => {
        resolve(removalDialog.returnValue === "remove" && removalProject.value.trim() === projectId);
      }, { once: true });
    });
  }

  removalProject.addEventListener("input", () => {
    confirmRemove.disabled = removalProject.value.trim() !== projectId;
  });

  async function runRemoval() {
    if (running || removedIssue || readOnly()) return;
    if (dirty()) {
      show("В открытой статье есть несохранённые изменения. Сначала сохраните или отмените их.");
      return;
    }
    cancelCounters();
    removalAbort = new AbortController();
    const signal = removalAbort.signal;
    const entries = [`Журнал удаления Articulus. Проект № ${projectId}.`];
    let confirmed = false;
    running = true;
    stop = false;
    updateButtons();
    progress.hidden = true;
    try {
      show("Проверяю список статей и файлов…");
      if (!navigator.locks) throw new Error("Браузер не предоставляет блокировку параллельных операций.");
      await navigator.locks.request(`journal-autopilot:${projectId}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Сборник уже обрабатывается в другой вкладке.");
        const plan = await window.MarkupPdf.readRemovalPlan(projectId);
        signal.throwIfAborted();
        if (!plan.units.length) {
          show("В сборнике нет статей для удаления.");
          return;
        }
        confirmed = await confirmRemoval(plan);
        if (!confirmed) {
          show("Удаление отменено.");
          return;
        }
        if (dirty()) throw new Error("В открытой статье появились несохранённые изменения.");
        writing = true;
        entries.push(`Подтверждённый список: ${plan.units.length} статей и ${plan.files.length} файлов.`);
        await window.MarkupPdf.removeArticles(projectId, plan, signal, show, entries);
        counters = { saved: 0, serverTotal: 0, pdf: 0, fileTotal: 0 };
        countedAt = Date.now();
        rememberCounters();
        removedIssue = true;
        pendingPdfs = [];
        pagesView.hidden = true;
        afterRemoval.href = `/Project/Titul/${projectId}`;
        afterRemoval.hidden = false;
        entries.push("Сервер подтвердил, что в сборнике больше нет статей и их файлов.");
        show(`В Articulus удалено статей: ${plan.units.length}. Файлов: ${plan.files.length}.`);
      });
    } catch (error) {
      const message = signal.aborted ? "Удаление остановлено." : `Операция прервана. ${error.message}`;
      entries.push(message);
      show(message);
    } finally {
      if (confirmed) await saveTextLog(entries.join("\r\n"), "удаление", removalLog);
      removalAbort = null;
      writing = false;
      running = false;
      updateButtons();
      if (!removedIssue) void refreshCounters();
    }
  }

  removeAll.addEventListener("click", runRemoval);

  function saveInterruptedLog(written, message, modelChecks) {
    const rows = [`Журнал разметки Articulus. Проект № ${projectId}`, message, ...recoveries,
      "Ниже приведены значения, отправку которых подтвердил Articulus. Для сверки сохранённых данных запустите проверку сборника."];
    for (const [order, article] of written) {
      rows.push("", `${order}. ${articleTitle(article)}`, `  Исходный документ: ${article.file}`);
      for (const field of stage(article)) {
        if (article.rubricsOnly && field.path[0].id !== "n017") continue;
        rows.push(`  ${field.path.map(part => part.name).filter(Boolean).join(" / ")}: ${JSON.stringify(field.value)}`);
      }
    }
    for (const [order, check] of modelChecks) {
      rows.push("", `Статья № ${order}. Сверка Qwen`, ...window.MarkupAudit.modelLines(check));
    }
    return saveTextLog(rows.join("\r\n"), "разметка", markupLog);
  }

  async function reviewSaved(result, modelChecks, signal) {
    const rows = result.rows.filter(row => row.status === "Проверена" && row.fields?.some(field =>
      /^n(?:004|005|006|009|017)/iu.test(field.id) && field.saved?.length));
    if (!rows.length) return;
    show("Проверяю доступность локальной Qwen…");
    const available = await retryModel(signal);
    for (const [index,row] of rows.entries()) {
      if (signal.aborted) break;
      const article = result.issue.articles[row.number-1];
      if (!available.model) {
        modelChecks.set(row.number, {error:available.reason});
        continue;
      }
      show("Qwen сверяет сохранённые поля. Статья " + (index+1) + " из " + rows.length + ".");
      try {
        const check = await window.MarkupQwen.reviewSaved(article,row,available.model,signal);
        modelChecks.set(row.number,check);
        if (check.review.length) row.notes.push({level:"Сверить",field:"Qwen",message:check.review.join(", ")});
      } catch (error) {
        if (signal.aborted) break;
        modelChecks.set(row.number,{error:error.message});
      }
    }
  }

  async function auditIssue(written, downloadSnapshot = false, modelChecks = new Map()) {
    if (stop) return;
    auditAbort = new AbortController();
    progress.value = 0;
    show("Читаю сохранённые статьи Articulus…");
    try {
      const result = await window.MarkupAudit.run({
        projectId, issue: matchingIssue(), stage, signal: auditAbort.signal,
        caption: document.getElementById("caption")?.textContent ?? "",
        progress: (current, total) => {
          progress.value = current;
          show(`Проверяю сохранённые статьи: ${current} из ${total}.`);
        },
      });
      if (result.issue && !onSerial && !downloadSnapshot && !result.stopped) {
        try {
          await reviewSaved(result,modelChecks,auditAbort.signal);
        } catch (error) {
          if (!auditAbort.signal.aborted) throw error;
        }
        result.stopped ||= auditAbort.signal.aborted;
      }
      const stats = window.MarkupAudit.summarize(result);
      if (written) result.notes.push(...recoveries);
      if (!result.stopped && result.serverCount === stats.checked) {
        counters = {
          saved: result.rows.filter(row => row.saved).length,
          serverTotal: result.serverCount,
          pdf: result.files?.pdfs ?? (result.serverCount === 0 ? 0 : null),
          fileTotal: result.files?.total ?? null,
        };
        countedAt = Date.now();
        rememberCounters();
        confirmedByAudit = true;
        updateButtons();
      }
      const kind = written ? "разметка" : downloadSnapshot ? "снимок-разметки" : "проверка";
      const text = window.MarkupAudit.text(result, written?.keys(), downloadSnapshot, modelChecks);
      await saveTextLog(text, kind, written || downloadSnapshot ? markupLog : auditLog, result.at);
      if (downloadSnapshot) markupLog.click();
      const prefix = result.stopped ? "Проверка остановлена" : "Проверка завершена";
      const verified = [...modelChecks.values()].filter(check => check.saved);
      const confirmed = verified.reduce((sum, check) => sum + check.confirmed.length, 0);
      const modelText = modelChecks.size ? ` Qwen сверила статей: ${verified.length}/${stats.checked}. Подтверждено полей: ${confirmed}.` : "";
      show(`${prefix}. Проверено ${stats.checked} из ${result.expectedCount}. Ошибок: ${stats.errorCount}. Замечаний: ${stats.reviewCount}.${modelText}`);
    } finally {
      auditAbort = null;
    }
  }

  const referenceList = list => existing(list,["n010","n010DAT"]);
  const sameRefs = (a,b) => a.length===b.length && a.every((r,i)=>
    clean(r).replace(/[‐‑‒–—−]/gu,"-")===clean(b[i]).replace(/[‐‑‒–—−]/gu,"-"));
  function verifyRefSource(list,article) {
    const primary=primaryTitleSpec(article);
    const titles=existing(list,primary.path);
    if (titles.length!==1 || key(titles[0])!==key(primary.text)) throw Error("Не совпало заглавие № "+article.number);
    const refs=referenceList(list);
    if (sameRefs(refs,article.references)) return false;
    if (!sameRefs(refs,article.originalReferences)) throw Error("Список № "+article.number+" менялся вручную. Нужна сверка.");
    return true;
  }
  async function repairReferences() {
    const todo=[];
    const savedList = unit=>[...unit.root.children].find(n=>n.matches("ul.Container"));
    for (const a of issue.articles.filter(a=>a.originalReferences)) {
      if (stop) return;
      const unit=await readSavedUnit(a.number);
      if (unit.id && verifyRefSource(savedList(unit),a)) todo.push({a,id:String(unit.id)});
    }
    if (!todo.length) return show("Нет разрывов для исправления в сохранённых статьях.");
    const preview=todo.map(({a})=>"№ "+a.number+" ("+a.originalReferences.length+" → "+a.references.length+")").join(", ");
    if (!confirm("Исправить только списки ссылок? "+preview)) return show("Изменения отменены.");
    const done=[];
    for (const {a,id} of todo) {
      if (stop) break;
      ready();
      if (number()!==a.number) await navigateExisting(a.number);
      ready();
      const list=rootList();
      if (String(unitId())!==id || !verifyRefSource(list,a)) throw Error("Изменилась статья № "+a.number);
      const copy=list.cloneNode(true);
      const nodes=[...copy.querySelectorAll(':scope > li[id="n010"] > ul > li[id="n010DAT"]')];
      const groups=window.MarkupSource.referenceGroups(nodes.map(value));
      if (!sameRefs(groups.map(g=>g.text),a.references)) throw Error("Не совпала структура ссылок № "+a.number);
      const keep=new Set(groups.map(g=>g.first));
      for (const g of groups) if (g.first!==g.last) {
        const node=nodes[g.first];
        const p=node.querySelector(":scope > .Content > p");
        if (p.querySelector("a")) throw Error("Есть вложенная гиперссылка в № "+a.number);
        p.textContent=g.text;
        node.querySelector(":scope > .Content > a").textContent=g.text.slice(0,15)+"…";
      }
      nodes.forEach((node,i)=>{if (!keep.has(i)) node.remove();});
      if (!sameRefs(referenceList(copy),a.references)) throw Error("Проверка ссылок не пройдена.");
      const fresh=await readSavedUnit(a.number);
      ready();
      if (stop) break;
      if (String(fresh.id)!==id || list!==rootList() || treeState(savedList(fresh))!==treeState(list)) throw Error("Данные изменились перед сохранением № "+a.number);
      const expected=treeState(copy);
      await saveTree(list,copy,unitId(),a.number);
      const check=await readSavedUnit(a.number,true);
      if (String(check.id)!==id || expected!==treeState(savedList(check))) throw Error("Проверьте результат записи № "+a.number);
      done.push(a.number+" ("+a.references.length+")");
      completed=done.length;
    }
    show((stop?"Остановлено. ":"")+"Ссылки сохранены и проверены: "+done.join(", "));
  }
  panel.getElementById("repairRefs").addEventListener("click",()=>run({refsOnly:true}));

  async function run({ refsOnly = false, checkOnly = false, downloadSnapshot = false, rubricsOnly = false } = {}) {
    if (running || !initialized || (!checkOnly && (!matchingIssue() || readOnly()))) return;
    cancelCounters();
    confirmedByAudit = false;
    running = true;
    writing = !checkOnly;
    stop = false;
    completed = 0;
    recoveries = [];
    progress.value = 0;
    const written = new Map();
    const modelChecks = new Map();
    show(checkOnly ? "Начинаю проверку…" : rubricsOnly ? "Начинаю разметку рубрик…" : "Начинаю разметку…");
    updateButtons();
    try {
      if (!navigator.locks) throw new Error("Браузер не предоставляет блокировку параллельных запусков.");
      await navigator.locks.request(`journal-autopilot:${projectId}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Этот выпуск уже обрабатывается в другой вкладке.");
        if (checkOnly) {
          await auditIssue(undefined, downloadSnapshot);
          return;
        }
        ready();
        if (refsOnly) return repairReferences();
        await fillIssue(written, rubricsOnly, modelChecks);
        if (!onTitle && !onSerial) {
          if (!stop) {
            await auditIssue(written, false, modelChecks);
            if (rubricsOnly) show(`Добавлено рубрик: ${written.size}. ${status.textContent}`);
          }
          else await saveInterruptedLog(written, "Разметка остановлена пользователем.", modelChecks);
        }
      });
    } catch (error) {
      const message = `Остановлено после ${completed} подтверждённых статей. ${error.message}`;
      if (!checkOnly) await saveInterruptedLog(written, message, modelChecks);
      show(message);
    } finally {
      writing = false;
      running = false;
      updateButtons();
      if (!confirmedByAudit) void refreshCounters();
    }
  }

  markupLog.addEventListener("click", async event => {
    if (markupLog.download) return;
    event.preventDefault();
    if (!initialized || running || loadingMarkupLog) return;
    loadingMarkupLog = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: "journal-autopilot/read-markup-report" })
        .catch(() => null);
      if (markupLog.download) {
        markupLog.click();
      } else if (response?.report) {
        displayTextLog(response.report, markupLog);
        markupLog.click();
      } else {
        await run({ checkOnly: true, downloadSnapshot: true });
      }
    } finally {
      loadingMarkupLog = false;
    }
  });

  for (const event of ["click", "keydown"]) {
    document.addEventListener(event, e => {
      if (writing && e.isTrusted && !e.composedPath().includes(host)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  }
  reviewsButton.addEventListener("click",()=>{
    if (running || readOnly()) return;
    reviewFolder.value="";
    reviewFolder.click();
  });

  reviewFolder.addEventListener("change",async()=>{
    const files = [...reviewFolder.files].filter(file=>/\.html?$/iu.test(file.name) && !file.name.startsWith("~$"));
    if (running || readOnly()) return;
    if (!files.length) {show("В папке нет рецензий HTM или HTML.");return;}
    const review = window.MarkupReviews;
    const records = [];
    let message = "";
    let selected = [];
    let saved = 0;
    let skipped = 0;
    let confirmed = false;
    cancelCounters();
    running = true;
    stop = false;
    recoveries = [];
    progress.max = files.length;
    progress.value = 0;
    updateButtons();
    try {
      ready(false);
      const parsed = [];
      for (const file of files) {
        if (stop) break;
        try { parsed.push(await review.parse(file)); }
        catch (error) { throw Error(file.name+". "+error.message); }
      }
      if (stop) throw Error("Чтение остановлено.");
      const articles = [];
      for (let order=1;order<=files.length;order++) {
        if (stop) throw Error("Чтение остановлено.");
        show("Сверяю рецензию "+order+" из "+files.length+" с Articulus.");
        const unit = await readSavedUnit(order,true);
        if (unit.count!==files.length || !unit.root) throw Error("Статей в Articulus: "+unit.count+". Рецензий в папке: "+files.length+".");
        articles.push({...review.article(unit.root,order,unit.id),root:unit.root});
        progress.value = order;
      }
      selected = review.match(parsed,articles);
      for (const item of selected) {
        item.done = !review.missing(item.root,item,item.id).length;
        delete item.root;
      }
      if (stop || !await review.preview(panel,selected)) {show("Загрузка рецензий отменена.");return;}
      confirmed = true;
      writing = true;
      progress.value = 0;
      await navigator.locks.request("journal-autopilot:"+projectId,{ifAvailable:true},async lock=>{
        if (!lock) throw Error("Сборник уже обрабатывается в другой вкладке.");
        for (const item of selected) {
          if (stop) break;
          ready(false);
          show("Рецензия "+item.order+" из "+selected.length+".");
          if (number()!==item.order) await navigateExisting(item.order);
          if (stop) break;
          ready(false);
          const list = rootList();
          const unit = await readSavedUnit(item.order,true);
          if (stop) break;
          const remote = [...unit.root.children].find(node=>node.matches("ul.Container"));
          if (number()!==item.order || unitId()!==item.id || unit.id!==item.id || unit.count!==selected.length ||
              list!==rootList() || dirty() || !remote || treeState(remote)!==treeState(list)) {
            throw Error("Статья № "+item.order+" изменилась. Обновите редактор и повторите сверку.");
          }
          const missing = review.missing(list,item,unitId());
          if (missing.length) {
            const copy = list.cloneNode(true);
            for (const field of missing) {
              if (field.replaceId) copy.querySelector("#"+field.replaceId).remove();
              appendField(copy,field,true);
            }
            if (review.missing(copy,item,unitId()).length) throw Error("Не удалось собрать рецензию № "+item.order+".");
            await saveTree(list,copy,item.id,item.order);
            const checked = await readSavedUnit(item.order,true);
            if (!checked.root || review.missing(checked.root,item,checked.id).length) {
              throw Error("Сохранение рецензии № "+item.order+" не подтверждено.");
            }
            saved++;
          } else skipped++;
          records.push("",item.order+". "+item.title,item.file,missing.length ? "Запись подтверждена" : "Уже записана",
            "Рецензент: "+item.surname+" "+item.initials,"Место работы: "+(item.organization || "—"),
            ...(item.short ? ["Сокращение в подписи: "+item.short] : []),
            ...(item.unresolved ? ["Проверьте сокращение организации."] : []),item.text.replaceAll("@@","\n"));
          progress.value = item.order;
        }
      });
      message = (stop ? "Остановлено. " : "Готово. ")+"Записано: "+saved+". Уже было: "+skipped+".";
    } catch (error) {
      message = error.message+" Подтверждено: "+(saved+skipped)+".";
    } finally {
      running = false;
      writing = false;
      updateButtons();
      if (message) show(message);
      if (confirmed || message) {
        await saveTextLog(["Рецензии. Проект "+projectId,message,...records,...recoveries].join("\r\n"),
          "рецензии",panel.getElementById("review-log"));
      }
    }
  });

  async function startPdf(attach) {
    if (running) return;
    if (!pendingPdfs.length) {
      pdfJob.choose(attach);
      return;
    }
    if (await pdfJob.submit(pendingPdfs, attach) && attach) {
      pendingPdfs = [];
      updateButtons();
    }
  }

  primary.addEventListener("click", () => {
    if (!matchingIssue() && (onTitle || onSerial)) {
      location.assign(`/Unit/Unit/${projectId}?uo=1`);
      return;
    }
    void run();
  });
  rubrics.addEventListener("click", () => run({ rubricsOnly: true }));
  pages.addEventListener("click", () => startPdf(false));
  uploadPdf.addEventListener("click", () => startPdf(true));
  audit.addEventListener("click", () => run({ checkOnly: true }));

  async function copyToClipboard(text, button, doneLabel = "Скопировано") {
    const prev = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;opacity:0";
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    button.textContent = doneLabel;
    setTimeout(() => { if (button.textContent === doneLabel) button.textContent = prev; }, 1200);
  }

  function renderPagePlan() {
    if (!pagePlanState) return;
    const calc = window.MarkupPdf.computeRanges(pagePlanState.items, pagePlanState.startPage);
    pagePlanState.calculated = calc;
    const totalFiles = calc.rows.length;
    const unreadable = calc.rows.filter(r => r.error).length;
    const rangeSummary = calc.totalPages ? ` · ${calc.startPage}–${calc.endPage} (${calc.totalPages} стр.)` : "";
    pagesDialogTitle.textContent = `Подсчёт страниц по PDF · ${totalFiles} файл(ов)${rangeSummary}`;
    const serverRows = pagePlanState.serverRows;
    const targetIssue = matchingIssue();
    const writableCount = Math.min(calc.rows.length, serverRows.length);
    const notes = [];
    let warn = false;
    if (unreadable) {
      notes.push(`Не прочитано PDF: ${unreadable}.`);
      warn = true;
    }
    if (pagePlanState.captionTo && calc.totalPages && calc.endPage !== pagePlanState.captionTo) {
      notes.push(`В карточке выпуска указано до стр. ${pagePlanState.captionTo}, по PDF получается ${calc.endPage}.`);
      warn = true;
    }
    if (pagePlanState.readOnly) {
      notes.push("Выпуск открыт только для чтения — доступно копирование вручную.");
    } else if (!serverRows.length) {
      notes.push("В Articulus пока нет созданных статей — скопируйте диапазоны вручную или сначала разметьте сборник.");
    } else if (serverRows.length !== calc.rows.length) {
      notes.push(`В Articulus статей: ${serverRows.length}, файлов PDF: ${calc.rows.length}. При подтверждении обновятся статьи 1–${writableCount}.`);
      warn = true;
    } else {
      notes.push(pagePlanState.matchedByArticulus
        ? "Файлы сопоставлены со статьями выпуска. Проверьте диапазоны и нажмите «Записать в Articulus» или скопируйте вручную."
        : "Файлы отсортированы по имени. При необходимости измените порядок стрелками ↑/↓ перед записью.");
    }
    pagesNote.textContent = notes.join(" ");
    pagesNote.classList.toggle("is-warn", warn);

    pagesTbody.textContent = "";
    calc.rows.forEach((row, index) => {
      const tr = document.createElement("tr");
      const numTd = document.createElement("td");
      numTd.className = "col-num";
      const up = document.createElement("button");
      up.type = "button";
      up.className = "mini-btn";
      up.textContent = "↑";
      up.title = "Переместить выше";
      up.disabled = index === 0;
      up.addEventListener("click", () => {
        const items = pagePlanState.items;
        [items[index - 1], items[index]] = [items[index], items[index - 1]];
        renderPagePlan();
      });
      const down = document.createElement("button");
      down.type = "button";
      down.className = "mini-btn";
      down.textContent = "↓";
      down.title = "Переместить ниже";
      down.disabled = index === calc.rows.length - 1;
      down.addEventListener("click", () => {
        const items = pagePlanState.items;
        [items[index], items[index + 1]] = [items[index + 1], items[index]];
        renderPagePlan();
      });
      numTd.append(document.createTextNode(`${row.order} `), up, document.createTextNode(" "), down);

      const fileTd = document.createElement("td");
      fileTd.className = "col-file";
      const nameSpan = document.createElement("span");
      nameSpan.className = "file-name";
      nameSpan.textContent = row.name;
      nameSpan.title = row.name;
      fileTd.append(nameSpan);
      const serverRow = serverRows[index];
      const art = targetIssue?.articles[index];
      const hintText = art ? articleTitle(art) : (serverRow?.aliases?.[0] || "");
      if (hintText) {
        const hint = document.createElement("span");
        hint.className = "art-hint";
        hint.textContent = hintText;
        hint.title = hintText;
        fileTd.append(hint);
      }

      const countTd = document.createElement("td");
      countTd.className = "col-count";
      countTd.textContent = row.error ? "—" : String(row.count);

      const rangeTd = document.createElement("td");
      rangeTd.className = "col-range";
      if (row.error) {
        const err = document.createElement("span");
        err.className = "err-text";
        err.textContent = row.error;
        rangeTd.append(err);
      } else {
        const val = document.createElement("span");
        val.className = "range-val";
        val.textContent = row.range;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "mini-btn";
        copyBtn.textContent = "Коп.";
        copyBtn.title = `Скопировать ${row.range}`;
        copyBtn.addEventListener("click", () => void copyToClipboard(row.range, copyBtn, "✓"));
        rangeTd.append(val, document.createTextNode(" "), copyBtn);
      }

      const savedTd = document.createElement("td");
      savedTd.className = "col-saved";
      savedTd.textContent = serverRow ? (serverRow.pages || "—") : "нет статьи";

      tr.append(numTd, fileTd, countTd, rangeTd, savedTd);
      pagesTbody.append(tr);
    });

    const targetRows = calc.rows.slice(0, writableCount);
    const hasUnreadableTarget = targetRows.some(r => !r.count || !r.range);
    const canWrite = !pagePlanState.readOnly && writableCount > 0 && !hasUnreadableTarget && Boolean(pagePlanState.endpoint);
    pagesApply.disabled = !canWrite;
    pagesApply.textContent = writableCount > 0 && writableCount < calc.rows.length
      ? `Записать в Articulus (1–${writableCount})`
      : writableCount > 0 ? `Записать в Articulus (${writableCount})` : "Записать в Articulus";
  }

  pagesStartInput.addEventListener("input", () => {
    if (!pagePlanState) return;
    const value = Number(pagesStartInput.value);
    if (Number.isSafeInteger(value) && value >= 1) {
      pagePlanState.startPage = value;
      renderPagePlan();
    }
  });
  pagesCopyRanges.addEventListener("click", () => {
    const rows = pagePlanState?.calculated?.rows || [];
    const text = rows.map(r => r.range || "—").join("\n");
    if (text) void copyToClipboard(text, pagesCopyRanges);
  });
  pagesCopyTable.addEventListener("click", () => {
    const rows = pagePlanState?.calculated?.rows || [];
    const text = rows.map(r => `${r.order}\t${r.name}\t${r.count || 0}\t${r.range || "—"}`).join("\n");
    if (text) void copyToClipboard(text, pagesCopyTable);
  });
  pagesCancel.addEventListener("click", () => pagesDialog.close("cancel"));
  pagesPickOther.addEventListener("click", () => {
    pagesDialog.close("pick");
    countPagesFolder.value = "";
    countPagesFolder.click();
  });
  pagesApply.addEventListener("click", async () => {
    if (!pagePlanState || running || pagesApply.disabled) return;
    const state = pagePlanState;
    const calc = state.calculated;
    const writableCount = Math.min(calc.rows.length, state.serverRows.length);
    const rowsToSave = calc.rows.slice(0, writableCount).map((row, idx) => ({
      ...row,
      unitId: state.serverRows[idx].unitId,
    }));
    pagesDialog.close("apply");
    cancelCounters();
    pageCountAbort = new AbortController();
    running = true;
    stop = false;
    updateButtons();
    progress.hidden = true;
    try {
      if (!navigator.locks) throw new Error("Браузер не предоставляет блокировку параллельных операций.");
      await navigator.locks.request(`journal-autopilot:${projectId}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Выпуск уже обрабатывается в другой вкладке.");
        const report = await window.MarkupPdf.applyPagePlan({
          projectId,
          endpoint: state.endpoint,
          rows: rowsToSave,
          startPage: calc.startPage,
          captionTo: state.captionTo,
          signal: pageCountAbort.signal,
          progress: show,
        });
        showLog(window.MarkupPdf.exportReport(report));
        const stopped = report.messages.find(message => message.startsWith("Остановка:"));
        const result = `Страницы подтверждены в Articulus для ${report.verified} из ${report.rows.length} статей.`;
        show([stopped || result, report.warning].filter(Boolean).join(" "));
        if (!stopped && report.rows.length && report.verified === report.rows.length) {
          pagesView.href = `/Serial/Pages/${projectId}`;
          pagesView.hidden = false;
          const tableIsCurrent = /^\/Serial\/Pages\//iu.test(location.pathname) &&
            document.querySelectorAll(".pgs[id]").length >= report.rows.length && report.rows.every(row =>
              window.MarkupPdf.sameRange(document.getElementById(`pg_${row.unitId}`)?.textContent, row.actual));
          if (!tableIsCurrent) void chrome.runtime.sendMessage({ type: "journal-autopilot/open-pages" }).catch(() => {});
        }
      });
    } catch (error) {
      show(error.message);
    } finally {
      pageCountAbort = null;
      running = false;
      updateButtons();
      void refreshCounters();
    }
  });

  countPages.addEventListener("click", () => {
    if (running || readingContents) return;
    countPagesFolder.value = "";
    countPagesFolder.click();
  });
  countPagesFolder.addEventListener("change", async () => {
    const files = [...countPagesFolder.files];
    countPagesFolder.value = "";
    if (!files.length || running) return;
    pageCountAbort = new AbortController();
    running = true;
    stop = false;
    updateButtons();
    progress.hidden = true;
    try {
      const state = await window.MarkupPdf.countFolder({
        projectId, files, issue: matchingIssue(), signal: pageCountAbort.signal, progress: show,
      });
      pagePlanState = state;
      pagesStartInput.value = String(state.startPage);
      renderPagePlan();
      show("");
      pagesDialog.showModal();
    } catch (error) {
      show(error.message);
    } finally {
      pageCountAbort = null;
      running = false;
      updateButtons();
    }
  });
  const pdfJob = window.MarkupPdf.bind({
    anchor: pages, projectId, getIssue: matchingIssue,
    progress: show, onLog: showLog,
    onSaved: openTable => {
      pagesView.href = `/Serial/Pages/${projectId}`;
      pagesView.hidden = false;
      if (openTable) void chrome.runtime.sendMessage({ type: "journal-autopilot/open-pages" }).catch(() => {});
    },
    setBusy: (busy, attach) => {
      if (busy && attach) counters.pdf = null;
      running = busy;
      stop = false;
      updateButtons();
      progress.hidden = true;
      if (!busy && attach) void refreshCounters({ pdfOnly: true });
    },
  });
  word.addEventListener("click", async () => {
    if (running) return;
    wordAbort = new AbortController();
    running = true;
    stop = false;
    updateButtons();
    progress.hidden = true;
    show("Открываю выбор документов Word…");
    try {
      const result = await window.MarkupWord.convert(wordAbort.signal, show);
      if (!result.files.length && result.cancelled) {
        show("Выбор или преобразование документов отменено.");
      } else {
        const folders = result.folders.map(folder => folder.split(/[\\/]/u).at(-1)).join(", ");
        status.title = result.folders.join("\n");
        if (result.errors.length || result.cancelled) {
          const message = result.errors[0];
          const explanation = message ? ` «${message.source}»: ${message.error}` : "";
          show(`Сохранено PDF: ${result.files.length}${folders ? " · " + folders : ""}. Преобразование завершено частично.${explanation}`);
        } else {
          pendingPdfs = result.files;
          show(`Готово PDF: ${pendingPdfs.length} · папка ${folders}. Файлы переданы разметчику.`);
        }
      }
    } catch (error) {
      show(wordAbort.signal.aborted ? "Запрошена остановка конвертации." : error.message);
    } finally {
      wordAbort = null;
      running = false;
      updateButtons();

    }
  });
  discard.addEventListener("click", () => {
    pendingPdfs = [];
    show("PDF убраны из очереди. Сохранённые файлы доступны в папке рядом с документами.");
    updateButtons();
  });

  cancel.addEventListener("click", () => {
    if (removalAbort) {
      removalAbort.abort();
      if (removalDialog.open) removalDialog.close();
      cancel.disabled = true;
      show("Останавливаю удаление после текущей операции…");
      return;
    }
    if (wordAbort) {
      wordAbort.abort();
      return;
    }
    if (pageCountAbort) {
      pageCountAbort.abort();
      cancel.disabled = true;
      show("Останавливаю подсчёт страниц…");
      return;
    }
    if (pdfJob.abort()) {
      cancel.disabled = true;
      show("Остановка после текущей операции загрузки…");
      return;
    }
    stop = true;
    inference?.abort();
    auditAbort?.abort();
    if (onTitle) sessionStorage.removeItem(pendingKey);
    cancel.disabled = true;
    show(writing ? "Остановка после текущей записи…" : "Останавливаю проверку…");
  });

  function applyContents(entries) {
    if (!Array.isArray(entries) || entries.length !== issue.articles.length) return false;
    if (!issue.articles.every((a,i) => entries[i]?.title === articleTitle(a) &&
        /^\d\d\.\d\d\.\d\d$/u.test(entries[i].code) && !a.rubricConflict &&
        (!a.rubricCode || a.rubricCode === entries[i].code))) return false;
    issue.articles.forEach((a,i) => {
      a.rubricCode = entries[i].code;
      a.rubricSource = entries[i].file || "содержание DOCX";
    });
    return true;
  }

  contentsButton.addEventListener("click", () => {
    const fillExisting = canFillContents(matchingIssue());
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".docx";
    picker.addEventListener("change", async () => {
      const current = matchingIssue();
      const file = picker.files[0];
      if (!current || !file || running || readingContents) return;
      readingContents = true;
      updateButtons();
      try {
        const entries = await window.MarkupContents.read(file,current.articles);
        for (const entry of entries) entry.file = file.name;
        if (running || matchingIssue() !== current) return;
        if (!applyContents(entries)) throw Error("Содержание расходится с источником.");
        rubricLoad = loadRubrics();
        updateButtons();
        try { localStorage.setItem(contentsKey,JSON.stringify(entries)); } catch {}
        if (fillExisting) await run({rubricsOnly:true});
        else show("Кодов из содержания: " + entries.length + ". Для записи нажмите «Разметить сборник» или «Разметить рубрики».");
      } catch (error) {
        show(error.message);
      } finally {
        readingContents = false;
        updateButtons();
      }
    });
    picker.click();
  });

  function readSource(root, file) {
    if (running) return;
    const previous = matchingIssue();
    issue = null;
    rubricNames.clear();
    try {
      const caption = clean(document.getElementById("caption")?.textContent);
      if (!caption) throw Error("Ожидаю заголовок сборника.");
      if (!root?.textContent.trim()) throw Error("Ожидаю источник Articulus. Можно выбрать HTM вручную.");
      const parsed = window.MarkupSource.parse(root, projectId, caption, file);
      if (file && previous && (previous.articles.length !== parsed.articles.length ||
          previous.articles.some((a,i)=>key(articleTitle(a))!==key(articleTitle(parsed.articles[i])))))
        throw Error("Состав или порядок статей HTM отличается от открытого источника.");
      issue = parsed;
      try { applyContents(JSON.parse(localStorage.getItem(contentsKey) || sessionStorage.getItem(contentsKey))); } catch {}
      progress.max = issue.articles.length;
      rubricLoad = loadRubrics();
      const first = (issue.articles[0].ru.authors[0] || issue.articles[0].en.authors[0])?.surname || "";
      const last = (issue.articles.at(-1).ru.authors[0] || issue.articles.at(-1).en.authors[0])?.surname || "";
      const codes = issue.articles.filter(a => a.rubricCode).length;
      show(`Статей в источнике: ${progress.max}. ${first} — ${last}. Кодов рубрик: ${codes}/${progress.max}.` +
        (codes < progress.max ? " Выберите исходный HTM с кодами или содержание DOCX для рубрик." : ""));
    } catch (error) {
      if (file && previous) { issue = previous; rubricLoad = loadRubrics(); }
      show(error.message);
    }
    updateButtons();
    void refreshCounters();
  }

  function readFrame() {
    if (matchingIssue() && issue.archive && issue.archive !== "Источник Articulus") return;
    const root = document.getElementById("docframe")?.contentDocument?.body;
    readSource(root);
  }

  sourceButton.addEventListener("click", () => {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".htm,.html";
    picker.addEventListener("change", async () => {
      const file = picker.files[0];
      if (!file || running) return;
      try {
        const bytes = await file.arrayBuffer();
        const encoding = /charset\s*=\s*["']?(windows-1251|cp1251)/iu.test(
          new TextDecoder().decode(bytes.slice(0,2048))) ? "windows-1251" : "utf-8";
        const template = document.createElement("template");
        template.innerHTML = new TextDecoder(encoding, { fatal:true }).decode(bytes);
        const root = document.createElement("div");
        root.append(template.content);
        readSource(root,file.name);
      } catch (error) {
        show("Не удалось прочитать HTM. " + error.message);
      }
    });
    picker.click();
  });

  chrome.runtime.sendMessage({ type: "journal-autopilot/issue" }).then(response => {
    issue = response?.issue?.schema === 1 && response.issue.articles?.length ? response.issue : null;
  }).catch(() => {}).then(() => {
    initialized = true;
    if (number() && counters.serverTotal === 0) {
      counters = { saved: null, pdf: null, serverTotal: null, fileTotal: null };
      countedAt = 0;
    }
    const valid = Boolean(matchingIssue());
    const useSource = !valid && !onSerial && (!onTitle || document.getElementById("docframe")) && !readOnly();
    if (useSource) {
      document.addEventListener("load", event => {
        if (event.target.id === "docframe") readFrame();
      }, true);
      readFrame();
      if (!matchingIssue()) return;
    }
    progress.max = matchingIssue()?.articles.length || 1;
    updateButtons();
    if (!useSource) show(readOnly() ? "Выпуск открыт только для чтения." : "");
    if (valid && !readOnly() && !onTitle && !onSerial) rubricLoad = loadRubrics();
    const pending = sessionStorage.getItem(pendingKey);
    if (pending) {
      sessionStorage.removeItem(pendingKey);
      const opening = JSON.parse(pending);
      if ((!onTitle || opening.fromSerial) && !onSerial && matchingIssue() && opening.projectId === projectId && Date.now() - opening.time < 60000) {
        void run({ rubricsOnly: Boolean(opening.rubricsOnly) });
        return;
      }
    }
    if (!useSource && Date.now() - countedAt > counterTtl) void refreshCounters();
  });
  window.addEventListener("pagehide", cancelCounters);
})();





