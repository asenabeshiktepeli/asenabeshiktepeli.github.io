"""Build the site: content.yaml + templates/ -> docs/index.html, docs/404.html and the
pages in PAGES (docs/<path>index.html), static/ -> docs/static/, plus docs/robots.txt,
docs/sitemap.xml, docs/static/facts.json (allow-listed content.yaml fields only),
docs/static/passages.json (the same facts grouped for search) and docs/llms.txt (from the passages).

Run: .\\.venv\\Scripts\\python.exe build.py
"""

import json
import re
import shutil
from datetime import date
from pathlib import Path

import yaml
from jinja2 import ChainableUndefined, Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup, escape
from PIL import Image

ROOT = Path(__file__).resolve().parent
CONTENT = ROOT / "content.yaml"
TEMPLATES = ROOT / "templates"
STATIC = ROOT / "static"
ROOT_FILES = ROOT / "root"  # copied as-is to the top of docs/ (e.g. search console verification)
N8N_FILES = ROOT / "automation" / "n8n"  # sample workflows, published to docs/static/n8n/ (source stays here)
OUT = ROOT / "docs"

# Extra pages, each in its own folder so the URL has no ".html" (docs/<path>index.html).
#   template: file in templates/ (extends base.html)
#   path:     folder with a trailing slash, e.g. "ai-ready/"
#   content:  content.yaml section with the page's meta_title and meta_description
#   sitemap:  optional; False keeps the page out of sitemap.xml (default True)
# Templates get root ("../") to prefix relative links, and page_path for canonical/og:url.
PAGES = [
    {"template": "ai-ready.html", "path": "ai-ready/", "content": "ai_ready"},  # AI shopping assistant self-check
    {"template": "black-friday-support.html", "path": "black-friday-support/", "content": "black_friday_support"},  # peak-season support checklist (not linked from the site)
    {"template": "support-quality-lab.html", "path": "support-quality-lab/", "content": "support_quality_lab"},  # support metrics case page (simulated data)
    {"template": "cleanup-demo.html", "path": "cleanup-demo/", "content": "cleanup_demo"},  # in-browser data cleanup demo (synthetic data, not linked yet)
    {"template": "card.html", "path": "card/", "content": "card"},  # digital business card (not linked yet)
    {"template": "ten-checks.html", "path": "ten-checks/", "content": "ten_checks"},  # 10 checks before trusting an order export (not linked yet)
    {"template": "ask.html", "path": "ask/", "content": "ask"},
    {"template": "data.html", "path": "data/", "content": "data_page"},  # data work for data hiring managers; linked from the footer and the data CV  # answers only from passages.json; linked from the homepage footer
]

# Proper names inside sentences that browser translation should leave alone.
# The person's name and company names are added from content.yaml.
NO_TRANSLATE_TERMS = ["Logo Tiger 3", "Logo", "Kyrenia"]


def initials(name):
    """'Jane Doe' -> 'JD'. Ignores brackets and punctuation in placeholders."""
    words = re.findall(r"[^\W\d_]+", name or "")
    return "".join(word[0] for word in words).upper()[:2]


def display_url(url):
    """'https://github.com/name' -> 'github.com/name'."""
    return re.sub(r"^https?://(www\.)?", "", url or "").rstrip("/")


def make_no_translate(terms):
    """Filter: wrap each term in <span translate="no">, leave the rest translatable."""
    terms = sorted({t for t in terms if t}, key=len, reverse=True)
    if not terms:
        return lambda text: escape(text or "")
    pattern = re.compile(r"\b(?:" + "|".join(re.escape(str(escape(t))) for t in terms) + r")\b")

    def no_translate(text):
        escaped = str(escape(text or ""))
        return Markup(pattern.sub(lambda m: f'<span translate="no">{m.group(0)}</span>', escaped))

    return no_translate


