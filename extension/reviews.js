"use strict";

window.MarkupReviews = (() => {
  const clean = window.MarkupSource.clean;
  const key = text => clean(text).toLowerCase().replace(/ё/gu,"е").replace(/[^\p{L}\d]/gu,"");
  const heading = /(?:^|\n)\s*р\s*е\s*ц\s*е\s*н\s*з\s*и\s*я\s*[:.–—-]?\s*(?=на\s+(?:(?:научную|обзорную|научно-практическую)\s+)?статью)/iu;
  const signature = /^(?:рецензент(?:\s|:|$)|(?:и\.?\s*о\.?\s*)?(?:старший научный сотрудник|научный сотрудник|профессор|доцент|заведующ|кандидат|доктор|канд\.|д-р|д\.\s*[а-я]\.|к\.\s*[а-я]\.)|\d{1,2}\s+(?:[а-я]+|\.\d\d\.)\s*\d{4}|\d\d[./]\d\d[./]\d{4})/iu;
  const conclusion = /(?:рекоменд(?:ован|ует)|публик(?:аци|овать)|опубликован|принят[аь]? к печати|представлен[ао]? к печати|заслуживает|печат[ьи])/iu;
  const person = /(?:^|[\s,:;])(?:([А-ЯЁ][а-яё-]+)\s+([А-ЯЁ])\.\s*([А-ЯЁ])\.?|([А-ЯЁ])\.\s*([А-ЯЁ])\.\s*([А-ЯЁ][а-яё-]+)|([А-ЯЁ][а-яё-]+)\s+([А-ЯЁ][а-яё]+)\s+([А-ЯЁ][а-яё]+(?:вич|вна|ична)))(?=$|[\s,;])/u;

  function paragraphs(html) {
    const template = document.createElement("template");
    template.innerHTML = html.replace(/[\r\n]+/gu," ");
    const root = template.content;
    for (const tag of root.querySelectorAll("style,script,noscript,template,[hidden]")) tag.remove();
    for (const block of root.querySelectorAll("p,div,h1,h2,h3,h4,h5,h6,li,br,td,tr,blockquote")) {
      block.before("\n");
      block.after("\n");
    }
    return root.textContent.split(/\r?\n/u).map(clean).filter(Boolean);
  }

  const kurskUniversity = "Курский государственный университет";
  const abbreviation = /^[А-ЯЁ]{2,12}$/u;

  function universityIndex(organizations) {
    const index = new Map();
    function add(short,full) {
      const code = key(short);
      if (!index.has(code)) index.set(code,new Map());
      index.get(code).set(key(full),full);
    }
    add("КГУ",kurskUniversity);
    add("КГУУ",kurskUniversity);
    for (const organization of organizations) {
      const source = window.MarkupSource.workplace(organization);
      const explicit = source.match(/\s*\(([А-ЯЁ]{2,12})\)$/u);
      const full = source.replace(/\s*\([А-ЯЁ]{2,12}\)$/u,"").replace(/^«(.+)»$/u,"$1");
      if (/[,;@]/u.test(full)) continue;
      const base = full.split(/\s+(?:им\.|имени)\s*/iu)[0];
      if (!/\s(?:университет|институт|академия)$/iu.test(base)) continue;
      if (explicit) add(explicit[1],full);
      const words = base.match(/[А-ЯЁа-яё]+/gu) || [];
      const initials = words.filter(w=>!/^(и|в|по|при)$/iu.test(w)).map(w=>w[0]).join("");
      if (initials.length>=3) add(initials,full);
    }
    return index;
  }

  function resolveOrganizations(reviews,articles) {
    const organizations = reviews.map(r=>r.organization);
    for (const article of articles) {
      for (const field of article.root?.querySelectorAll('p[id$="RUSA03DAT"]') || []) {
        organizations.push(field.textContent);
      }
    }
    const index = universityIndex(organizations);
    return reviews.map(review=>{
      const short = review.organization;
      if (!short) return review;
      const abbreviated = abbreviation.test(short);
      const options = index.get(key(short));
      if (abbreviated && options?.size !== 1) return {...review,unresolved:true};
      const organization = abbreviated ? options.values().next().value : short;
      const aliases = new Set();
      for (const [code, candidates] of index) {
        if (candidates.size === 1 && candidates.has(key(organization))) aliases.add(code);
      }
      return {...review,organization,aliases,short:abbreviated ? short : ""};
    });
  }

  function identify(lines) {
    const tail = clean(lines.join(" ")).replace(/([А-ЯЁ])\s+\./gu,"$1.");
    const match = tail.match(person);
    const surname = match?.[1] || match?.[6] || match?.[7] || "";
    const initials = match ? (match[2] || match[4] || match[8][0]) + "." +
      (match[3] || match[5] || match[9][0]) + "." : "";
    const rest = clean(tail.replace(person," ").replace(/(?:тел\.?|телефон|e[-‑]?mail|электронная почта)\s*:.*/iu,"")
      .replace(/\+?\d[\d ()-]{6,}\d.*$/u,""));
    let organization = "";
    const quoted = rest.match(/«([^»]*(?:университет|институт|школа|лицей|колледж|гимназия|академия|центр)[^»]*)»/iu);
    const expanded = rest.match(/(?:^|\s)([А-ЯЁ][а-яё-]+(?:\s+[а-яё-]+){0,5}\s+(?:университет(?:а)?|институт(?:а)?|академи[ия]|колледж(?:а)?|гимнази[ия]|школ[аы])(?:\s+им\.\s*[А-ЯЁ]\.\s*[А-ЯЁ]\.\s*[А-ЯЁ][а-яё-]+)?)(?=[,.\s]|$)/u);
    const short = rest.replace(/(?<!\p{L})к[\s.]*г[\s.]*у(?:[\s.]*у)?(?!\p{L})/giu,s=>key(s).toUpperCase())
      .replace(/(?<!\p{L})(?:[А-ЯЁ]\.\s*){2,}[А-ЯЁ]\.?(?!\p{L})/gu,s=>key(s).toUpperCase())
      .replace(/[«»"()]/gu," ").match(/(?:^|\s)([А-ЯЁ]{2,12}(?:\s+РАН)?)(?=[,.;:]*(?:\s|$))/gu) || [];
    if (quoted) organization = quoted[1];
    else if (expanded) {
      organization = expanded[1].replace(/ского государственного университета$/u,"ский государственный университет");
    } else {
      const orgs = short.map(clean).filter(s=>! /^(?:ВО|СПО|ФГБОУ|ГБОУ|ДПО|ФГАОУ|ФГБУ|МБОУ|РФ)$/u.test(s));
      if (orgs.length===1) organization=orgs[0];
    }
    return {surname,initials,organization:window.MarkupSource.workplace(organization)};
  }

  async function parse(file) {
    const bytes = await file.arrayBuffer();
    let html;
    try { html = new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
    catch { html = new TextDecoder("windows-1251").decode(bytes); }
    const raw = paragraphs(html).join("\n").replace(/([.!?»”"])\s+(?=рецензент\s*[:：])/giu,"$1\n");
    const start = heading.exec(raw);
    if (!start) throw Error("Нет заголовка «Рецензия на статью».");
    const rows = raw.slice(start.index+start[0].length).split("\n").filter(Boolean);
    let end = -1;
    for (let i=1;i<rows.length;i++) {
      if (!signature.test(rows[i])) continue;
      const before = rows[i-1];
      if (conclusion.test(before.slice(-800)) && /[.!?»”"]$/u.test(before)) {
        end=i;
        break;
      }
    }
    if (end < 0) throw Error("Не удалось отделить подпись от заключения.");
    const text = rows.slice(0,end).join("@@");
    const reviewer = identify(rows.slice(end));
    return {file:file.name, text, ...reviewer, signature:rows.slice(end).join(" ")};
  }

  function match(reviews,articles) {
    if (reviews.length!==articles.length) throw Error("Рецензий: "+reviews.length+". В проекте статей: "+articles.length+". Нужен один HTM на статью.");
    const matched = new Map();
    const numbers = reviews.map(r=>Number(/^(?:№\s*)?(\d+)(?=[._\s)‐‑‒–—-]|$)/u.exec(clean(r.file))?.[1]));
    const sequential = new Set(numbers).size === articles.length &&
      numbers.every(n=>n>=1 && n<=articles.length);
    for (const [i,review] of resolveOrganizations(reviews,articles).entries()) {
      const fragment = key(review.text.slice(0,1600));
      const possible = articles.filter(a=>fragment.includes(key(a.title)));
      const item = possible.length===1 ? possible[0] : null;
      if (!item || matched.has(item.order)) throw Error("Не удалось однозначно сверить заглавие в «"+review.file+"».");
      if (sequential && numbers[i]!==item.order) {
        throw Error("Номер файла «"+review.file+"» расходится с заглавием статьи № "+item.order+".");
      }
      matched.set(item.order,review);
    }
    return articles.map(a=>({...a,...matched.get(a.order)}));
  }

  function article(root,order,id) {
    let titles = root.querySelectorAll("p[id='p005RUSDAT']");
    if (!titles.length) titles = root.querySelectorAll("p[id='p005ENGDAT']");
    const people = [...root.querySelectorAll("li[id]")].filter(li=>/^n004\d{3}$/u.test(li.id));
    if (titles.length!==1 || !clean(titles[0].textContent) || !people.length) {
      throw Error("Статья № "+order+". Сначала разметьте заголовок и авторов.");
    }
    const reviewers = people.filter(li=>[...li.querySelectorAll("p")].some(p=>
      p.id.endsWith("A11DAT") || (p.id.endsWith("A07DAT") && key(p.textContent)==="рецензент")));
    if (reviewers.length>1) throw Error("Статья № "+order+". Найдено несколько рецензентов.");
    const index = reviewers.length ? Number(reviewers[0].id.slice(4)) :
      Math.max(...people.map(p=>Number(p.id.slice(4))))+1;
    if (index>999) throw Error("Превышено число авторов.");
    return {title:clean(titles[0].textContent),order,id,index};
  }

  function fields(review) {
    const id = "n004"+String(review.index).padStart(3,"0");
    const path = [{id:"n004",name:"Авторы"},{id,name:"Автор "+review.index}];
    const role = {path:[...path,{id:id+"A07DAT"}],value:"Рецензент",elementId:"e00111"};
    const lang = {id:id+"RUS",name:"Язык RUS",elementId:"e10111"};
    const entries = [
      ["A01","Фамилия",review.surname],
      ["A02","Имя Отчество",review.initials],
      ["A03","Место работы",review.organization],
      ["A11","Рецензия",review.text],
    ];
    return [role,...entries.filter(([, ,value])=>value).map(([suffix,name,value])=>{
      const branch = {id:lang.id+suffix,name};
      return {path:[...path,lang,branch,{id:branch.id+"DAT"}],value,elementId:"e01111"};
    })];
  }

  function missing(root,review,id) {
    const current = article(root,review.order,id);
    if (current.id!==review.id || current.index!==review.index || key(current.title)!==key(review.title)) {
      throw Error("Изменились статья или состав авторов № "+review.order+".");
    }
    const absent = [];
    const comparable = value=>window.MarkupAudit.comparable(value.replace(/(?:@@|[\x15\n])+/gu," "));
    for (const field of fields(review)) {
      const fieldId = field.path.at(-1).id;
      const actual = [...root.querySelectorAll("p[id='p"+fieldId.slice(1)+"']")].map(p=>p.textContent).filter(clean);
      if (!actual.length) absent.push(field);
      else if (actual.length===1 && fieldId.endsWith("RUSA03DAT") &&
          review.aliases?.has(key(window.MarkupSource.workplace(actual[0]))) &&
          comparable(actual[0])!==comparable(field.value)) {
        review.previousOrganization = clean(actual[0]);
        absent.push({...field,replaceId:fieldId});
      } else if (actual.length!==1 || comparable(actual[0])!==comparable(field.value)) {
        throw Error("Статья № "+review.order+". Уже есть другие данные рецензента ("+fieldId+").");
      }
    }
    return absent;
  }

  function preview(panel,items) {
    const dialog = panel.getElementById("review-dialog");
    const list = panel.getElementById("review-list");
    panel.getElementById("review-title").textContent = "Рецензии · "+items.length+" · без организации "+items.filter(item=>!item.organization).length;
    list.replaceChildren();
    for (const item of items) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = item.order+". "+(item.surname || "Без фамилии")+" "+item.initials+" · "+
        (item.previousOrganization || item.short ? (item.previousOrganization || item.short)+" → " : "")+(item.organization || "Место работы не найдено")+
        (item.unresolved ? " · проверьте сокращение" : "")+(item.done ? " · уже записано" : "");
      details.append(summary);
      const source = document.createElement("p");
      source.textContent = item.file+"\n"+item.title+"\n\nПодпись в документе\n"+item.signature;
      details.append(source);
      for (const [field,label] of [["surname","Фамилия"],["initials","Инициалы"],["organization","Место работы"]]) {
        const input = document.createElement("input");
        input.placeholder=label;
        input.setAttribute("aria-label",label);
        input.value=item[field];
        input.disabled=item.done;
        input.oninput=()=>{item[field]=clean(input.value);};
        details.append(input);
      }
      const text = document.createElement("p");
      text.textContent=item.text.replaceAll("@@","\n");
      details.append(text);
      list.append(details);
    }
    dialog.returnValue="";
    panel.getElementById("review-cancel").onclick=()=>dialog.close("cancel");
    return new Promise(resolve=>{
      dialog.addEventListener("close",()=>{
        list.replaceChildren();
        resolve(dialog.returnValue==="apply");
      },{once:true});
      dialog.showModal();
    });
  }

  return {parse,match,article,missing,preview};
})();
