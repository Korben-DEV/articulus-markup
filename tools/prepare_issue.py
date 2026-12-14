import argparse
import io
import json
import re
import subprocess
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
ABSTRACT = re.compile(r"^(?:аннотация|резюме|abstract|annotation|summary)\s*[:.\-–]\s*", re.I)
KEYWORDS = re.compile(r"^(?:ключевые\s+слова|key\s*words)\s*[:.\-–]\s*", re.I)
UDC = re.compile(r"^(?:УДК|UDC)\s*[:.]?\s+(?=\d)", re.I)
CITY = re.compile(r"(?:\b(?:Россия|Russia|Russian Federation)[.]?$)|^(?:г\.|город\s)", re.I)
REFS = re.compile(r"^(?:список\s+(?:использованной\s+)?(?:литературы|источников)(?:\s+и\s+литературы)?|литература|библиографический\s+список|источники|references|bibliography)\s*[:.]?$", re.I)
RUBRIC = re.compile(r"^(\d\d\.\d\d\.\d\d)\s+(.+)$")
REF_NUMBER = re.compile(r"^\s*(?:\[(\d+)\]|(\d+)[.)])\s+")
NAME = re.compile(r"^((?:[^\W\d_]{1,2}\.\s*){1,4})(.+)$", re.UNICODE)
REVERSED_NAME = re.compile(r"^(.+?)\s+((?:[^\W\d_]{1,2}\.\s*){1,4})$", re.UNICODE)
EMAIL = re.compile(r"(?<![\w.+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}(?![\w-])", re.I | re.ASCII)
EMAIL_LINE = re.compile(r"^(?:(?:[eе][- ]?mail|электронная почта|электронный адрес)\s*[:–-]?\s*)?" + EMAIL.pattern + r"[.;]?$", re.I)
SUPERVISOR = r"(?:научн(?:ый|ая)\s+руководител(?:ь|ьница)|науч\.\s*рук\.|(?:academic|scientific|research) supervisor)"
SUPERVISOR_LABEL = re.compile(r"(?:^|[(,;:–—-])\s*" + SUPERVISOR + r"(?=\s|[:.)–—-]|$)", re.I)
SUPERVISOR_BYLINE = re.compile(r"\s*\(" + SUPERVISOR + r"\)\s*$|^" + SUPERVISOR + r"\s*:\s*", re.I)
AUTHORS_INFO = re.compile(r"^(?:(?:сведения )?об (?:авторе|авторах)|(?:information )?about the authors?)\s*[:.]?$", re.I)
SUPERSCRIPTS = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹", "0123456789")
AUTHOR_REF = re.compile(r"\s*(?:\[([1-9]\d*(?:\s*[,;]\s*[1-9]\d*)*)\]|\(([1-9]\d*(?:\s*[,;]\s*[1-9]\d*)*)\)|([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|([1-9]\d*))$")
ORG_REF = re.compile(r"^(?:\[([1-9]\d*)\]|\(([1-9]\d*)\)|([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|([1-9]\d*)(?=[.)\s]))[.)]?\s*(.+)$")
ORG_START = re.compile(r"\b(?:университет|институт|академия|школа|колледж|гимназия|лицей|University|Institute|Academy|School|College|Gymnasium)\b|^(?:МКОУ|МБОУ|МОУ|ОГБОУ|ОБПОУ|ГБОУ|ФГБОУ|БОУ|Municipal|Comprehensive|Secondary|MBOU|MKOU)\b", re.I)


def clean(text):
    return " ".join(unicodedata.normalize("NFC", text).split())


def signature(text):
    return "".join(c for c in clean(text).casefold().replace("ё", "е") if c.isalnum())


def paragraphs(docx):
    with ZipFile(io.BytesIO(docx)) as package:
        root = ET.fromstring(package.read("word/document.xml"))
    lines = []
    for entry in root.find(W + "body").iter(W + "p"):
        parts = []
        for element in entry.iter():
            if element.tag == W + "t":
                parts.append(element.text or "")
            elif element.tag in (W + "tab", W + "br", W + "cr"):
                parts.append(" ")
        if line := clean("".join(parts)):
            lines.append(line)
    return lines


def blocks(lines):
    starts = [i for i, line in enumerate(lines) if UDC.match(line)]
    return [lines[start:end] for start, end in zip(starts, starts[1:] + [len(lines)])]


