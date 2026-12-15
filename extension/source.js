"use strict";

window.MarkupSource = (() => {
  const clean = text => String(text ?? "").normalize("NFC")
    .replace(/\u00ad\s*(?=\p{Ll})/gu,"")
    .replace(/[\u00ad\u200b\u2060\ufeff]/gu,"").replace(/[\s\x15]+/gu, " ").trim();
  const udc = /^(?:УДК|UDC)\s*[:.]?\s*(\d.*)$/iu;
  const rubric = /^(?:(?:ГРНТИ|Рубрика)\s*:?\s*)?(\d\d\.\d\d\.\d\d)(?:[.:\s]+(.*))?$/iu;
  const keyword = /^(?:ключевые\s*слова|key\s*words)\s*(?:[:.：–—-]\s*|$)/iu;
  const abstract = /^(?:аннотация|резюме|abstract|annotation|summary)\s*(?:[:.：–—-]\s*|$)/iu;
  const inlineLabel = /(?:\s+|(?<=[.!?。]))(?=(?:ключевые\s*слова|key\s*words|аннотация|резюме|abstract|annotation|summary)\s*[:：–—])/iu;
  const section = /^(?:введение|основная часть|актуальность|материалы и методы|методы исследования|introduction|background|methods)(?:$|[.:\s])/iu;
  const supervisor = /^(?:научный руководитель|scientific supervisor)\s*[:.–—-]?\s*/iu;
  const identifiers = {
    doi: /^DOI\s*[:.]?\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/iu,
    edn: /^EDN\s*[:.]?\s*([a-z]{6})$/iu,
    bbk: /^(?:ББК|BBK)\s*[:.]?\s*(\d.+)$/iu,
    received: /^(?:Поступил[ао]?\s*(?:в редакцию)?|Received)\s*[:.]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/iu,
    accepted: /^(?:Принят[ао]?\s*(?:к публикации|в печать)?|Accepted)\s*[:.]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/iu,
    pages: /^Страницы\s*[:.]\s*(\d+(?:\s*[-–—]\s*\d+)?)$/iu,
  };
  const bibliography = /^(?:библиографический список|список (?:использованн(?:ой|ых) )?(?:литературы|источников)|литература|библиография|references|bibliography)\s*[:.]?$/iu;
  const funding = /^(?:финансовая поддержка:|финансирование:|(?:работа|исследование) выполнен[ао] (?:при финансовой поддержке|за счет гранта)|funding:)/iu;
  const org = /университет|институт|академи[яи]|лицей|гимнази[яи]|школ[аы]|колледж|научный центр|исследовательский центр|МБОУ|МКОУ|ФГБОУ|university|academy|institute|school|college|lyceum|research cent(?:er|re)/iu;
  const email = /[\w\p{L}.+-]+@[\w\p{L}.-]+\.\p{L}{2,}/giu;
  const isOrganization = row => org.test(row.replace(/[её]/giu,"e").replace(/і/giu,"i")) || org.test(row);
  const copyright = /^©\s*(?:\d{4}\s*[,.:]?\s*)?/u;
  const legalPrefix = /^(?:(?:ФГ(?:А|Б|К)ОУ|(?:Г|М|О|К|Р|Ф|С)?(?:А|Б|К)ОУ|ГБОУ|ГОУ|МОУ|ГАПОУ|ГБПОУ|ОГБПОУ|ОГБОУ|ГАОУ|ФГБУН|ФГБУ|ФГАУ|ФКУ|ГБУ|МБУ|ГКУ|АНО|ЧОУ|НОУ)(?:\s+(?:ВО|ВПО|СПО|ДПО|ДО|ОО|ПО))?\s+)+/iu;
  const country = /(?:,\s*|\s+)(?:Россия|Российская Федерация|РФ|Беларусь|Республика Беларусь|Russia|Russian Federation|Belarus|Republic of Belarus)\.?$/iu;
  const address = /(?:^|[\s,]+)(?:г\.|[Гг]ород(?:а|е)?\s+|гор\.\s*|[Tt]own of\s+|[Cc]ity of\s+)\s*\p{Lu}[\p{L}.'’ -]*$/u;
  const city = /(?:^|,\s*)(?:Курск[ае]?|Москва|Москвы|Санкт-Петербург|Kursk|Moscow|Saint Petersburg)$/iu;
  const locationLine = /^(?:г\.|город\s|гор\.|\((?:г\.|[^()]+,\s*(?:Россия|Russia|Беларусь|Belarus))|Россия$|Russia$)/iu;
  function withoutAddress(value) {
    let text = clean(value).replace(/\s+([,;»])/gu,"$1").replace(/,\s*$/u,"")
      .replace(/(^|\s)г\s+\.\s*/gu,"$1г. ");
    const closing = text.match(/[»”"]$/u)?.[0] || "";
    if (closing) text = text.slice(0,-1);
    text = text.replace(/\s*\((?:г\.\s*[^()]+|Курск|Kursk|Москва|Moscow|[^()]*(?:Россия|Russia|Беларусь|Belarus))\)$/iu,"")
      .replace(country,"").replace(address,"").replace(city,"").replace(/,\s*$/u,"").trim();
    return text ? text + closing : "";
  }
  function workplace(value) {
    const text = withoutAddress(value);
    const name = text.replace(legalPrefix,"");
    return name && /[\p{L}]/u.test(name) ? name : text;
  }
  const first = /^((?:\p{Lu}\p{Ll}{0,2}\s*\.\s*){1,3}|\p{Lu}\.\s*\p{Lu}\s+)([\p{L}’'‐‑-]+)$/u;
  const last = /^([\p{L}’'‐‑-]+)\s+((?:\p{Lu}\p{Ll}{0,2}\s*\.\s*){1,3})$/u;

  function names(line) {
    const people = [];
    for (const part of line.replace(copyright, "").split(/[,;，；]\s*/u)) {
      const text = part.trim().replace(supervisor,"").replace(/[\s\d¹²³⁴⁵⁶⁷⁸⁹*]+$/u, "")
        .replace(/\s*\.\s*/gu,".").replace(/(\p{Ll})(?=\p{Lu}\.)/gu,"$1 ")
        .replace(/\s*([-‑‐])\s*/gu,"$1");
      if (!text) continue;
      const before = first.exec(text);
      const after = last.exec(text);
      if (!before && !after) return [];
      people.push({
        scientificSupervisor: supervisor.test(part.trim()),
        surname: before ? before[2] : after[1],
        initials: (before ? before[1] : after[2]).replace(/\s+/gu, ""),
      });
    }
    return people;
  }

  function normalizeCode(text) {
    return clean(text).replace(/(\d)\s*([.:/+])\s*(?=\d)/gu,"$1$2");
  }

  const headings = ["Аннотация","Резюме","Ключевые слова","Abstract","Annotation","Summary",
    "Keywords","ГРНТИ","ББК","УДК","UDC","Список литературы","Библиографический список","References"];
  const spacedHeading = new RegExp("^(" + headings.map(label =>
    [...label.replaceAll(" ","")].join("\\s*")).join("|") + ")(?=[:.：–—-]|\\s|$)","iu");
  function restoreHeading(row) {
    return row.replace(spacedHeading, label => {
      if (!label.includes(" ") || headings.some(name=>name.toLowerCase()===label.toLowerCase())) return label;
      const compact = label.replaceAll(" ","").toLowerCase();
      return headings.find(name => name.replaceAll(" ","").toLowerCase()===compact) || label;
    });
  }

  // Only repair line breaks at recognized metadata boundaries.
  function joinLabels(rows) {
    const result = [];
    for (let i=0;i<rows.length;i++) {
      let row = restoreHeading(rows[i]);
      const next = rows[i+1] || "";
      const partial = /(?:\s+|(?<=[.!?]))(ключевые|key)$/iu.exec(row);
      if (partial && keyword.test(partial[1]+" "+next)) {
        result.push(row.slice(0,partial.index));
        row = partial[1];
      }
      if (/^(?:ключевые|key|список|библиографический)$/iu.test(row) &&
          (keyword.test(row+" "+next) || bibliography.test(row+" "+next))) {
        row += " " + rows[++i];
      }
      if (/^(?:у\s*д\s*к|u\s*d\s*c|грнти|doi|ббк|edn)\s*[:.：–—-]?$/iu.test(row) && rows[i+1]) {
        row += " " + rows[++i];
      }
      if (/^(?:УДК|UDC|ГРНТИ|DOI|EDN|ББК|Страницы|Поступил[ао]?|Принят[ао]?|Received|Accepted|\d\d\s*\.\s*\d\d\s*\.)(?=[\s\d:：.–—-])/iu.test(row)) {
        row = normalizeCode(row).replace(/^((?:УДК|UDC|ГРНТИ|DOI|EDN|ББК|Страницы))\s*[:：–—-]\s*/iu,"$1: ");
      }
      if ((row.replace(keyword,"")==="" || row.replace(abstract,"")==="") && /^[:：–—-]/u.test(rows[i+1] || "")) {
        row = row.replace(/\s*[:.：–—-]$/u,"") + ": " + rows[++i].replace(/^[:：–—-]\s*/u,"");
      }
      result.push(row);
    }
    return result;
  }

  function lines(root) {
    const result = [];
    let line = "";
    function flush() {
      const value = clean(line);
      if (value) result.push(...value.split(inlineLabel));
      line = "";
    }
    function visit(node, upper, font="") {
      if (node.nodeType === 3) {
        let text=node.data;
        if (font==="wingdings") text=text.replace(/[à\uf0e0]/gu,"→");
        if (font==="symbol" && /^\s*(?:УДК|UDC)/iu.test(line+text))
          text=text.replace(/[¢\uf0a2]/gu,"'");
        line += upper ? text.toUpperCase() : text;
        return;
      }
      if (node.nodeType !== 1 || node.matches("script,style,noscript,template,[hidden]")) return;
      const block = node.matches("article,section,div,p,h1,h2,h3,h4,h5,h6,li,br,tr,td,th,pre,blockquote");
      if (block) flush();
      const caps = upper || node.style?.textTransform === "uppercase";
      const family=(node.style?.fontFamily || node.getAttribute("face") || font).split(",")[0].replace(/["']/gu,"").trim().toLowerCase();
      for (const child of node.childNodes) visit(child, caps, family);
      if (block) flush();
    }
    visit(root, false);
    flush();
    return joinLabels(result);
  }

  function repairHeader(rows) {
    const result = [];
    for (let i=0;i<rows.length;i++) {
      let row=rows[i];
      if (abstract.test(row)) return [...result,...rows.slice(i)];
      const next = rows[i+1] || "";
      if (/^©\s*(?:\d{4})?$/u.test(row) && next) continue;
      if (next && !names(row).length && names(row+" "+next).length) {
        row += " " + rows[++i];
      } else if (next && (/@$/u.test(row) || /^@/u.test(next) ||
                 (row.includes("@") && (/\.$/u.test(row) || /^\./u.test(next))))) {
        row += rows[++i];
      } else if (next && ((org.test(row) && /^(?:им\.|имени\s|named after\s)/iu.test(next)) ||
                 (/(?:\sим\.|\sимени|named after)$/iu.test(row) && !abstract.test(next)) ||
                 (/^(?:университет|институт|university|institute)(?:[\s,;»"]|$)/iu.test(next) &&
                   !names(row).length && !row.includes("@") && !org.test(row)))) {
        row += " " + rows[++i];
      }
      if (row.includes("@")) {
        row = row.replace(/\s*@\s*/gu,"@").replace(/([\w-])\s*\.\s*(?=[\w-])/gu,"$1.");
      }
      result.push(row);
    }
    return result;
  }

  function contacts(rows, authors) {
    const addresses = rows.flatMap(row => row.match(email) || []);
    const places = [];
    let group = 0;
    const indexedEmails = new Map();
    for (const row of rows) {
      const index = /^(\d)(?=\d(?:th|st|rd|nd)-year)/iu.exec(row) || /^(\d{1,2})\s*(?=\p{L})/u.exec(row);
      if (index && Number(index[1]) <= authors.length) group = Number(index[1]);
      const addressesInRow = row.match(email);
      if (group && addressesInRow?.length === 1) {
        indexedEmails.set(group, indexedEmails.has(group) ? null : addressesInRow[0]);
      }
      if ((!isOrganization(row) && !legalPrefix.test(row)) || /@|кафедр|department|студент|доцент|профессор|methodologist|методист/iu.test(row)) continue;
      const value = workplace(row.replace(/^\d+\s*/u, ""));
      if (value) places.push({group,value});
    }
    if (addresses.length === authors.length && indexedEmails.size < authors.length) {
      authors.forEach((author, i) => { author.email = addresses[i]; });
    } else {
      for (const [position,address] of indexedEmails) {
        if (address) authors[position-1].email = address;
      }
    }
    if (authors.length === 1) {
      authors[0].organization = places.map(p => p.value).join(", ");
    } else if (places.length === 1) {
      for (const author of authors) author.organization = places[0].value;
    } else if (places.length && places.at(-1).group === authors.length &&
        places.every((p,i) => p.group > (places[i-1]?.group || 0))) {
      authors.forEach((author, i) => { author.organization = places.find(p => p.group > i).value; });
    } else if (places.length) {
      return places.map(p => p.value);
    }
    return [];
  }

  function keywordBlock(rows, start, limit) {
    let end = start+1;
    let text = rows[start].replace(keyword,"");
    while (end < limit) {
      const next = rows[end];
      if (udc.test(next) || rubric.test(next) || abstract.test(next) || keyword.test(next) ||
          copyright.test(next) || names(next).length || bibliography.test(next) || section.test(next)) break;
      const following = rows[end+1] || "";
      const englishTitle = /^ключевые/iu.test(rows[start]) && /^[A-Z]/u.test(next) &&
        !/[а-яё]/iu.test(next) && (copyright.test(following) || names(following).length ||
          (!/[,;]/u.test(next) && next.includes(" ") && !/[,;]$/u.test(text)));
      const russianTitle = /^key/iu.test(rows[start]) && /^[А-ЯЁ«“"]/u.test(next) &&
        !/[a-z]/iu.test(next) && (copyright.test(following) || names(following).length ||
          (!/[,;]/u.test(next) && next.includes(" ") && !/[,;]$/u.test(text)));
      if (englishTitle || russianTitle || (text && /[.!?]$/u.test(text))) break;
      const continued = /[,;]$/u.test(text) || /^[,;]/u.test(next);
      const list = /^\p{Ll}/u.test(next) && !/[.!?]\s+\p{Lu}/u.test(next) &&
        (/[,;]/u.test(next) || section.test(following) || udc.test(following) || /^[A-Z][A-Z ]+/u.test(following));
      if (text && !continued && !list) break;
      if (text && !continued && list) text += ",";
      text = clean(text+" "+next);
      end++;
    }
    if (!text.replace(/[,;\s]/gu,"")) throw Error("Проверьте конец списка ключевых слов");
    return {text,end};
  }

  function splitKeywords(text) {
    // Commas inside balanced quotes and parentheses belong to the term.
    const pairs = {"«":"»","“":"”","„":"“",'"':'"', "(":")","[":"]"};
    const items=[], stack=[];
    let part="";
    const flush=()=>{if (part.trim()) items.push(part.trim());part="";};
    for (const c of text.replace(/\s*\.$/u,"")) {
      if (stack.length && c===stack.at(-1)) {
        stack.pop();
        if (!stack.length && /[”»“"]/u.test(c) && /[,;，；]$/u.test(part)) {
          part=part.slice(0,-1)+c;
          flush();
          continue;
        }
      } else if (pairs[c]) stack.push(pairs[c]);
      if (!stack.length && /[,;，；]/u.test(c)) flush();
      else part+=c;
    }
    flush();
    return stack.length ? text.replace(/\s*\.$/u,"").split(/\s*[,;，；]\s*/u).filter(Boolean) : items;
  }

  function alignKeywords(shorter,longer) {
    if (longer.length!==shorter.length+1) return;
    // A single period separating two phrases, corroborated by the parallel list.
    const candidates=[];
    shorter.forEach((item,i)=>{
      if (/["«»“”„()[\]@:/]/u.test(item) || item.split(".").length!==2) return;
      const parts=item.split(/\.\s+(?=\p{Ll})/u);
      if (parts.length===2 && parts.every(p=>/^\p{L}[\p{L}‑-]+\s+\p{L}[\p{L}‑-]+(?:\s+[\p{L}‑-]+)*$/u.test(p)) &&
          !/(?:^|\s)(?:проф|акад|им|напр|сокр|обл|англ|рус|др|рис|см|etc|vs|e\.g)$/iu.test(parts[0]))
        candidates.push({i,parts});
    });
    if (candidates.length===1) shorter.splice(candidates[0].i,1,...candidates[0].parts);
  }

  function language(rows, keywords) {
    const start = rows.findIndex(row => copyright.test(row) || names(row).length);
    if (start < 0) throw Error("не найдена строка авторов");
    let end = start + 1;
    while (end < rows.length && names(rows[end]).length) end++;
    const authors = rows.slice(start,end).flatMap(names);
    if (!authors.length || rows.slice(start,end).some(row => !names(row).length)) throw Error("не удалось разделить имена авторов");
    let boundary = rows.findIndex(row => abstract.test(row));
    if (boundary >= 0 && rows.slice(boundary+1).some(row=>abstract.test(row))) {
      throw Error("повторная метка аннотации до ключевых слов");
    }
    if (boundary < 0) {
      const lastInfo = rows.findLastIndex((row,i)=>i>=end && (locationLine.test(row) ||
        row.includes("@") || (isOrganization(row) && row.length<220 && !/[.!?]$/u.test(row))));
      boundary = lastInfo < end ? end : lastInfo+1;
      if (start === 0) {
        if (boundary >= rows.length-1) throw Error("проверьте начало аннотации после заголовка");
        boundary++;
        while (boundary < rows.length-1 && /^[^a-zа-яё]*$/u.test(rows[boundary])) boundary++;
      }
    }
    let title = rows.slice(0,start);
    const info = rows.slice(end,boundary);
    if (!title.length) {
      let at = info.length - 1;
      while (at > 0 && !org.test(info[at-1]) && /^[^a-zа-яё]*$/u.test(info[at-1])) at--;
      title = info.splice(at);
    }
    if (!title.length || boundary < end || title.some(s => s.includes("@") || s.length > 600)) throw Error("не удалось отделить заголовок от аннотации");
    const affiliationCandidates = contacts(info,authors);
    const summary = rows.slice(boundary).join(" ").replace(abstract, "");
    if (!summary || !keywords) throw Error("пустая аннотация или ключевые слова");
    return { title: title.join(" "), authors, abstract: summary, affiliationCandidates,
      affiliationReview: authors.some(a => !a.organization),
      keywords: splitKeywords(keywords) };
  }

  // Indices point back to the original rows, including skipped section headings.
  function referenceGroups(rows) {
    const groups = [];
    for (const [i,row] of rows.entries()) {
      if (/^Инструменты вспомогательного назначения[:.]?$/iu.test(row)) continue;
      const prev = groups.at(-1);
      const left = prev?.text || "";
      const url = /https?:\/\/\S+$/iu.test(left) && !/[.)]$/u.test(left) &&
        /^(?!https?:)[a-z0-9%_/?#&=+~.:-]+\s*\((?:дата обращения|accessed|access date)/iu.test(row);
      const link = /\[электронный ресурс\]\.?$/iu.test(left) && /^URL\s*:\s*https?:\/\//iu.test(row);
      const publisher = /[А-ЯЁа-яёA-Za-z]+:\s*$/u.test(left) && /^[А-ЯЁA-Z][^:]{1,60},\s*(?:19|20)\d{2}[.,]/u.test(row);
      if (prev && prev.last===i-1 && (url || link || publisher)) {
        prev.text += (url ? "" : " ") + row;
        prev.last=i;
      } else groups.push({first:i,last:i,text:row});
    }
    return groups;
  }

  const authorInfoHeading = /^(?:сведения об авторах|об авторах|информация об авторах|about the authors|information about the authors)[:.]?$/iu;
  const udcKind = row => {
    if (!udc.test(row)) return "";
    return /^UDC/iu.test(row) ? "en" : "ru";
  };
  const isAuxiliaryRow = row => !/[\p{L}\d]/u.test(row) || rubric.test(row) ||
    Object.values(identifiers).some(pattern => pattern.test(row)) || copyright.test(row);

  function parseArticle(rows, number, file) {
    // Keep the body and references in original order. Only move the parallel tail header in memory.
    const parallelCode = rows.find(row=>/^UDC/iu.test(row) && udc.test(row))?.match(udc)?.[1];
    const refsAt = rows.findIndex(row=>bibliography.test(row));
    const tailKey = refsAt>0 ? rows.findIndex((row,i)=>i>refsAt && keyword.test(row)) : -1;
    if (refsAt>0 && tailKey>refsAt) {
      const tailIsEn = /^key/iu.test(rows[tailKey]);
      const tailUdc = tailIsEn ? /^UDC/iu : /^УДК/iu;
      let tail = rows.findLastIndex((row,i)=>i<tailKey && tailUdc.test(row) && udc.test(row));
      if (tail<=refsAt) {
        // With no UDC/УДК require a distinct capitalized title immediately before the author.
        const titleLine = tailIsEn
          ? text => /^[A-Z(«“"]/u.test(text) && /[A-Z]{3}/u.test(text) &&
              !/[@а-яё]/u.test(text) && (text.match(/[a-z]/gu)?.length || 0) <= 2
          : text => /^[А-ЯЁ(«“"]/u.test(text) && /[А-ЯЁ]{3}/u.test(text) &&
              !/[@a-z]/u.test(text) && (text.match(/[а-яё]/gu)?.length || 0) <= 2;
        const candidates = [];
        for (let i=refsAt+2;i<tailKey;i++) {
          if (!names(rows[i]).length) continue;
          let at=i;
          if (/^\(.+\)$/u.test(rows[at-1])) at--;
          while (at>refsAt+1 && titleLine(rows[at-1])) at--;
          if (at<i && titleLine(rows[at])) candidates.push(at);
        }
        if (candidates.length!==1) throw Error("После библиографии найдены ключевые слова, но начало параллельного заголовка неоднозначно");
        tail = candidates[0];
      }
      const firstKey = rows.findIndex(row=>keyword.test(row));
      if (firstKey < 0 || firstKey >= refsAt) throw Error("Нет ключевых слов перед основным текстом");
      const start = keywordBlock(rows,firstKey,refsAt).end;
      const end = keywordBlock(rows,tailKey,rows.length).end;
      const translatedBefore = rows.findIndex((row,i)=>i>refsAt && i<tail && bibliography.test(row));
      const afterEnd = rows.slice(end);
      const trailingBib = afterEnd.findIndex(row=>bibliography.test(row));
      const trailingRest = trailingBib>=0 && afterEnd.slice(0,trailingBib).every(isAuxiliaryRow)
        ? afterEnd.slice(trailingBib+1).filter(row=>
            identifiers.received.test(row) || identifiers.accepted.test(row) || funding.test(row))
        : afterEnd;
      rows = [...rows.slice(0,start),...rows.slice(tail,end),...rows.slice(start,translatedBefore>0?translatedBefore:tail),...trailingRest];
    }
    const code = rows.slice(0,3).find(row => rubric.test(row))?.match(rubric);
    const classification = rows.find(row => udc.test(row))?.match(udc);
    if (parallelCode && classification?.[1].includes("¢") &&
        classification[1].replace(/¢/gu,"'")===parallelCode) classification[1]=parallelCode;
    const keys = rows.flatMap((row,i) => keyword.test(row) ? [i] : []);
    if (!keys.length || keys.length > 2) throw Error("проверьте границы статей и строки ключевых слов");
    const metadata = {};
    const extra = [];
    const isMetadata = row => {
      for (const [field,pattern] of Object.entries(identifiers)) {
        const match = pattern.exec(row);
        if (!match) continue;
        const value = field === "pages" ? match[1].replace(/\s*[-–—]\s*/u,"-") : match[1];
        if (metadata[field] && metadata[field] !== value) throw Error("несколько значений поля " + field);
        metadata[field] = value;
        extra.push(row);
        return true;
      }
      return false;
    };
    function header(from,to) {
      const block = repairHeader(rows.slice(from,to).filter(row => !udc.test(row) && !rubric.test(row) && !isMetadata(row)));
      const firstAuthor = block.findIndex(row=>names(row).length);
      if (firstAuthor<1) return block;
      const stop = block.findIndex(row=>abstract.test(row));
      const front = stop<0 ? block : block.slice(0,stop);
      if (!front.slice(firstAuthor+1).some(row=>names(row).length)) return block;
      const people = front.filter(row=>names(row).length);
      const info = front.slice(firstAuthor).filter(row=>!names(row).length);
      return [...block.slice(0,firstAuthor),...people,...info,...block.slice(front.length)];
    }
    const keyLang = row => /^ключевые/iu.test(row) ? "ru" : /^key/iu.test(row) ? "en" : "";
    const langs = keys.map(i => keyLang(rows[i]));
    if (langs.some(l => !l) || (langs.length === 2 && langs[0] === langs[1])) {
      throw Error("не удалось разделить русский и английский блоки");
    }
    const firstBlock = keywordBlock(rows,keys[0],keys[1] ?? rows.length);
    const secondBlock = keys.length === 2 ? keywordBlock(rows,keys[1],rows.length) : null;
    const blocksByLang = {};
    const firstLines = header(0,keys[0]);
    blocksByLang[langs[0]] = {
      data: language(firstLines,firstBlock.text),
      evidence: [...firstLines,...rows.slice(keys[0],firstBlock.end)],
    };
    if (secondBlock) {
      const secondLines = header(firstBlock.end,keys[1]);
      blocksByLang[langs[1]] = {
        data: language(secondLines,secondBlock.text),
        evidence: [...secondLines,...rows.slice(keys[1],secondBlock.end)],
      };
    }
    const emptyLang = () => ({authors:[],keywords:[],title:"",abstract:""});
    const ru = blocksByLang.ru?.data ?? emptyLang();
    const en = blocksByLang.en?.data ?? emptyLang();
    if (blocksByLang.ru && blocksByLang.en) {
      alignKeywords(ru.keywords,en.keywords);
      alignKeywords(en.keywords,ru.keywords);
      if (en.authors.length !== ru.authors.length) throw Error("разное количество авторов в двух языковых блоках");
    }
    if ([ru,en].every(block => block.authors.length && block.affiliationCandidates.length === block.authors.length)) {
      for (const block of [ru,en]) {
        block.affiliationMethod = "ordered";
        block.authors.forEach((author,i) => { author.organization = block.affiliationCandidates[i]; });
      }
    }
    const rest = rows.slice(secondBlock?.end ?? firstBlock.end).filter(row =>
      !((identifiers.received.test(row) || identifiers.accepted.test(row)) && isMetadata(row)));
    const refs = rest.findIndex(row => bibliography.test(row));
    const body = rest.slice(0, refs < 0 ? rest.length : refs).join(" ");
    if (!body) throw Error("отсутствует основной текст");
    const authorInfo = rest.findIndex(row => authorInfoHeading.test(row));
    const originalReferences = refs < 0 ? [] : rest.slice(refs+1,authorInfo < 0 ? rest.length : authorInfo).filter(row =>
      !funding.test(row) && !/^(?:Источники фактического материала|Список компьютерных программ|Список (?:использованных )?электронных ресурсов|Электронные ресурсы|Electronic resources(?: referenced)?)[:.]?$/iu.test(row))
      .map(row => row.replace(/^(?:\[\d+\]|\d+[.)])\s*/u,""));
    const references = referenceGroups(originalReferences).map(group=>group.text);
    const {received, accepted, ...codes} = metadata;
    return { number,file,ru,en,body,references,...(originalReferences.length!==references.length?{originalReferences}:{}),dates:{received,accepted},...codes,udc:classification?.[1],
      rubricCode:code?.[1], rubricTitle:code?.[2],funding:rest.find(row => funding.test(row)),
      evidence:{ru:blocksByLang.ru?.evidence ?? [],en:blocksByLang.en?.evidence ?? [],extra} };
  }

  function findArticleStarts(rows) {
    const candidates = [];
    rows.forEach((row,i) => {
      const kind = udcKind(row);
      if (kind) candidates.push({index:i, start:i && rubric.test(rows[i-1]) ? i-1 : i, kind});
    });
    const starts = [];
    let current = null;
    for (let c=0; c<candidates.length; c++) {
      const cand = candidates[c];
      if (!current) {
        starts.push(cand.start);
        current = {...cand, hasParallel:false};
        continue;
      }
      if (!current.hasParallel && cand.kind !== current.kind) {
        const prevSlice = rows.slice(current.index, cand.start);
        const prevBib = prevSlice.some(row => bibliography.test(row));
        const prevKey = prevSlice.findIndex(row => keyword.test(row));
        let inlineParallel = false;
        if (!prevBib && prevKey >= 0) {
          try {
            const kwEnd = keywordBlock(prevSlice, prevKey, prevSlice.length).end;
            inlineParallel = prevSlice.slice(kwEnd).every(isAuxiliaryRow);
          } catch {}
        }
        if (inlineParallel) {
          current.hasParallel = true;
          continue;
        }
        const nextBoundary = c + 1 < candidates.length ? candidates[c + 1].start : rows.length;
        const candSlice = rows.slice(cand.index, nextBoundary);
        const candKeyPattern = cand.kind === "en" ? /^key/iu : /^ключевые/iu;
        const candKey = candSlice.findIndex(row => keyword.test(row) && candKeyPattern.test(row));
        let trailingParallel = false;
        if (candKey >= 0) {
          try {
            const candEnd = keywordBlock(candSlice, candKey, candSlice.length).end;
            const afterKw = candSlice.slice(candEnd);
            const afterBib = afterKw.findIndex(row => bibliography.test(row));
            trailingParallel = afterBib >= 0
              ? afterKw.slice(0, afterBib).every(isAuxiliaryRow)
              : afterKw.every(row => isAuxiliaryRow(row) || funding.test(row) || authorInfoHeading.test(row));
          } catch {}
        }
        if (trailingParallel) {
          current.hasParallel = true;
          continue;
        }
      }
      starts.push(cand.start);
      current = {...cand, hasParallel:false};
    }
    return starts;
  }

  function parse(root, projectId, caption, file = "Источник Articulus") {
    const blocks = [...root.querySelectorAll("article")].filter(el => !el.parentElement?.closest("article"));
    const groups = [];
    for (const block of blocks.length ? blocks : [root]) {
      const rows = lines(block);
      const starts = findArticleStarts(rows);
      if (starts.length && rows.slice(0, starts[0]).some(row => keyword.test(row))) {
        throw Error("Перед первым УДК/UDC найдена ещё одна статья. Проверьте разделители.");
      }
      if (!starts.length) starts.push(0);
      for (const [i,start] of starts.entries()) groups.push(rows.slice(start,starts[i+1]));
    }
    const seen = new Set();
    const articles = groups.map((rows,i) => {
      try {
        const article = parseArticle(rows,i+1,file);
        const meta = blocks.length===groups.length ? blocks[i].dataset : {};
        for (const [field,value,pattern] of [
          ["doi",meta.markupDoi,/^10\.\d{4,9}\/[\w./:-]+$/u],
          ["pages",meta.markupPages,/^\d+-\d+$/u],
          ["rubricCode",meta.markupRubric,/^\d\d\.\d\d\.\d\d$/u]
        ]) {
          if (!value) continue;
          if (!pattern.test(value) || (article[field] && article[field]!==value))
            throw Error("Проверьте значение в HTM и тексте статьи — " + field);
          article[field] = value;
        }
        const title = (article.ru.title || article.en.title).toLowerCase();
        if (seen.has(title)) throw Error("заголовок повторяется");
        seen.add(title);
        return article;
      } catch (error) {
        throw Error("Статья № " + (i+1) + ". " + error.message);
      }
    });
    return {schema:1,projectId,caption,archive:file,journal:caption,year:"",issue:"",articles};
  }

  return {parse,splitKeywords,alignKeywords,referenceGroups,workplace,withoutAddress,clean,normalizeCode,abstract,keyword};
})();