def mini_markdown(text):
    """Filter: a small Markdown subset for templates written in content.yaml.

    "## Heading" -> <h3>, "- item" -> <ul>, "1. item" -> <ol>, any other line -> <p>.
    [Placeholders in brackets] are wrapped in <span class="ai-ph"> so they stand out.
    The same text can later be published as .md files unchanged.
    """
    def inline(line):
        escaped = str(escape(line))
        return re.sub(r"\[([^\]]+)\]", r'<span class="ai-ph">[\1]</span>', escaped)

    html, open_list = [], None
    for raw in (text or "").strip().splitlines():
        line = raw.strip()
        bullet = re.match(r"(- |\d+\. )(.*)", line)
        list_tag = ("ul" if bullet.group(1) == "- " else "ol") if bullet else None
        if open_list and list_tag != open_list:
            html.append(f"</{open_list}>")
            open_list = None
        if not line:
            continue
        if line.startswith("## "):
            html.append(f"<h3>{inline(line[3:])}</h3>")
        elif bullet and list_tag:
            if not open_list:
                html.append(f"<{list_tag}>")
                open_list = list_tag
            html.append(f"<li>{inline(bullet.group(2))}</li>")
        else:
            html.append(f"<p>{inline(line)}</p>")
    if open_list:
        html.append(f"</{open_list}>")
    return Markup("\n".join(html))


def make_linker(contact):
    """Filter: turn phrases in already-escaped text into links (used by FAQ answers).

    href "booking" -> contact.booking_url, "email" -> mailto:contact.email,
    "#id" -> same page, https://... -> new tab. Links without a target stay plain text.
    Optional "track" / "track_title": GoatCounter click event (data-goatcounter-click / -title).
    """
    special = {
        "booking": contact.get("booking_url") or "",
        "email": f"mailto:{contact['email']}" if contact.get("email") else "",
    }

    def link_phrases(html, links):
        html = Markup(html)
        for link in links or []:
            text = str(escape(link.get("text") or ""))
            href = special.get(link.get("href"), link.get("href") or "")
            if not text or not href or text not in html:
                continue
            new_tab = ' target="_blank" rel="noopener"' if href.startswith("http") else ""
            track = ""
            if link.get("track"):
                track = f' data-goatcounter-click="{escape(link["track"])}"'
                if link.get("track_title"):
                    track += f' data-goatcounter-title="{escape(link["track_title"])}"'
            anchor = f'<a href="{escape(href)}"{new_tab}{track}>{text}</a>'
            html = Markup(str(html).replace(text, anchor, 1))
        return html

    return link_phrases


def image_size(path):
    """Filter: (width, height) of an image file in this repo, read with Pillow; (0, 0) if missing."""
    file = ROOT / (path or "")
    if not path or not file.is_file():
        return (0, 0)
    with Image.open(file) as img:
        return img.size


def person_id(meta):
    """JSON-LD @id of the Person node: the site URL + "#person"."""
    return meta["url"].rstrip("/") + "/#person"


def profile_links(contact):
    """Public profile links from Contact for sameAs: "https://…/profile?ref=x#top" -> "https://…/profile"."""
    return [re.split(r"[?#]", url, maxsplit=1)[0]
            for url in (contact.get("github"), contact.get("linkedin"), contact.get("upwork")) if url]


def passage_fact_texts(facts, passages, passage_id):
    """Texts of the facts one passage is made of, in order (empty when the passage is missing)."""
    by_id = {fact["id"]: fact["text"] for fact in facts}
    passage = next((p for p in passages if p["id"] == passage_id), None)
    return [by_id[i] for i in passage["fact_ids"] if i in by_id] if passage else []