def split_names(text):
    people = []
    for part in re.split(r"\s*[,;](?![^()[\]]*[\])])\s*", text):
        part, supervisor = SUPERVISOR_BYLINE.subn("", part)
        reference = AUTHOR_REF.search(part)
        if reference:
            part = part[:reference.start()].rstrip()
        match = NAME.fullmatch(part)
        if match:
            initials, surname = match.groups()
        else:
            match = REVERSED_NAME.fullmatch(part)
            if not match:
                raise ValueError(f"Не распознано имя «{part}»")
            surname, initials = match.groups()
        person = {"surname": surname.strip(), "initials": re.sub(r"\s+", "", initials)}
        if reference:
            person["_affiliationIds"] = re.findall(r"\d+", next(value for value in reference.groups() if value).translate(SUPERSCRIPTS))
        if supervisor:
            person["scientificSupervisor"] = True
        people.append(person)
    return people


def organization_lines(lines):
    numbered, plain = {}, []
    current = None
    for line in (item.strip(" ,") for line in lines for item in line.split(";") if item.strip(" ,")):
        if match := ORG_REF.fullmatch(line):
            current = next(value for value in match.groups()[:-1] if value).translate(SUPERSCRIPTS)
            numbered.setdefault(current, []).append(match[5])
        elif current is not None and not ORG_START.search(line):
            numbered[current][-1] += " " + line
        elif plain and (not ORG_START.search(line) or line.startswith(("«", '"', "“"))):
            current = None
            plain[-1] += " " + line
        else:
            current = None
            plain.append(line)
    return numbered, plain


def read_affiliations(people, lines):
    numbered, plain = organization_lines(lines)
    explicit = re.compile(r"^(.+?)\s+[—–-]\s+(.+)$")
    named = {}
    for line in plain:
        match = explicit.fullmatch(line)
        if not match:
            continue
        owner, organization = match.groups()
        owners = [index for index, person in enumerate(people)
                  if signature(owner) in {signature(person["surname"]),
                                           signature(person["initials"] + person["surname"]),
                                           signature(person["surname"] + person["initials"])}]
        if len(owners) == 1:
            named.setdefault(owners[0], []).append(organization)
    tagged = named or numbered or any(person.get("_affiliationIds") for person in people)
    for index, person in enumerate(people):
        refs = person.pop("_affiliationIds", [])
        if named:
            organizations = named.get(index, [])
        elif tagged:
            organizations = [numbered[ref][0] for ref in refs] if refs and all(len(numbered.get(ref, [])) == 1 for ref in refs) else []
        else:
            organizations = plain if len(people) == 1 or len(plain) == 1 else []
        person["organization"] = ", ".join(dict.fromkeys(organizations))
    return {
        "affiliationReview": any(not person["organization"] for person in people),
        "affiliationMethod": "explicit" if tagged else "shared" if len(plain) == 1 else "listed",
        "affiliationCandidates": plain or [org for values in numbered.values() for org in values],
    }


