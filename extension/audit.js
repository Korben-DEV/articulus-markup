"use strict";

(() => {
  const tidy = window.MarkupSource.clean;
  const comparable = value => tidy(value).replace(/[«»„“”‟]/gu, '"').replace(/[’‘]/gu, "'")
    .replace(/[‐‑‒–—]/gu, "-").replace(/[\u200b\ufeff\u00ad]/gu, "");
  const titleKey = value => comparable(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const clip = value => {
    const text = tidy(value);
    return text.length > 180 ? text.slice(0, 177) + "…" : text;
  };
  const dataPath = (...ids) => ids;
  const reqDate = dataPath("n014", "n014DT1", "n014DT1DAT");
  const accDate = dataPath("n014", "n014DT2", "n014DT2DAT");
  const filePath = dataPath("n012", "n012DAT");
  const pagesPath = dataPath("n002", "n002DAT");

  function findRange(value) {
    const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(tidy(value));
    if (!match) return null;
    const from = Number(match[1]);
    const to = Number(match[2] || match[1]);
    return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from ? { from, to } : null;
  }

  function dateValue(value) {
    const date = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(tidy(value));
    if (!date) return null;
    const day = Number(date[1]), month = Number(date[2]), year = Number(date[3]);
    const actual = new Date(Date.UTC(year, month - 1, day));
    return year >= 1900 && actual.getUTCFullYear() === year && actual.getUTCMonth() + 1 === month &&
      actual.getUTCDate() === day ? actual.getTime() : null;
  }

  function valuesIn(root, id) {
    const wanted = id.toLowerCase();
    const paragraph = "p" + wanted.slice(1);
    const nodes = [...root.querySelectorAll("[id]")].filter(node => node.id.toLowerCase() === wanted);
    const values = nodes.map(node => {
      const field = node.querySelector(":scope > .Content > p") ?? node.querySelector("p");
      return tidy(field?.textContent ?? node.getAttribute("data-value"));
    }).filter(Boolean);
    if (values.length) return values;
    return [...root.querySelectorAll("p[id]")].filter(node => node.id.toLowerCase() === paragraph)
      .map(node => tidy(node.textContent)).filter(Boolean);
  }

  function looksReadable(root) {
    return root && ["n003DAT", "n005RUSDAT", "n005ENGDAT", "n006RUSDAT"].some(id => valuesIn(root, id).length);
  }

  async function getArticleView(projectId, order, signal) {
    const res = await fetch(`/Unit/Unit/${projectId}?uo=${order}`, {
      credentials: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    if (!res.ok) throw new Error(`Редактор статьи вернул HTTP ${res.status}.`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const flag = doc.getElementById("projectNumber")?.textContent ?? "";
    const article = doc.getElementById("a-unit-target");
    const tree = doc.querySelector("#tree #nART") ?? doc.getElementById("nART");
    if (!new RegExp(`(?:^|\\D)${projectId}(?:\\D|$)`, "u").test(flag) ||
        Number(article?.dataset.uo) !== order || !tree) {
      throw new Error("Не удалось подтвердить номер статьи на странице Articulus.");
    }
    const scaffold = tree.querySelector(":scope > ul") &&
      [...tree.querySelector(":scope > ul").children].every(node => ["n002", "n003", "n012"].includes(node.id));
    if (!looksReadable(tree) && !scaffold) {
      throw new Error("Формат сохранённых полей Articulus не распознан. Пустые поля по этой статье не начислены.");
    }
    return { root: tree, id: article.dataset.unitid,
      navigator: doc.getElementById("unit_nav")?.innerHTML, tree: tree.innerHTML };
  }

  async function getUnit(projectId, order, signal) {
    const fields = new URLSearchParams({
      "unitKeyVm[projectId]": projectId, "unitKeyVm[unitId]": "0",
      "unitKeyVm[unitOrder]": String(order), "unitKeyVm[dt]": String(Date.now()),
    });
    // Та же операция чтения, которую Articulus использует для перехода к статье.
    // Она выполняется отдельно от UI и не вызывает сохранение дерева.
    const res = await fetch("/Unit/GetUnitUO", {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "X-Requested-With": "XMLHttpRequest" }, body: fields,
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    if (!res.ok) throw new Error(`Сервер вернул HTTP ${res.status}.`);
    const type = res.headers.get("content-type") || "";
    if (!type.includes("json")) throw new Error("Сервер вернул страницу вместо записи. Проверьте вход в Articulus.");
    const { success, data, errorsMessages } = await res.json();
    if (!success || !data) {
      const message = Array.isArray(errorsMessages) ? errorsMessages.join(" ") : errorsMessages;
      throw new Error(clip(message) || "Articulus отклонил чтение записи.");
    }
    const rawCount = data.count;
    const count = (typeof rawCount === "number" || /^\d+$/.test(rawCount || "")) ? Number(rawCount) : null;
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Articulus не сообщил количество статей.");
    if (count < order) return { count, root: null, id: null };
    if (typeof data.navigator !== "string" || typeof data.tree !== "string") {
      throw new Error("Articulus не вернул контрольный номер или дерево статьи.");
    }
    const detached = document.createElement("template");
    detached.innerHTML = data.navigator;
    const unit = detached.content.querySelector("#a-unit-target");
    if (Number(unit?.dataset.uo) !== order || !/^\d+$/.test(unit?.dataset.unitid || "")) {
      throw new Error("Сервер вернул данные другой статьи или запись без идентификатора.");
    }
    const tree = document.createElement("template");
    tree.innerHTML = data.tree;
    const root = tree.content.querySelector("#nART") ?? tree.content;
    const list = [...root.children].find(node => node.matches("ul.Container"));
    if (looksReadable(list)) return { count, root, id: unit.dataset.unitid, navigator: data.navigator,
      tree: tree.content.querySelector("#nART")?.innerHTML ?? data.tree };
    const view = await getArticleView(projectId, order, signal);
    if (view.id !== unit.dataset.unitid) throw new Error("Карточка и дерево статьи вернули разные идентификаторы.");
    return { count, ...view };
  }

  function hasSavedMarkup(root, article, stage) {
    if (!root) return false;
    if (!article) {
      return valuesIn(root, "n003DAT").length > 0 &&
        [...root.querySelectorAll("[id]")].some(node => /^[np]005\p{L}{3}DAT$/iu.test(node.id) && valuesIn(root, "n" + node.id.slice(1)).length > 0);
    }
    const requirements = new Map();
    for (const { path } of stage(article)) {
      if (["n002", "n014", "n017"].includes(path[0].id)) continue;
      const id = path.at(-1).id;
      requirements.set(id, (requirements.get(id) ?? 0) + 1);
    }
    return [...requirements].every(([id,count]) => valuesIn(root, id).length >= count);
  }

  async function countSaved({ projectId, issue, stage, signal }) {
    const first = await getUnit(projectId, 1, signal);
    const count = first.count;
    if (!count) return { total: 0, saved: 0 };
    const seen = new Set([first.id]);
    let saved = Number(hasSavedMarkup(first.root, issue?.articles[0], stage));
    for (let from = 2; from <= count; from += 4) {
      const reads = Array.from({ length: Math.min(4, count - from + 1) }, (_, index) =>
        getUnit(projectId, from + index, signal));
      for (const [index, unit] of (await Promise.all(reads)).entries()) {
        if (unit.count !== count || !unit.id || seen.has(unit.id)) throw new Error("Список статей изменился во время подсчёта.");
        seen.add(unit.id);
        saved += Number(hasSavedMarkup(unit.root, issue?.articles[from + index - 1], stage));
      }
    }
    return { total: count, saved };
  }

  function inspectArticle(article, unit, stage, issue, savedPdf, plan) {
    const notes = [];
    let comparisons = 0;
    const { root } = unit;
    const read = (...path) => root ? valuesIn(root, path.at(-1)) : [];
    const first = (...path) => read(...path)[0] || "";
    const add = (level, field, message) => notes.push({ level, field, message });
    if (!root) {
      add("Ошибка", "Запись", "Запись с этим порядковым номером отсутствует на сервере.");
      return { notes, comparisons };
    }
    const expected = new Map();
    const fields = [];
    const remaining = new Map();
    for (const paragraph of root.querySelectorAll("p[id]")) {
      if (!/^p\d[\w-]*DAT$/iu.test(paragraph.id)) continue;
      const id = "n" + paragraph.id.slice(1).toUpperCase();
      const label = paragraph.parentElement.closest("li")?.parentElement?.closest("li")
        ?.querySelector(":scope > .Content > a")?.textContent;
      const entry = remaining.get(id) ?? { label, values: [] };
      entry.values.push(paragraph.textContent.replace(/\x15/gu, "\n"));
      remaining.set(id, entry);
    }
    for (const { path, value } of article.ru ? stage(article) : []) {
      const ids = path.map(part => part.id);
      const name = path.map(part => part.name).filter(Boolean).join(" / ");
      const key = ids.join("/");
      if (!expected.has(key)) expected.set(key, { ids, name, values: [] });
      expected.get(key).values.push(value);
    }
    for (const { ids, name, values } of expected.values()) {
      const actual = read(...ids);
      const id = ids.at(-1), key = "n" + id.slice(1).toUpperCase();
      fields.push({ id, name, source: values, saved: remaining.get(key)?.values ?? actual });
      remaining.delete(key);
      if (ids[0] === "n017") continue;
      comparisons++;
      if (actual.length !== values.length) {
        add("Ошибка", name, `В пакете: ${values.length}; на сервере: ${actual.length}.`);
      }
      for (let i = 0; i < Math.min(values.length, actual.length); i++) {
        if (comparable(values[i]) === comparable(actual[i])) continue;
        if (ids[0] === "n006" && comparable(values[i]).includes(comparable(actual[i]))) {
          add("Ошибка", name, `Сохранён только фрагмент аннотации. В источнике ${tidy(values[i]).length} символов, в Articulus ${tidy(actual[i]).length}.`);
          continue;
        }
        const item = values.length > 1 ? `, позиция ${i + 1}` : "";
        const lengths = ids[0] === "n007" ? ` Длина в пакете ${tidy(values[i]).length}, на сервере ${actual[i].length}.` : "";
        let offset = 0;
        if (ids[0] === "n007") {
          const expectedText = comparable(values[i]);
          const actualText = comparable(actual[i]);
          while (offset < Math.min(expectedText.length, actualText.length) && expectedText[offset] === actualText[offset]) offset++;
          offset = Math.max(0, offset - 35);
        }
        add("Ошибка", name + item, `Пакет: «${clip(tidy(values[i]).slice(offset))}». Articulus: «${clip(actual[i].slice(offset))}».${lengths}`);
      }
      if (!actual.length && values.length) {
        add("Сведения", name, `Ожидается: «${clip(values[0])}».`);
      }
    }
    const authorRoot = [...root.querySelectorAll("[id]")].find(node => node.id.toLowerCase() === "n004");
    const contributors = [...authorRoot?.querySelectorAll("[id]") ?? []].filter(node => /^n004\d{3}$/iu.test(node.id));
    const reviewers = contributors.filter(node => /^рецензент$/iu.test(first(node.id+"A07DAT")));
    const authors = contributors.filter(node => !reviewers.includes(node));
    for (const reviewer of reviewers) {
      if (!first(reviewer.id+"RUSA11DAT") && !first(reviewer.id+"ENGA11DAT")) {
        add("Сверить","Рецензия","У рецензента отсутствует текст рецензии.");
      }
    }
    const expectedAuthors = article.ru ? Math.max(article.ru.authors.length, article.en.authors.length) : null;
    if (expectedAuthors !== null && authors.length !== expectedAuthors) {
      add("Ошибка", "Авторы", `В пакете: ${expectedAuthors}; на сервере: ${authors.length}.`);
    }
    const addresses = authors.filter(author => ["RUS", "ENG"].some(lang => first(author.id + lang + "A05DAT")));
    for (const author of contributors) {
      for (const lang of ["RUS","ENG"]) {
        const place = first(author.id+lang+"A03DAT");
        const label = lang+" · автор "+Number(author.id.slice(4));
        const mail = first(author.id+lang+"A04DAT");
        if (mail && /\p{Script=Cyrillic}/u.test(mail)) add("Сверить","Email "+label,"Кириллица в адресе. Сверьте с автором перед заменой букв.");
        if (lang==="ENG" && [first(author.id+lang+"A01DAT"),first(author.id+lang+"A02DAT"),place].some(t=>/\p{Script=Cyrillic}/u.test(t)))
          add("Сверить","Автор ENG "+Number(author.id.slice(4)),"Кириллица в фамилии, инициалах или организации. Проверьте алфавит.");
        if (place && window.MarkupSource.withoutAddress(place)!==place) {
          add("Сверить", "Место работы "+lang+" · автор "+Number(author.id.slice(4)),
            "В конце названия возможен адрес. Сохранено «"+place+"». После очистки «"+window.MarkupSource.withoutAddress(place)+"».");
        }
      }
    }
    if (addresses.length) {
      add("Сверить", "Город и страна", `Отдельное поле адреса заполнено в ${addresses.length} авторских записях. Проверьте прежнюю разметку.`);
    }
    for (const [source, lang] of [[article.ru, "RUS"], [article.en, "ENG"]]) {
      const role = `Организации ${lang}`;
      if (source?.affiliationMethod === "ordered") {
        add("Сверить", role, "Организации сопоставлены с авторами по порядку в двух языковых сводках.");
      } else if (source?.affiliationMethod === "cross_reference") {
        add("Сведения", role, "Привязка сверена по повторяющимся авторам в этом сборнике.");
      } else if (source?.affiliationMethod === "bilingual_reference") {
        add("Сведения", role, "Название взято из однозначной русско-английской пары организаций в этом сборнике.");
      }
      const organizations = authors.map(author => first("n004", author.id, author.id + lang,
        author.id + lang + "A03", author.id + lang + "A03DAT"));
      if (source?.affiliationReview && organizations.some(org => !org)) {
        const candidates = source.affiliationCandidates?.join("; ");
        add("Сверить", role, `Остались незаполненные привязки к авторам.${candidates ? " Организации в источнике: " + candidates + "." : ""}`);
      }
      const sameOrg = organizations[0];
      if (authors.length > 1 && sameOrg && organizations.every(org => org === sameOrg) &&
          (sameOrg.match(/университет|university/giu) || []).length >= 2) {
        add("Сверить", role, `Одна строка с несколькими университетами повторяется у всех авторов: «${clip(sameOrg)}».`);
      }
    }
    const ruKeywords = read("n009", "n009RUS", "n009RUSDAT");
    const enKeywords = read("n009", "n009ENG", "n009ENGDAT");
    if (ruKeywords.length !== enKeywords.length) {
      add("Сверить", "Ключевые слова", `RUS: ${ruKeywords.length}; ENG: ${enKeywords.length}. Проверьте соответствие пар.`);
    }
    for (const [name, ids] of [
      ["Заглавие RUS", ["n005", "n005RUS", "n005RUSDAT"]],
      ["Заглавие ENG", ["n005", "n005ENG", "n005ENGDAT"]],
      ["Аннотация RUS", ["n006", "n006RUS", "n006RUSDAT"]],
      ["Аннотация ENG", ["n006", "n006ENG", "n006ENGDAT"]],
      ["Ключевые слова", ["n009", "n009RUS", "n009RUSDAT"]],
    ]) {
      const words = read(...ids).join(" ").match(/\p{L}+/gu) || [];
      const mixed = [...new Set(words.filter(word => /\p{Script=Cyrillic}/u.test(word) && /\p{Script=Latin}/u.test(word)))];
      if (mixed.length) add("Сверить", name, `Смешаны кириллица и латиница: ${mixed.slice(0, 6).join(", ")}.`);
    }
    for (const lang of ["RUS","ENG"]) {
      const summary=first("n006"+lang+"DAT") || "";
      const sentences=summary.split(/(?<=[.!?])\s+/u).map(comparable).filter(t=>t.length>=75);
      if (new Set(sentences).size<sentences.length)
        add("Сверить","Аннотация "+lang,"Повторяется длинное предложение. Сверьте абзацы с оригиналом.");
      if (lang==="ENG" && /(?:^|\s)и(?=\s)/u.test(summary))
        add("Сверить","Аннотация ENG","В английской аннотации встречается отдельное русское «и».");
      const terms=lang==="RUS"?ruKeywords:enKeywords;
      if (terms.some(t=>/^[»”]|[«“]$/u.test(t))) add("Сверить","Ключевые слова "+lang,"Возможен разрыв кавычек между соседними терминами.");
    }
    if (/[¢\uf0a2]/u.test(first("n008802DAT") || "")) add("Сверить","УДК","Возможна потеря знака штриха из шрифта Symbol.");
    if (/\sà\s/u.test(first("n007RUSDAT") || "") && article.body?.includes("→"))
      add("Сверить","Текст","Проверьте символ стрелки Wingdings в основном тексте.");
    read("n010","n010DAT").forEach((ref,i)=>{
      if (/https?:\/\/(?:\s+|[a-z0-9-]+\s+[\w.-]+\.[a-z]{2,}\/|\S*[/_?=-]\s+[\w%]+(?:[./_?=-]|\b\d))/iu.test(ref))
        add("Сверить","Ссылки, позиция "+(i+1),"Возможный пробел внутри URL или DOI. Сверьте адрес с оригиналом.");
    });
    const rawPages = savedPdf ? savedPdf.pages : first(...pagesPath);
    const pages = findRange(rawPages);
    if (!rawPages) add("Сверить", "Страницы", "Диапазон статьи не задан.");
    else if (!pages) add("Ошибка", "Страницы", `Некорректный диапазон: «${clip(rawPages)}».`);

    const files = savedPdf ? savedPdf.files : read(...filePath);
    const plannedPages = plan ? findRange(plan.pages) : null;
    if (plan && (!pages || pages.to - pages.from + 1 !== plan.count ||
        pages.from !== plannedPages?.from || pages.to !== plannedPages?.to)) {
      add("Ошибка", "Диапазон по PDF", `План: ${plan.pages} (${plan.count} стр.). Сохранено: ${rawPages || "—"}.`);
    }
    const fileKey = window.MarkupPdf.fileKey;
    if (plan?.name && !files.some(file => fileKey(file) === fileKey(plan.name))) {
      add("Ошибка", "Файл по плану PDF", `Ожидается «${clip(plan.name)}». Сохранено: ${files.map(clip).join(", ") || "—"}.`);
    }
    if (!files.some(file => /\.pdfx?(?=$|[?#\s);])/iu.test(file))) {
      add(issue.requiresFullText ? "Ошибка" : "Сверить", "Полный текст PDF",
        files.length ? "В привязанных файлах не найден PDF статьи." : "PDF статьи не прикреплён в записи.");
    }
    const received = first(...reqDate), accepted = first(...accDate);
    const receivedAt = dateValue(received), acceptedAt = dateValue(accepted);
    if (!received || !accepted) {
      const missing = [!received && "поступление", !accepted && "принятие"].filter(Boolean).join(", ");
      add("Сверить", "Даты", `Нет даты: ${missing}.`);
    }
    if ((received && receivedAt === null) || (accepted && acceptedAt === null)) {
      add("Сверить", "Даты", "Проверьте формат и календарную корректность сохранённых дат.");
    }
    if (receivedAt !== null && acceptedAt !== null && acceptedAt < receivedAt) {
      add("Ошибка", "Даты", "Дата принятия стоит раньше даты поступления.");
    }
    const rubrics = read("n017", "n017DAT");
    if (article.ru && !article.rubricCode && !article.rubricConflict && !rubrics.length) {
      add("Сверить", "Рубрика", "В Articulus пусто. Код отсутствует в источнике. Выберите содержание DOCX.");
    } else if (article.rubricConflict) {
      add("Сверить", "Рубрика", `Исходники расходятся по коду: ${article.rubricConflict.join(" и ")}.`);
    } else if (article.rubricCode && !rubrics.length) {
      add("Сверить", "Рубрика", `В исходнике код ${article.rubricCode}. В Articulus рубрика отсутствует. ${article.rubricError || ""}`);
    } else if (article.rubricCode) {
      comparisons++;
      const expectedCode = article.rubricCode.replace(/\D/gu, "");
      const matches = rubrics.some(value => {
        const code = /^(\d{2}\.\d{2}\.\d{2}|\d{6})(?=\s|$)/u.exec(value)?.[1] ??
          /(?:^|\s)(\d{2}\.\d{2}\.\d{2}|\d{6})$/u.exec(value)?.[1];
        return code?.replace(/\D/gu, "") === expectedCode;
      });
      if (!matches) {
        add("Сверить", "Рубрика", `Пакет: ${article.rubricCode}. Articulus: «${clip(rubrics.join(", "))}».`);
      }
    }
    for (const [id, entry] of remaining) {
      fields.push({ id, name: entry.label || "Поле Articulus", saved: entry.values });
    }
    return { notes, comparisons, fields, pages, rawPages, files, unitId: unit.id,
      rubricCode: article.rubricCode, rubricSource: article.rubricSource,
      reviewerIds: reviewers.map(node=>node.id),
      sourceFile: article.file, extraEvidence: article.evidence?.extra,
      title: first("n005", "n005RUS", "n005RUSDAT") || first("n005", "n005ENG", "n005ENGDAT") };
  }

  function inspectOverlap(result, issuePages) {
    const seenTitles = new Map(), seenFiles = new Map();
    let previous;
    for (const row of result.rows) {
      const add = (field, message) => row.notes.push({ level: "Сверить", field, message });
      const key = titleKey(row.title);
      if (key && seenTitles.has(key)) add("Заглавие", `Совпадает с заглавием статьи № ${seenTitles.get(key)}.`);
      if (key) seenTitles.set(key, row.number);
      for (const file of row.files || []) {
        const name = file.toLowerCase();
        if (seenFiles.has(name) && seenFiles.get(name) !== row.number) {
          add("Файлы", `Файл с тем же именем также указан в статье № ${seenFiles.get(name)}: «${clip(file)}».`);
        }
        seenFiles.set(name, row.number);
      }
      if (!row.pages) { previous = null; continue; }
      if (issuePages && (row.pages.from < issuePages.from || row.pages.to > issuePages.to)) {
        add("Страницы", `Диапазон выходит за границы выпуска ${issuePages.from}–${issuePages.to}.`);
      }
      if (previous && row.pages.from <= previous.pages.to) {
        add("Страницы", `Страницы упорядочены с пересечением со статьёй № ${previous.number}.`);
      } else if (previous && row.pages.from > previous.pages.to + 1) {
        add("Страницы", `Промежуток между этой статьёй и статьёй № ${previous.number}.`);
      }
      previous = row;
    }
  }

  async function run({ projectId, issue, stage, caption, signal, progress }) {
    const first = issue ? null : await getUnit(projectId, 1, signal);
    const articles = issue?.articles ?? Array.from({length: first.count}, (_, i) => ({ number: i + 1 }));
    const result = { projectId, issue, caption, at: new Date(), rows: [], notes: [], expectedCount: articles.length,
      serverCount: first?.count ?? null, stopped: false };
    const unitIds = new Set();
    const pdfPlan = window.MarkupPdf.getPlan(projectId);
    let nativePdf = new Map();
    try {
      nativePdf = await window.MarkupPdf.readSaved(projectId);
      result.files = { total: nativePdf.size, pdfs: [...nativePdf.values()].filter(row => row.files.length > 0).length };
    }
    catch (error) {
      if (pdfPlan.size) result.notes.push(`Штатные списки PDF и страниц не прочитаны: ${error.message}`);
    }
    for (const article of articles) {
      try {
        const unit = first && article.number === 1 ? first : await getUnit(projectId, article.number, signal);
        if (result.serverCount === null) result.serverCount = unit.count;
        else if (result.serverCount !== unit.count) {
          result.notes.push(`Количество записей изменилось во время проверки: ${result.serverCount} → ${unit.count}.`);
          result.stopped = true;
          break;
        }
        if (unit.id && unitIds.has(unit.id)) throw new Error("Articulus повторно вернул тот же идентификатор записи.");
        if (unit.id) unitIds.add(unit.id);
        const checked = inspectArticle(article, unit, stage, issue ?? {}, nativePdf.get(article.number), pdfPlan.get(article.number));
        result.rows.push({ number: article.number, label: article.ru?.title || article.en?.title || checked.title || `Статья № ${article.number}`,
          status: unit.root ? "Проверена" : "Запись отсутствует",
          saved: hasSavedMarkup(unit.root, issue ? article : null, stage), ...checked });
      } catch (error) {
        if (signal.aborted) { result.stopped = true; break; }
        result.rows.push({ number: article.number, label: article.ru?.title || article.en?.title || `Статья № ${article.number}`, status: "Не прочитана", comparisons: 0,
          notes: [{ level: "Ошибка чтения", field: "Articulus", message: error.message }] });
        if (result.rows.length === 1 || /HTTP (401|403|429)|Проверьте вход/u.test(error.message)) {
          result.stopped = true;
          break;
        }
      }
      progress(result.rows.length, result.expectedCount);
    }
    result.stopped ||= signal.aborted;
    if (result.serverCount !== null && result.serverCount > result.expectedCount) {
      result.notes.push(`На сервере ${result.serverCount} статей, в исходном пакете ${result.expectedCount}. Дополнительные записи требуют отдельной сверки.`);
    }
    const issuePages = findRange(/(\d+\s*[-–—]\s*\d+)\s*$/u.exec(tidy(caption))?.[1]);
    inspectOverlap(result, issuePages);
    return result;
  }

  function summarize(result) {
    return {
      checked: result.rows.filter(row => row.status === "Проверена").length,
      fields: result.rows.reduce((n, row) => n + row.comparisons, 0),
      affected: result.rows.filter(row => row.notes.some(note => note.level !== "Сведения")).length,
      errorCount: result.rows.reduce((n, row) => n + row.notes.filter(note => note.level.startsWith("Ошибка")).length, 0),
      reviewCount: result.rows.reduce((n, row) => n + row.notes.filter(note => note.level === "Сверить").length, 0),
      unread: result.expectedCount - result.rows.filter(row => row.status === "Проверена").length,
    };
  }

  function modelLines(check) {
    if (!check) return [];
    if (check.skipped) return [`  Qwen: ${check.skipped}`];
    if (check.error) return [`  Qwen: сверка недоступна. ${check.error}`];
    const format = item => check.saved ? item.field : `${item.field} [${item.lines.join(", ")}]`;
    const lines = [
      `  Qwen (${check.model}). Подтверждённые поля: ${check.confirmed.map(format).join("; ") || "ни одного"}.`,
    ];
    if (check.review.length) lines.push(`  Не подтверждено Qwen: ${check.review.join("; ")}.`);
    if (check.extraFields.length) lines.push(`  Дополнения из блока EXTRA: ${check.extraFields.map(format).join("; ")}.`);
    return lines;
  }

  function text(result, written, snapshot = false, modelChecks = new Map()) {
    const stats = summarize(result);
    const lines = [
      `Журнал проверки Articulus. Проект № ${result.projectId}`,
      result.issue?.year ? `${result.issue.journal}, ${result.issue.year}, № ${result.issue.issue}` : tidy(result.caption),
      `Время запуска: ${result.at.toLocaleString("ru-RU")}`,
      ...(result.issue ? [`Пакет для сверки: ${result.issue.archive}`] : []),
      ...(written ? [`Запись подтверждена в этом запуске для статей: ${[...written].join(", ") || "—"}.`] : []),
      ...(snapshot ? ["Снимок сохранённых данных на дату проверки. История предыдущих записей в этом отчёте отсутствует."] : []),
      ...(modelChecks.size ? [
        `Qwen сверила сохранённые поля статей: ${[...modelChecks.values()].filter(check => check.saved).length} из ${stats.checked}.`,
        `Qwen подтвердила полей: ${[...modelChecks.values()].filter(check => check.saved).reduce((sum, check) => sum + check.confirmed.length, 0)}.`,
      ] : []),
      `На сервере: ${result.serverCount ?? "не установлено"}. Проверено: ${stats.checked} из ${result.expectedCount}. Сверено полей и списков: ${stats.fields}.`,
      `Ошибок: ${stats.errorCount}. Замечаний: ${stats.reviewCount}. Статей с замечаниями или ошибками: ${stats.affected}. Статей без проверки: ${stats.unread}.`,
      ...(result.stopped ? ["Проверка завершилась досрочно. Ниже показаны результаты на момент остановки."] : []),
      ...result.notes, "",
      "Проверяются данные, сохранённые в Articulus. По PDF проверяется привязка файла к статье.",
      result.issue ? "Значения сверяются с подготовленным пакетом." : "Проверка полноты сохранённых данных выпуска.",
      "Полные значения полей ниже. Пустой список [] означает отсутствие значений.", "",
    ];
    for (const row of result.rows) {
      const entries = row.notes.map(note => `  ${note.level} | ${note.field} | ${note.message}`);
      lines.push(`${String(row.number).padStart(2, "0")}. ${row.label}`, `  ${row.status}. Сверено полей и списков: ${row.comparisons}.`,
        ...(row.sourceFile ? [`  Исходный документ: ${row.sourceFile}`] : []),
        ...(row.rubricCode ? [`  Код рубрики: ${row.rubricCode} (${row.rubricSource || "источник"})`] : []),
        ...(row.unitId ? [`  Запись Articulus: ${row.unitId}`] : []),
        ...modelLines(modelChecks.get(row.number)),
        ...(entries.length ? entries : ["  Расхождений не обнаружено."]), "");
      if (row.status !== "Проверена") continue;
      lines.push(`  Страницы в Articulus: ${row.rawPages || "—"}`,
        `  Привязанные файлы: ${JSON.stringify(row.files)}`);
      if (row.extraEvidence?.length) lines.push(`  Дополнительные строки из источника: ${JSON.stringify(row.extraEvidence)}`);
      for (const field of row.fields) {
        lines.push(`  ${field.name} (${field.id})`);
        if (field.source) lines.push(`    Пакет: ${JSON.stringify(field.source)}`);
        lines.push(`    Articulus: ${JSON.stringify(field.saved)}`);
      }
      lines.push("");
    }
    if (result.rows.length < result.expectedCount) lines.push(`Не проверены позиции ${result.rows.length + 1}–${result.expectedCount}.`);
    const reported = new Set(result.rows.map(row => row.number));
    for (const [number, check] of modelChecks) {
      if (!reported.has(number)) lines.push("", `Статья № ${number}. Сверка Qwen`, ...modelLines(check));
    }
    return lines.join("\r\n");
  }

  window.MarkupAudit = Object.freeze({ run, summarize, text, countSaved, modelLines, comparable, readUnit: getUnit });
})();