def person_jsonld(content, facts=(), passages=()):
    """schema.org Person for search engines (homepage only), built only from content.yaml and the passages.

    Deliberately minimal: name, jobTitle and description exactly as shown in the hero, the site URL,
    knowsLanguage (languages passage: "Turkish – Native" -> "Turkish"), knowsAbout (tools passage) and
    the public profile links from Contact (without ?query or #fragment). No email, address, telephone,
    images, employers or certificates.
    """
    meta = content.get("meta") or {}
    hero = content.get("hero") or {}
    contact = content.get("contact") or {}

    person = {"@context": "https://schema.org", "@type": "Person", "name": hero.get("name")}
    if meta.get("url"):
        # node id, so the ProfessionalService block can point to this Person as its founder
        person["@id"] = person_id(meta)
    if hero.get("title"):
        person["jobTitle"] = hero["title"]
    if hero.get("value_proposition"):
        person["description"] = hero["value_proposition"]
    if meta.get("url"):
        person["url"] = meta["url"].rstrip("/") + "/"
    languages = [text.split("–")[0].strip() for text in passage_fact_texts(facts, passages, "contact-languages")]
    if languages:
        person["knowsLanguage"] = languages
    tools = passage_fact_texts(facts, passages, "tools")
    if tools:
        person["knowsAbout"] = tools

    same_as = profile_links(contact)
    if same_as:
        person["sameAs"] = same_as

    data = json.dumps(person, ensure_ascii=False, indent=2)
    # "</" inside a <script> block would end it early
    return Markup(data.replace("</", "<\\/"))


def website_jsonld(content):
    """schema.org WebSite (site name for search results), built only from content.yaml.

    Empty when meta.url or a name (meta.site_name, else hero.name) is missing.
    """
    meta = content.get("meta") or {}
    name = meta.get("site_name") or (content.get("hero") or {}).get("name")
    if not meta.get("url") or not name:
        return ""
    site = {"@context": "https://schema.org", "@type": "WebSite", "name": name, "url": meta["url"].rstrip("/") + "/"}
    data = json.dumps(site, ensure_ascii=False, indent=2)
    return Markup(data.replace("</", "<\\/"))


def service_jsonld(content):
    """schema.org ProfessionalService (homepage only), built only from content.yaml.

    name/url/description from meta, email and sameAs from contact, knowsLanguage from contact.languages,
    knowsAbout from the service card titles, areaServed and city/country from service_schema.
    founder points to the Person node by @id. No phone, street, postcode, prices, ratings or reviews.
    Empty when meta.url or a name (meta.site_name, else hero.name) is missing.
    """
    meta = content.get("meta") or {}
    contact = content.get("contact") or {}
    extra = content.get("service_schema") or {}
    name = meta.get("site_name") or (content.get("hero") or {}).get("name")
    if not meta.get("url") or not name:
        return ""

    service = {"@context": "https://schema.org", "@type": "ProfessionalService", "name": name,
               "url": meta["url"].rstrip("/") + "/"}
    if meta.get("description"):
        # first sentence of the meta description
        service["description"] = re.split(r"(?<=\.)\s+", meta["description"].strip(), maxsplit=1)[0]
    if contact.get("email"):
        service["email"] = contact["email"]
    if extra.get("area_served"):
        service["areaServed"] = extra["area_served"]
    address = {key: extra[field] for key, field in (("addressLocality", "address_locality"),
                                                     ("addressCountry", "address_country")) if extra.get(field)}
    if address:
        service["address"] = {"@type": "PostalAddress", **address}
    # "Turkish – Native" -> "Turkish"
    languages = [lang.split("–")[0].strip() for lang in contact.get("languages") or [] if lang]
    if languages:
        service["knowsLanguage"] = languages
    service_types = [item["title"] for item in (content.get("services") or {}).get("items") or [] if item.get("title")]
    if service_types:
        service["knowsAbout"] = service_types
    same_as = profile_links(contact)
    if same_as:
        service["sameAs"] = same_as
    service["founder"] = {"@id": person_id(meta)}
    data = json.dumps(service, ensure_ascii=False, indent=2)
    return Markup(data.replace("</", "<\\/"))