def resolve_affiliations(articles):
    def person_key(person):
        return signature(person["surname"] + " " + person["initials"])

    known = {"ru": {}, "en": {}}
    translations = {"ru": {}, "en": {}}
    for article in articles:
        for lang in known:
            for person in article[lang]["authors"]:
                if person["organization"]:
                    known[lang].setdefault(person_key(person), set()).add(signature(person["organization"]))
        for ru, en in zip(article["ru"]["authors"], article["en"]["authors"]):
            if ru["organization"] and en["organization"]:
                for lang, source, target in (("ru", en, ru), ("en", ru, en)):
                    key = signature(source["organization"])
                    translations[lang].setdefault(key, {})[signature(target["organization"])] = target["organization"]
    for article in articles:
        sources = [article[lang] for lang in known]
        ordered = []
        for lang, source in zip(known, sources):
            candidates = source["affiliationCandidates"]
            if not candidates and source["affiliationMethod"] == "listed":
                other = article["en" if lang == "ru" else "ru"]
                mapped = False
                for person, peer in zip(source["authors"], other["authors"]):
                    options = translations[lang].get(signature(peer["organization"]), {})
                    if len(options) == 1:
                        person["organization"] = next(iter(options.values()))
                        mapped = True
                if mapped:
                    source.update(affiliationMethod="bilingual_reference",
                                  affiliationReview=any(not person["organization"] for person in source["authors"]))
            if source["affiliationMethod"] != "listed" or not source["affiliationReview"]:
                continue
            people = source["authors"]
            keys = [signature(org) for org in candidates]
            if len(keys) != len(people) or len(set(keys)) != len(keys):
                continue
            matches = [set(keys) & known[lang].get(person_key(person), set()) for person in people]
            if all(len(match) <= 1 for match in matches):
                assigned = {index: next(iter(match)) for index, match in enumerate(matches) if match}
                if len(set(assigned.values())) == len(assigned) == len(people) - 1:
                    missing = next(index for index in range(len(people)) if index not in assigned)
                    assigned[missing] = next(key for key in keys if key not in assigned.values())
                if len(set(assigned.values())) == len(assigned) == len(people):
                    for index, person in enumerate(people):
                        person["organization"] = candidates[keys.index(assigned[index])]
                    source.update(affiliationMethod="cross_reference", affiliationReview=False)
                    continue
            consistent = all(not match or match == {key} for match, key in zip(matches, keys))
            if consistent:
                ordered.append(source)
        agreements = [source in ordered or
                      source["affiliationMethod"] == "cross_reference" and
                      [person["organization"] for person in source["authors"]] == source["affiliationCandidates"]
                      for source in sources]
        if all(agreements):
            for source in ordered:
                for person, organization in zip(source["authors"], source["affiliationCandidates"]):
                    person["organization"] = organization
                source.update(affiliationMethod="ordered", affiliationReview=False)


def metadata(group):
    ai = next(i for i, line in enumerate(group) if ABSTRACT.match(line))
    ki = next(i for i, line in enumerate(group) if KEYWORDS.match(line))
    city = max((i for i, line in enumerate(group[2:ai], 2) if CITY.search(line)), default=ai - 1)
    title_start = city + 1 if CITY.search(group[city]) else city
    people = split_names(group[1])
    is_contact = lambda line: EMAIL.search(line) or SUPERVISOR_LABEL.search(line)
    org_lines = [line for line in group[2:city] if not is_contact(line)]
    affiliations = read_affiliations(people, org_lines)
    title = " ".join(line for line in group[title_start:ai] if not is_contact(line))
    if not title or ki <= ai:
        raise ValueError("Не обнаружены заглавие или аннотация")
    return {
        "title": title, **affiliations,
        "authors": people,
        "abstract": " ".join([ABSTRACT.sub("", group[ai], count=1), *group[ai + 1:ki]]),
        "keywords": [item.strip(" .") for item in re.split(r"[;,]", " ".join([KEYWORDS.sub("", group[ki], count=1), *group[ki + 1:]])) if item.strip(" .")],
    }


def add_author_contacts(lines, ru, en, ru_group, en_group):
    def header(text):
        return text[:next((i for i, line in enumerate(text) if ABSTRACT.match(line)), 0)]

    authors = list(zip(ru["authors"], en["authors"]))
    surnames = [[re.compile(r"(?<!\w)" + re.escape(person["surname"]) + r"(?!\w)", re.I)
                 for person in pair] for pair in authors]
    emails = [set() for _ in authors]
    supervisors = {index for index, pair in enumerate(authors) if any(person.get("scientificSupervisor") for person in pair)}
    author_info = next((i + 1 for i, line in enumerate(lines) if AUTHORS_INFO.fullmatch(line)), len(lines))
    for line in (*header(ru_group), *header(en_group), *header(lines), *lines[author_info:]):
        addresses = EMAIL.findall(line)
        supervisor = SUPERVISOR_LABEL.search(line)
        if not addresses and not supervisor:
            continue
        identity = EMAIL.sub("", line)
        owners = [index for index, names in enumerate(surnames) if any(name.search(identity) for name in names)]
        if len(owners) == 1:
            index = owners[0]
            emails[index].update(address.lower() for address in addresses)
            if supervisor:
                supervisors.add(index)
        elif len(authors) == 1 and not owners and EMAIL_LINE.fullmatch(line):
            emails[0].update(address.lower() for address in addresses)
    for index, pair in enumerate(authors):
        for person in pair:
            if len(emails[index]) == 1:
                person["email"] = next(iter(emails[index]))
            if index in supervisors:
                person["scientificSupervisor"] = True


