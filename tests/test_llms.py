"""Tests for docs/llms.txt and the homepage JSON-LD (both made by build.py).

Run:  .\\.venv\\Scripts\\python.exe -m pytest tests       (when pytest is installed)
 or:  .\\.venv\\Scripts\\python.exe tests\\test_llms.py  (no extra install needed)

The first test that needs the files runs build.py once, so the checks always see a fresh build.

JSON-LD rule: telephone and image never appear. sameAs, email and address appear ONLY with the values
approved earlier (Person.sameAs and the ProfessionalService email/address/sameAs), computed here from
content.yaml the same way build.py does; anything else breaks the test.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
LLMS = DOCS / "llms.txt"

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"\+?\d[\d ()./-]{7,}\d")
URL = re.compile(r"https?://[^\s)>\]\"']+")
LD_BLOCK = re.compile(r'<script type="application/ld\+json">(.*?)</script>', re.S)
NEVER = {"telephone", "image"}
RESTRICTED = {"sameAs", "email", "address"}

_cache = {}


def build_once():
    if "built" not in _cache:
        subprocess.run([sys.executable, str(ROOT / "build.py")], cwd=ROOT, check=True, capture_output=True)
        _cache["built"] = True


def content():
    return yaml.safe_load((ROOT / "content.yaml").read_text(encoding="utf-8"))


def ld_blocks():
    build_once()
    html = (DOCS / "index.html").read_text(encoding="utf-8")
    return [json.loads(block) for block in LD_BLOCK.findall(html)]


def approved_values():
    """Allowed sameAs/email/address per @type, from content.yaml (same rules as build.py)."""
    data = content()
    contact = data.get("contact") or {}
    extra = data.get("service_schema") or {}
    links = [re.split(r"[?#]", u, maxsplit=1)[0] for u in (contact.get("github"), contact.get("linkedin"), contact.get("upwork")) if u]
    address = {"@type": "PostalAddress"}
    address.update({k: extra[f] for k, f in (("addressLocality", "address_locality"), ("addressCountry", "address_country")) if extra.get(f)})
    return {
        "Person": {"sameAs": links},
        "ProfessionalService": {"sameAs": links, "email": contact.get("email"), "address": address},
    }


def keys_anywhere(node):
    if isinstance(node, dict):
        for key, value in node.items():
            yield key
            yield from keys_anywhere(value)
    elif isinstance(node, list):
        for value in node:
            yield from keys_anywhere(value)


def sections(text):
    """{'## heading': [paragraph, ...]} from llms.txt."""
    out, current = {}, None
    for block in re.split(r"\n\s*\n", text):
        block = block.strip()
        if block.startswith("## "):
            current = block[3:].strip()
            out[current] = []
        elif current and block:
            out[current].append(block)
    return out


# ---------- (a) llms.txt ----------

def test_llms_exists_is_not_empty_and_has_the_expected_shape():
    build_once()
    text = LLMS.read_text(encoding="utf-8")
    assert text.strip(), "llms.txt is empty"
    lines = text.splitlines()
    assert lines[0].startswith("# "), "first line must be the '# name' title"
    assert any(line.startswith("> ") for line in lines[:4]), "a '> ' summary line must follow the title"
    for heading in ("Services", "Sample projects", "Experience", "Certifications", "Tools", "Languages"):
        assert f"## {heading}" in lines, f"missing section: {heading}"


def test_llms_has_no_email_phone_or_outside_link():
    build_once()
    text = LLMS.read_text(encoding="utf-8")
    assert not EMAIL.search(text), "email-like text in llms.txt"
    phone = PHONE.search(text)
    assert not phone, f"phone-like number in llms.txt: {phone.group(0) if phone else ''!r}"
    site = (content().get("meta") or {}).get("url", "").rstrip("/") + "/"
    outside = [u for u in URL.findall(text) if not u.startswith(site)]
    assert not outside, f"links outside the site: {outside}"


def test_every_sample_project_in_llms_is_labelled():
    build_once()
    projects = sections(LLMS.read_text(encoding="utf-8")).get("Sample projects", [])
    assert projects, "no sample projects in llms.txt"
    for paragraph in projects:
        assert "Sample project" in paragraph, paragraph[:60]


# ---------- (b) JSON-LD ----------

def test_json_ld_is_valid_and_has_no_forbidden_or_unapproved_keys():
    blocks = ld_blocks()
    assert blocks, "no JSON-LD on the homepage"
    approved = approved_values()
    for block in blocks:
        kind = block.get("@type")
        keys = set(keys_anywhere(block))
        assert not keys & NEVER, f"{kind}: forbidden keys {sorted(keys & NEVER)}"
        for key in RESTRICTED & set(block):
            allowed = approved.get(kind, {})
            assert key in allowed, f"{kind}: '{key}' is not allowed in this block"
            assert block[key] == allowed[key], f"{kind}: '{key}' differs from the approved value"
        nested = (keys - set(block)) & RESTRICTED
        assert not nested, f"{kind}: {sorted(nested)} inside a nested value"


# ---------- (c) languages ----------

def test_known_languages_match_facts():
    build_once()
    facts = json.loads((DOCS / "static" / "facts.json").read_text(encoding="utf-8"))
    expected = [f["text"].split("–")[0].strip() for f in facts if f["source"].startswith("contact.languages")]
    assert expected, "no languages in facts.json"
    person = next(b for b in ld_blocks() if b.get("@type") == "Person")
    assert person.get("knowsLanguage") == expected, (person.get("knowsLanguage"), expected)
    for block in ld_blocks():
        if "knowsLanguage" in block:
            assert block["knowsLanguage"] == expected, (block.get("@type"), block["knowsLanguage"])


if __name__ == "__main__":
    tests = [func for name, func in sorted(globals().items()) if name.startswith("test_") and callable(func)]
    for test in tests:
        test()
        print("ok  ", test.__name__)
    print(f"{len(tests)} tests passed")