# docs/static/facts.json: public facts about the work, built ONLY from the content.yaml paths listed here.
# Path syntax: "a.b" walks into a mapping, "[]" walks every item of a list. With a tuple of field names,
# those fields of each item are joined into one line ("role · company · dates").
# Nothing else ever leaves content.yaml: from the contact section ONLY contact.languages is used (email,
# booking link, profiles, location and the rest stay out), and meta, nav, footer, ui, FAQ, page texts,
# links, images and tracking ids stay out.
FACTS_ALLOW_LIST = (
    ("hero.name", None),
    ("hero.title", None),
    ("hero.value_proposition", None),
    ("hero.trust[]", None),
    ("about.text[]", None),
    ("services.items[].title", None),
    ("services.items[].text", None),
    ("services.items[].includes[]", None),
    ("portfolio.items[].title", None),
    ("portfolio.items[].label", None),
    ("portfolio.items[].short", None),
    ("portfolio.items[].text", None),
    ("portfolio.items[].tools[]", None),
    ("case_study.name", None),
    ("case_study.summary", None),
    ("case_study.steps[]", None),
    ("case_study.highlights[]", None),
    ("case_study.tech[]", None),
    ("experience.items[]", ("role", "company", "dates")),
    ("experience.items[].summary", None),
    ("experience.items[].stats[]", ("value", "label")),
    ("experience.items[].duties[]", None),
    ("certifications.items[]", ("name", "issuer", "date")),
    ("certifications.items[].note", None),
    ("tools.items[]", None),
    ("contact.languages[]", None),  # the only contact field allowed
)
# Last line of defence: an allow-listed text that looks like an email, a phone number or a link stops the build.
FACTS_BLOCKED = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+|\+?\d[\d ()./-]{7,}\d|https?://|mailto:|tel:", re.I)


def _walk_facts(node, parts, path="", item=None):
    """Yield (content.yaml path, value, outermost list item) for one allow-list pattern."""
    if not parts:
        yield path, node, item
        return
    key = parts[0].removesuffix("[]")
    if not isinstance(node, dict) or key not in node:
        return
    child, path = node[key], f"{path}.{key}" if path else key
    if parts[0].endswith("[]"):
        for i, entry in enumerate(child if isinstance(child, list) else []):
            yield from _walk_facts(entry, parts[1:], f"{path}[{i}]", item if item is not None else entry)
    else:
        yield from _walk_facts(child, parts[1:], path, item)


def _fact_topic(section, item):
    """'portfolio: Order list cleanup · Sample project (fictional data)', or just the section name."""
    if not isinstance(item, dict):
        return section
    name = item.get("title") or item.get("name") or item.get("role")
    topic = f"{section}: {name}" if name else section
    return f"{topic} · {item['label']}" if item.get("label") else topic


def build_facts(content):
    """List of {id, topic, text, source} from the allow-listed content.yaml paths, in list order."""
    facts = []
    for pattern, fields in FACTS_ALLOW_LIST:
        for path, value, item in _walk_facts(content, pattern.split(".")):
            if fields:
                values = value if isinstance(value, dict) else {}
                text = " · ".join(str(values[f]).strip() for f in fields if values.get(f))
            elif isinstance(value, (str, int, float)) and not isinstance(value, bool):
                text = str(value).strip()
            else:
                text = ""
            if not text:
                continue
            if FACTS_BLOCKED.search(text):
                raise SystemExit(f"facts.json: {path} looks like contact data or a link: {text!r}")
            facts.append({
                "id": re.sub(r"[^a-z0-9]+", "-", path.lower()).strip("-"),
                "topic": _fact_topic(path.split(".")[0].split("[")[0], item),
                "text": text,
                "source": path,
            })
    return facts


# docs/static/passages.json: the facts grouped into larger passages for search. Built ONLY from the
# build_facts() output (never from content.yaml), so FACTS_ALLOW_LIST stays the single gate.
# One passage per list item of these sections; every other section becomes one passage of its own.
PASSAGE_ITEM = re.compile(r"^(portfolio|services|experience|certifications)\.items\[\d+\]")
# Facts from these lists are tool names: collected into one "Tools: a, b, c." line per passage.
PASSAGE_TOOL = re.compile(r"(^portfolio\.items\[\d+\]\.tools|^tools\.items|^case_study\.tech)\[\d+\]$")