def read_doc(name, data):
    if name.lower().endswith(".docx"):
        return paragraphs(data)
    if not data.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
        raise ValueError(f"Неизвестный формат файла {name}")
    temp_root = Path(__file__).resolve().parents[1] / "work"
    temp_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="articulus-", dir=temp_root) as tmp:
        source, target = Path(tmp) / "article.doc", Path(tmp) / "article.docx"
        source.write_bytes(data)
        subprocess.run(["pwsh", "-NoProfile", "-File", str(Path(__file__).with_name("convert-doc.ps1")),
                        str(source), str(target)], check=True, timeout=90)
        return paragraphs(target.read_bytes())


def extract_references(lines):
    if not lines:
        return []
    numbers = [REF_NUMBER.match(line) for line in lines]
    labels = [int(m.group(1) or m.group(2)) for m in numbers if m]
    if not labels:
        return lines
    if labels != list(range(1, len(labels) + 1)) or not numbers[0]:
        raise ValueError("В библиографии нарушена явная нумерация")
    items = []
    for line, match in zip(lines, numbers):
        if match:
            items.append(line[match.end():])
        else:
            items[-1] += " " + line
    return items


def make_article(index, name, lines, ru, en, udc):
    ending = max(i for i, line in enumerate(lines) if KEYWORDS.match(line)) + 1
    author_info = next((i for i, line in enumerate(lines[ending:], ending) if AUTHORS_INFO.fullmatch(line)), len(lines))
    ref_at = next((i for i, line in enumerate(lines[ending:author_info], ending) if REFS.fullmatch(line)), author_info)
    if ref_at <= ending:
        raise ValueError("Не найден основной текст после ключевых слов")
    dates = {}
    ranges = set()
    for line in (*lines[:ending], *lines[-6:]):
        if match := re.match(r"^(?:Поступил[ао]?\s*(?:в редакцию)?|Received)\s*[:.]?\s*(\d{1,2}\.\d{1,2}\.\d{4})", line, re.I):
            dates["received"] = match[1]
        if match := re.match(r"^(?:Принят[ао]?\s*(?:к публикации|в печать)?|Accepted)\s*[:.]?\s*(\d{1,2}\.\d{1,2}\.\d{4})", line, re.I):
            dates["accepted"] = match[1]
        if match := re.fullmatch(r"Страницы\s*[:.]\s*(\d+(?:\s*[-–—]\s*\d+)?)", line, re.I):
            ranges.add(re.sub(r"\s*[-–—]\s*", "-", match[1]))
    if len(ranges) > 1:
        raise ValueError("В тексте указано несколько диапазонов страниц")
    body = [line for line in lines[ending:ref_at] if not re.match(r"^(?:Поступил|Принят|Received\b|Accepted\b)", line, re.I)]
    if not body:
        raise ValueError("Пустой индекс-текст")
    refs = extract_references(lines[ref_at + 1:author_info])
    rubric = next((match for line in lines[:3] if (match := RUBRIC.fullmatch(line))), None)
    return {"number": index, "file": name, "ru": ru, "en": en, "udc": udc,
            "rubricCode": rubric[1] if rubric else "", "rubricTitle": rubric[2] if rubric else "",
            "body": "\n".join(body), "references": refs, "pages": next(iter(ranges), ""), "dates": dates}


