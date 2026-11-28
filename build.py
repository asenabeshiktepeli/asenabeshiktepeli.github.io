"""Build the site: content.yaml + templates/ -> docs/index.html, docs/404.html and the
pages in PAGES (docs/<path>index.html), static/ -> docs/static/, plus docs/robots.txt
and docs/sitemap.xml.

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
# Templates get root ("../") to prefix relative links, and page_path for canonical/og:url.
PAGES = [
    {"template": "ai-ready.html", "path": "ai-ready/", "content": "ai_ready"},  # AI shopping assistant self-check
    {"template": "black-friday-support.html", "path": "black-friday-support/", "content": "black_friday_support"},  # peak-season support checklist (not linked from the site)
    {"template": "support-quality-lab.html", "path": "support-quality-lab/", "content": "support_quality_lab"},  # support metrics case page (simulated data)
    {"template": "cleanup-demo.html", "path": "cleanup-demo/", "content": "cleanup_demo"},  # in-browser data cleanup demo (synthetic data, not linked yet)
    {"template": "card.html", "path": "card/", "content": "card"},  # digital business card (not linked yet)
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


def person_jsonld(content):
    """schema.org Person for search engines (homepage only), built only from content.yaml.

    Deliberately minimal: name, jobTitle and description exactly as shown in the hero, the site URL
    and the public profile links from Contact (without ?query or #fragment). No email, address,
    languages, images, employers or certificates.
    """
    meta = content.get("meta") or {}
    hero = content.get("hero") or {}
    contact = content.get("contact") or {}

    person = {"@context": "https://schema.org", "@type": "Person", "name": hero.get("name")}
    if hero.get("title"):
        person["jobTitle"] = hero["title"]
    if hero.get("value_proposition"):
        person["description"] = hero["value_proposition"]
    if meta.get("url"):
        person["url"] = meta["url"].rstrip("/") + "/"

    # "https://…/profile?ref=x#top" -> "https://…/profile"
    same_as = [re.split(r"[?#]", url, maxsplit=1)[0]
               for url in (contact.get("github"), contact.get("linkedin"), contact.get("upwork")) if url]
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
    home = env.get_template("index.html").render(
        **content, page="home", person_jsonld=person_jsonld(content), website_jsonld=website_jsonld(content)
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

    write_seo_files(content.get("meta") or {}, ["", *(spec["path"] for spec in PAGES)])

    out_static = OUT / "static"
    if out_static.exists():
        shutil.rmtree(out_static)
    shutil.copytree(STATIC, out_static)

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
