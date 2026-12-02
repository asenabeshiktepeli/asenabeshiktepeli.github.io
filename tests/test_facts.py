"""Tests for docs/static/facts.json, made by build.py from allow-listed content.yaml fields only.

Run:  .\\.venv\\Scripts\\python.exe -m pytest tests      (when pytest is installed)
 or:  .\\.venv\\Scripts\\python.exe tests\\test_facts.py  (no extra install needed)

The first test that needs the file runs build.py once, so the checks always see a fresh build.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
FACTS = ROOT / "docs" / "static" / "facts.json"
CONTENT = ROOT / "content.yaml"

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"\+?\d[\d ()./-]{7,}\d")
# Sections that may appear in facts.json; meta, footer etc. never may.
ALLOWED_SECTIONS = {"hero", "about", "services", "portfolio", "case_study", "experience", "certifications", "tools"}
# From the contact section only the languages list may appear (contact.languages or contact.languages[n]).
CONTACT_ALLOWED = re.compile(r"contact\.languages(\[\d+\])?")

_cache = {}


def load_facts():
    """Run build.py once, then return the parsed facts.json (shared by all tests)."""
    if "facts" not in _cache:
        subprocess.run([sys.executable, str(ROOT / "build.py")], cwd=ROOT, check=True, capture_output=True)
        _cache["facts"] = json.loads(FACTS.read_text(encoding="utf-8"))
    return _cache["facts"]


def resolve(data, path):
    """Follow a path like 'services.items[0].includes[2]' through content.yaml; KeyError/IndexError if missing."""
    if not re.fullmatch(r"[A-Za-z_]+(\.[A-Za-z_]+|\[\d+\])*", path):
        raise KeyError(f"not a content.yaml path: {path!r}")
    node = data
    for key, index in re.findall(r"([A-Za-z_]+)|\[(\d+)\]", path):
        node = node[key] if key else node[int(index)]
    return node


def test_facts_file_exists_and_is_valid_json():
    facts = load_facts()
    assert FACTS.is_file()
    assert isinstance(facts, list) and facts, "facts.json should be a non-empty list"


def test_every_fact_has_all_fields_and_unique_ids():
    facts = load_facts()
    for fact in facts:
        assert set(fact) == {"id", "topic", "text", "source"}, fact
        for field in ("id", "topic", "text", "source"):
            assert isinstance(fact[field], str) and fact[field].strip(), (field, fact)
    ids = [fact["id"] for fact in facts]
    assert len(ids) == len(set(ids)), "duplicate ids: " + str(sorted({i for i in ids if ids.count(i) > 1}))


def test_no_email_or_phone_number_in_any_fact():
    for fact in load_facts():
        for value in fact.values():
            assert not EMAIL.search(value), f"email-like text in {fact['id']}: {value!r}"
            assert not PHONE.search(value), f"phone-like number in {fact['id']}: {value!r}"


def test_every_source_path_exists_in_content_yaml():
    content = yaml.safe_load(CONTENT.read_text(encoding="utf-8"))
    for fact in load_facts():
        resolve(content, fact["source"])  # raises when the path is not in content.yaml


def test_only_allow_listed_sections_and_contact_languages_only():
    for fact in load_facts():
        source = fact["source"]
        section = source.split(".")[0].split("[")[0]
        if section == "contact":
            assert CONTACT_ALLOWED.fullmatch(source), f"contact field other than languages in facts.json: {source}"
        else:
            assert section in ALLOWED_SECTIONS, f"unexpected section {section!r} in {fact['id']}"


if __name__ == "__main__":
    tests = [func for name, func in sorted(globals().items()) if name.startswith("test_") and callable(func)]
    for test in tests:
        test()
        print("ok  ", test.__name__)
    print(f"{len(tests)} tests passed, {len(load_facts())} facts")