def build_passages(facts):
    """List of {id, title, topic, text, fact_ids}: facts grouped by their main item, in first-seen order."""
    groups = {}
    for fact in facts:
        item = PASSAGE_ITEM.match(fact["source"])
        section = fact["source"].split(".")[0].split("[")[0]
        key = item.group(0) if item else ("contact.languages" if section == "contact" else section)
        groups.setdefault(key, []).append(fact)

    passages = []
    for key, group in groups.items():
        section = key.split(".")[0]
        if PASSAGE_ITEM.match(key):
            title_fact = next((f for f in group if f["source"] == key + ".title"), group[0])
            title, topic = title_fact["text"], group[0]["topic"]
        else:
            topic = "languages" if key == "contact.languages" else section
            title = topic
        sentences, tools = [], []
        for fact in group:
            target = tools if PASSAGE_TOOL.search(fact["source"]) else sentences
            if fact["text"] not in target:  # the same text twice is written once
                target.append(fact["text"])
        lines = [s if s.endswith((".", "!", "?")) else s + "." for s in sentences]
        if tools:
            lines.append("Tools: " + ", ".join(tools) + ".")
        text = " ".join(lines)
        if section == "portfolio" and "Sample project" not in text:
            raise SystemExit(f"passages.json: {key} has no 'Sample project' label in its facts")
        if FACTS_BLOCKED.search(text):
            raise SystemExit(f"passages.json: {key} looks like contact data or a link")
        passages.append({
            "id": re.sub(r"[^a-z0-9]+", "-", key.lower()).strip("-"),
            "title": title,
            "topic": topic,
            "text": text,
            "fact_ids": [fact["id"] for fact in group],
        })
    return passages


# docs/llms.txt: a plain-text overview for AI tools, built ONLY from the passages (and the facts they
# are made of), never from content.yaml. No links and no contact data; sample projects keep their label.
LLMS_SECTIONS = (
    ("Services", re.compile(r"^services-items-\d+$")),
    ("Sample projects", re.compile(r"^portfolio-items-\d+$")),
    ("Experience", re.compile(r"^experience-items-\d+$")),
    ("Certifications", re.compile(r"^certifications-items-\d+$")),
    ("Tools", re.compile(r"^tools$")),
    ("Languages", re.compile(r"^contact-languages$")),
)


def build_llms(facts, passages):
    """'# name', '> value proposition' (both from the hero passage), then one '## ' section per group."""
    by_id = {fact["id"]: fact["text"] for fact in facts}
    hero = next((p for p in passages if p["id"] == "hero"), {"fact_ids": []})
    if "hero-name" not in hero["fact_ids"]:
        raise SystemExit("llms.txt: the hero passage has no name")
    lines = [f"# {by_id['hero-name']}", ""]
    if "hero-value-proposition" in hero["fact_ids"]:
        lines += [f"> {by_id['hero-value-proposition']}", ""]
    for heading, pattern in LLMS_SECTIONS:
        chosen = [p for p in passages if pattern.match(p["id"])]
        if chosen:
            lines += [f"## {heading}", ""] + [line for p in chosen for line in (p["text"], "")]
    text = "\n".join(lines).rstrip() + "\n"
    if FACTS_BLOCKED.search(text):
        raise SystemExit("llms.txt: looks like contact data or a link")
    return text


def last_content_change():
    """Newest modification date of content.yaml, templates/ and static/.

    Used for the sitemap's lastmod, so rebuilding without edits gives the same file.
    """
    paths = [CONTENT, *TEMPLATES.rglob("*"), *STATIC.rglob("*")]
    newest = max(p.stat().st_mtime for p in paths if p.is_file())
    return date.fromtimestamp(newest).isoformat()


def write_seo_files(meta, paths=("",)):
    """robots.txt (allow all) and sitemap.xml (home + extra pages) dated by the last content change."""
    url = (meta.get("url") or "").rstrip("/")
    robots = "User-agent: *\nAllow: /\n"
    if url:
        robots += f"\nSitemap: {url}/sitemap.xml\n"
        lastmod = last_content_change()
        entries = "".join(
            "  <url>\n"
            f"    <loc>{escape(url)}/{escape(path)}</loc>\n"
            f"    <lastmod>{lastmod}</lastmod>\n"
            "  </url>\n"
            for path in paths
        )
        sitemap = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            f"{entries}"
            "</urlset>\n"
        )
        (OUT / "sitemap.xml").write_text(sitemap, encoding="utf-8")
    (OUT / "robots.txt").write_text(robots, encoding="utf-8")