def convert(path):
    with ZipFile(path) as source:
        entries = {PurePosixPath(item.filename).name: item for item in source.infolist() if not item.is_dir()}
        if len(entries) != sum(not item.is_dir() for item in source.infolist()):
            raise ValueError("В архиве повторяются имена документов")
        ru_groups = blocks(paragraphs(source.read(entries["_Аннотации.docx"])))
        en_groups = blocks(paragraphs(source.read(entries["_Abstracts.docx"])))
        if not ru_groups or len(ru_groups) != len(en_groups):
            raise ValueError("Русская и английская сводки содержат разное количество статей")
        files = {name: read_doc(name, source.read(item)) for name, item in entries.items()
                 if not name.startswith(("_", "~")) and name.lower().endswith((".doc", ".docx"))}
        if len(files) != len(ru_groups):
            raise ValueError(f"Файлов статей {len(files)}, записей в сводке {len(ru_groups)}")
        headers = paragraphs(source.read(entries["_Титульный лист.docx"]))
        codes = paragraphs(source.read(entries["_Коды_специальностей.docx"]))
    checkpoints = [i for i, line in enumerate(codes) if RUBRIC.fullmatch(line)]
    if len(checkpoints) != len(ru_groups):
        raise ValueError("Число записей в списке кодов не совпало со сводками")
    code_groups = [codes[start:end] for start, end in zip(checkpoints, checkpoints[1:] + [len(codes)])]
    articles, errors = [], []
    for number, (ru_group, en_group) in enumerate(zip(ru_groups, en_groups), 1):
        try:
            ru = metadata(ru_group)
            en = metadata(en_group)
            if len(ru["authors"]) != len(en["authors"]):
                raise ValueError("В языковых комплектах разное число авторов")
            title = signature(ru["title"])
            english = signature(en["title"])
            candidates = [name for name, lines in files.items() if title in signature(" ".join(lines[:24]))]
            if len(candidates) != 1:
                candidates = [name for name, lines in files.items() if english in signature(" ".join(lines[:24]))]
            if len(candidates) != 1:
                raise ValueError(f"Нельзя однозначно связать с файлом «{ru['title']}»")
            name = candidates[0]
            lines = files[name]
            if english not in signature(" ".join(lines[:30])):
                raise ValueError(f"Не совпало EN-заглавие в «{name}»")
            udc = UDC.sub("", ru_group[0])
            if signature(udc) != signature(UDC.sub("", en_group[0])):
                raise ValueError("Не совпадают коды УДК в сводках")
            add_author_contacts(lines, ru, en, ru_group, en_group)
            article = make_article(number, name, lines, ru, en, udc)
            rubric_group = code_groups[number - 1]
            rubric = RUBRIC.fullmatch(rubric_group[0])
            if signature(" ".join(rubric_group[2:])) != title:
                raise ValueError("Заглавие в списке кодов специальностей не совпало")
            code_in_article = article["rubricCode"]
            if code_in_article and rubric[1] != code_in_article:
                article.update(rubricCode="", rubricTitle="", rubricConflict=[code_in_article, rubric[1]])
            else:
                article.update(rubricCode=rubric[1], rubricTitle=rubric[2])
            extras = re.compile(r"^(?:DOI\b|EDN\b|ББК\b|BBK\b|Финансирование\b|Funding\b|Исследование\s+выполнено\b|This research was funded\b)", re.I)
            article["evidence"] = {
                "ru": ru_group, "en": en_group,
                "extra": list(dict.fromkeys(line for line in lines if extras.match(line))),
            }
            articles.append(article)
            del files[name]
        except (ValueError, StopIteration) as error:
            errors.append(f"{number}: {error or 'не найдены ожидаемые поля сводки'}")
    if errors:
        raise ValueError("\n".join(errors))
    resolve_affiliations(articles)
    issue = next(re.fullmatch(r"№\s*(\d+)", line)[1] for line in headers if re.fullmatch(r"№\s*\d+", line))
    year = next(line for line in headers if re.fullmatch(r"20\d\d", line))
    journal = headers[headers.index(next(line for line in headers if "сборник" in line.casefold())) - 1]
    return {"schema": 1, "archive": path.name, "journal": journal, "issue": issue, "year": year, "articles": articles}


def main():
    parser = argparse.ArgumentParser(description="Собрать пакет разметки Articulus из ZIP со сводками и статьями")
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--project", help="Номер проекта Articulus")
    parser.add_argument("--require-pdf", action="store_true", help="В проекте обязателен PDF каждой статьи")
    args = parser.parse_args()
    try:
        packet = convert(args.archive)
        if args.project:
            if not args.project.isdecimal():
                raise ValueError("Номер проекта должен состоять из цифр")
            packet["projectId"] = args.project
        if args.require_pdf:
            packet["requiresFullText"] = True
        args.output.write_text(json.dumps(packet, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    except (ValueError, KeyError, OSError, StopIteration, subprocess.SubprocessError) as error:
        parser.exit(1, f"Подготовка не завершена. {error}\n")
    items = packet["articles"]
    print(f"Готово: {len(items)}; страниц указано: {sum(bool(a['pages']) for a in items)}; с библиографией: {sum(bool(a['references']) for a in items)}")


if __name__ == "__main__":
    main()






