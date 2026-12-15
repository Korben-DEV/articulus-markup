"use strict";

window.MarkupContents = (() => {
  // Read only the main OOXML document, never external relationships or embedded objects.
  async function documentXml(buffer) {
    const view = new DataView(buffer);
    const word = offset => view.getUint16(offset, true);
    const dword = offset => view.getUint32(offset, true);
    const decoder = new TextDecoder();
    let end = buffer.byteLength - 22;
    while (end >= Math.max(0, buffer.byteLength - 65557) && dword(end) !== 0x06054b50) end--;
    if (end < 0 || dword(end) !== 0x06054b50) throw Error("Выберите содержание в формате DOCX.");
    let pos = dword(end + 16);
    for (let i = 0; i < word(end + 10); i++) {
      if (dword(pos) !== 0x02014b50) break;
      const length = word(pos + 28);
      const path = decoder.decode(new Uint8Array(buffer, pos + 46, length));
      if (path === "word/document.xml") {
        const local = dword(pos + 42);
        const start = local + 30 + word(local + 26) + word(local + 28);
        const bytes = new Uint8Array(buffer, start, dword(pos + 20));
        const method = word(pos + 10);
        if (method === 0) return decoder.decode(bytes);
        if (method !== 8) throw Error("Неподдерживаемое сжатие DOCX.");
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        const reader = stream.getReader();
        let text = "";
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return text + decoder.decode();
          text += decoder.decode(chunk.value, {stream:true});
          if (text.length > 12000000) {
            await reader.cancel();
            throw Error("Содержание слишком большое.");
          }
        }
      }
      pos += 46 + length + word(pos + 30) + word(pos + 32);
    }
    throw Error("Текст содержания не найден в DOCX.");
  }

  const words = text => text.toLowerCase().replace(/ё/gu, "е").match(/[\p{L}\d]+/gu) || [];

  async function read(file, articles) {
    const xml = new DOMParser().parseFromString(await documentXml(await file.arrayBuffer()), "application/xml");
    const namespace = xml.documentElement.namespaceURI;
    const elements = (node,name) => Array.from(node.getElementsByTagNameNS(namespace,name));
    const paragraphs = elements(xml,"p").map(p => window.MarkupSource.normalizeCode(
      Array.from(p.getElementsByTagNameNS(namespace,"*"))
        .filter(el=>["t","br","tab","cr"].includes(el.localName))
        .map(el=>el.localName==="t" ? el.textContent : " ").join(""))).filter(Boolean);
    const entries = [];
    let lines = [];
    for (const paragraph of paragraphs) {
      const match = /(?:^|\s)(?:ГРНТИ\s*[:：–—-]?\s*)?(\d\d\.\d\d\.\d\d)\s*[.;]?$/iu.exec(paragraph);
      if (!match) {
        lines.push(paragraph);
        continue;
      }
      lines.push(paragraph.slice(0,match.index));
      entries.push({code:match[1], text:lines.join(" ")});
      lines = [];
    }
    if (entries.length !== articles.length) {
      throw Error("Кодов в содержании: " + entries.length + ". Статей: " + articles.length + ". Проверьте DOCX.");
    }
    return entries.map(({code,text},i) => {
      const article = articles[i];
      const tokens = words(text);
      const primaryTitle = article.ru.title || article.en.title;
      const title = words(primaryTitle);
      const authors = article.ru.authors.length ? article.ru.authors : article.en.authors;
      const matches = title.filter(token => tokens.includes(token)).length;
      if (!authors.every(a => tokens.join("").includes(words(a.surname).join(""))) ||
          matches < Math.ceil(title.length * 0.8) ||
          (article.rubricCode && article.rubricCode !== code)) {
        throw Error("Статья № " + article.number + ". Проверьте авторов, заглавие и рубрику в содержании.");
      }
      return {title:primaryTitle,code};
    });
  }

  return {read};
})();

