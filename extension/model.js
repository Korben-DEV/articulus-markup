"use strict";

(() => {
  const {clean,abstract,keyword} = window.MarkupSource;
  const norm = text => clean(text).toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
  const at = (rows, n) => Number.isSafeInteger(n) && n >= 1 && n <= rows.length ? clean(rows[n - 1]) : "";
  const labels = {abstract,keywords:keyword};

  async function status() {
    const reply = await chrome.runtime.sendMessage({ type: "journal-autopilot/model-status" });
    if (!reply?.status) throw new Error(reply?.error || "Локальное приложение недоступно.");
    return reply.status;
  }

  function askQwen(evidence, model, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const port = chrome.runtime.connect({ name: "journal-autopilot/qwen" });
      let finished = false;
      const watchdog = setTimeout(() => finish(new Error("Истекло время ожидания Qwen.")), 170_000);
      const keepalive = setInterval(() => {
        if (!finished) port.postMessage({ type: "ping" });
      }, 9000);
      function cancel() { finish(signal.reason); }
      function finish(error, value) {
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        clearInterval(keepalive);
        signal?.removeEventListener("abort", cancel);
        port.disconnect();
        if (error) reject(error); else resolve(value);
      }
      signal?.addEventListener("abort", cancel, { once: true });
      port.onMessage.addListener(reply => {
        if (reply.type === "error") finish(new Error(reply.error));
        if (reply.type === "result") finish(null, reply);
      });
      port.onDisconnect.addListener(() => {
        const message = chrome.runtime.lastError?.message;
        finish(new Error(message || "Связь с локальным приложением прервалась."));
      });
      port.postMessage({ type: "analyze", evidence, model });
    });
  }

  function confirmLanguage(reference, rows, proposal) {
    const verified = {};
    const confirmed = [];
    const reasons = [];
    const titleRows = proposal.title.map(index => at(rows, index));
    const contiguous = proposal.title.every((n, i) => i === 0 || n === proposal.title[i - 1] + 1);
    const title = titleRows.join(" ");
    if (reference.title && contiguous && titleRows.every(Boolean) && norm(title) === norm(reference.title)) {
      verified.title = reference.title;
      confirmed.push({ field: "заглавие", lines: proposal.title });
    } else if (reference.title) reasons.push("заглавие");
    for (const field of ["abstract", "keywords"]) {
      const selected = at(rows, proposal[field]);
      const expected = Array.isArray(reference[field]) ? reference[field].join(" ") : reference[field];
      const fragment = selected.replace(labels[field], "");
      const fieldName = field === "abstract" ? "аннотация" : "ключевые слова";
      const normalized = norm(expected);
      let actual = norm(fragment);
      const lines = [proposal[field]];
      for (let index = proposal[field]; fragment !== selected && actual !== normalized &&
          normalized.startsWith(actual) && index < rows.length; index++) {
        const next = clean(rows[index]);
        if (labels.abstract.test(next) || labels.keywords.test(next)) break;
        actual += norm(next);
        lines.push(index + 1);
      }
      if (normalized && fragment !== selected && normalized === actual) {
        verified[field] = reference[field];
        confirmed.push({ field: fieldName, lines });
      } else if (expected) reasons.push(fieldName);
    }
    const names = at(rows, proposal.authors).replace(/\([^()]*\)|\[[^\[\]]*\]/gu, "").split(/[,;]/u)
      .map(name => norm(name).replace(/\p{N}+$/u, "")).filter(Boolean);
    if (reference.authors.length && names.length === reference.authors.length &&
        reference.authors.every((person, index) => {
      return names[index] === norm(person.initials + person.surname) ||
        names[index] === norm(person.surname + person.initials);
    })) {
      verified.authors = reference.authors;
      confirmed.push({ field: "список авторов", lines: [proposal.authors] });
    } else if (reference.authors.length) reasons.push("список авторов");
    return { fields: verified, confirmed, review: reasons };
  }

  function ground(article, result) {
    const evidence = article.evidence;
    const choice = result.data;
    const ru = confirmLanguage(article.ru, evidence.ru, choice.ru);
    const en = confirmLanguage(article.en, evidence.en, choice.en);
    const extra = evidence.extra;
    const supplement = {};
    const doi = at(extra, choice.doi).match(/^DOI\s*[:.]?\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/[\w.;()/:%\-]+)\s*$/iu);
    const edn = at(extra, choice.edn).match(/^EDN\s*[:.]?\s*([a-z]{6})\s*$/iu);
    const bbk = at(extra, choice.bbk).match(/^(?:ББК|BBK)\s*[:.]?\s*([0-9][0-9 .()\-]{0,30})$/iu);
    const fundingLine = at(extra, choice.funding);
    const funding = fundingLine.match(/^(?:(?:Финансирование|Funding)\s*[:.\-–]\s*|(?=Исследование\s+выполнено\b|This research was funded\b))(.+)/iu);
    if (doi) supplement.doi = doi[1];
    if (edn) supplement.edn = edn[1];
    if (bbk) supplement.bbk = bbk[1];
    if (funding) {
      supplement.funding = funding[1];
      supplement.fundingLanguage = /^(?:Funding|This research was funded)/iu.test(fundingLine) ? "ENG" : "RUS";
    }
    return {
      article: { ...article, ...supplement, ru: { ...article.ru, ...ru.fields }, en: { ...article.en, ...en.fields } },
      confirmed: [...ru.confirmed.map(item => ({ ...item, field: `RU ${item.field}` })),
        ...en.confirmed.map(item => ({ ...item, field: `EN ${item.field}` }))],
      review: [...ru.review.map(field => `RU ${field}`), ...en.review.map(field => `EN ${field}`)],
      extraFields: [["doi", "DOI"], ["edn", "EDN"], ["bbk", "ББК"], ["funding", "Финансирование"]]
        .filter(([key]) => supplement[key]).map(([key, field]) => ({ field, lines: [choice[key]] })),
      milliseconds: result.milliseconds,
    };
  }

  async function analyze(article, model, signal) {
    return ground(article, await askQwen(article.evidence, model, signal));
  }

  async function reviewSaved(article, row, model, signal) {
    const fields = row.fields.filter(field => /^n(?:004|005|006|009|017)/iu.test(field.id) && field.saved?.length &&
      !row.reviewerIds?.some(id=>field.id.startsWith(id)));
    if (!fields.length) throw Error("Нет сохранённых полей для проверки.");
    const evidence = {
      ...article.evidence,
      extra: [...article.evidence.extra, ...(article.rubricCode ? ["ГРНТИ " + article.rubricCode] : [])],
      saved: fields.map(f => f.name + ": " + f.saved.join("; ")),
    };
    const result = await askQwen(evidence, model, signal);
    if (!Array.isArray(result.data?.confirmed)) throw Error("Перезапустите обновлённое локальное приложение Markup.");
    const selected = new Set(result.data.confirmed);
    const confirmed = [], review = [];
    fields.forEach((field,i) => {
      const matches = field.id === "n017DAT"
        ? Boolean(article.rubricCode) && field.saved.some(s => s.split(/\s+/u).some(token =>
          /^(?:\d{6}|\d\d\.\d\d\.\d\d)$/u.test(token) && token.replaceAll(".","") === article.rubricCode.replaceAll(".","")))
        : field.source?.length === field.saved.length && field.saved.every((s,j) =>
          window.MarkupAudit.comparable(s) === window.MarkupAudit.comparable(field.source[j]));
      if (matches && selected.has(i+1)) confirmed.push({field:field.name,lines:[i+1]});
      else review.push(field.name);
    });
    return {model,confirmed,review,extraFields:[],saved:true};
  }

  window.MarkupQwen = Object.freeze({ status, analyze, reviewSaved });
})();