def main():
    content = yaml.safe_load(CONTENT.read_text(encoding="utf-8"))

    # Show the monogram instead of a broken image when the photo file is missing.
    hero = content.get("hero") or {}
    if hero.get("photo") and not (ROOT / hero["photo"]).is_file():
        print(f"Note: {hero['photo']} not found – using monogram.")
        hero["photo"] = ""

    env = Environment(
        loader=FileSystemLoader(TEMPLATES),
        autoescape=select_autoescape(["html"]),
        # Missing fields render as empty and are skipped by {% if %} checks.
        undefined=ChainableUndefined,
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.filters["initials"] = initials
    env.filters["display_url"] = display_url
    names = [hero.get("name"), (content.get("nav") or {}).get("brand")]
    names += [job.get("company") for job in (content.get("experience") or {}).get("items") or []]
    env.filters["no_translate"] = make_no_translate(names + NO_TRANSLATE_TERMS)
    env.filters["link_phrases"] = make_linker(content.get("contact") or {})
    env.filters["mini_markdown"] = mini_markdown
    # {% if path is static_file %}: true when the file exists, e.g. to list only real thumbnail sizes in srcset
    env.tests["static_file"] = lambda path: bool(path) and (ROOT / path).is_file()
    # {% set w, h = path | image_size %}: pixel size of an image in this repo, for <img width/height>
    env.filters["image_size"] = image_size

    OUT.mkdir(exist_ok=True)
    # Allow-listed facts and their passages; the Person JSON-LD and llms.txt are built from them.
    facts = build_facts(content)
    passages = build_passages(facts)
    home = env.get_template("index.html").render(
        **content, page="home", person_jsonld=person_jsonld(content, facts, passages), website_jsonld=website_jsonld(content),
        service_jsonld=service_jsonld(content),
    )
    (OUT / "index.html").write_text(home, encoding="utf-8")
    not_found = env.get_template("404.html").render(**content, page="404")
    (OUT / "404.html").write_text(not_found, encoding="utf-8")

    for spec in PAGES:
        path = spec["path"]
        section = content.get(spec["content"]) or {}
        html = env.get_template(spec["template"]).render(
            **content,
            page=spec["content"],
            page_path=path,
            root="../" * path.count("/"),
            page_title=section.get("meta_title") or "",
            page_description=section.get("meta_description") or "",
        )
        (OUT / path).mkdir(parents=True, exist_ok=True)
        (OUT / path / "index.html").write_text(html, encoding="utf-8")

    write_seo_files(content.get("meta") or {}, ["", *(spec["path"] for spec in PAGES if spec.get("sitemap", True))])

    out_static = OUT / "static"
    if out_static.exists():
        shutil.rmtree(out_static)
    shutil.copytree(STATIC, out_static)

    # Public facts (allow-listed content.yaml fields only), written after the copy above replaced docs/static/.
    (out_static / "facts.json").write_text(json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out_static / "passages.json").write_text(json.dumps(passages, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (OUT / "llms.txt").write_text(build_llms(facts, passages), encoding="utf-8")

    # n8n sample workflows (JSON + README), served from the site itself.
    if N8N_FILES.is_dir():
        (out_static / "n8n").mkdir(exist_ok=True)
        for path in N8N_FILES.iterdir():
            if path.is_file():
                shutil.copy2(path, out_static / "n8n" / path.name)

    # Files that must live at the site root, copied unchanged on every build.
    if ROOT_FILES.is_dir():
        for path in ROOT_FILES.iterdir():
            if path.is_file():
                shutil.copy2(path, OUT / path.name)

    (OUT / ".nojekyll").touch(exist_ok=True)

    print(f"Built {OUT / 'index.html'}")


if __name__ == "__main__":
    main()
