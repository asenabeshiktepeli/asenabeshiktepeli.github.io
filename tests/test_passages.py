"""Tests for docs/static/passages.json, made by build.py from the facts in docs/static/facts.json.

Run:  .\\.venv\\Scripts\\python.exe -m pytest tests          (when pytest is installed)
 or:  .\\.venv\\Scripts\\python.exe tests\\test_passages.py  (no extra install needed)

The first test that needs the files runs build.py once, so the checks always see a fresh build.
"""

import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "docs" / "static"
PASSAGES = STATIC / "passages.json"
FACTS = STATIC / "facts.json"

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"\+?\d[\d ()./-]{7,}\d")
FIELDS = ("id", "title", "topic", "text", "fact_ids")

_cache = {}


def load():
    """Run build.py once, then return (passages, facts) parsed from docs/static/."""
    if "data" not in _cache:
        subprocess.run([sys.executable, str(ROOT / "build.py")], cwd=ROOT, check=True, capture_output=True)
        _cache["data"] = (json.loads(PASSAGES.read_text(encoding="utf-8")), json.loads(FACTS.read_text(encoding="utf-8")))
    return _cache["data"]


def test_passages_file_exists_and_is_valid_json():
    passages, _ = load()
    assert PASSAGES.is_file()
    assert isinstance(passages, list) and passages, "passages.json should be a non-empty list"


def test_unique_ids_and_all_fields_filled():
    passages, _ = load()
    for passage in passages:
        assert set(passage) == set(FIELDS), passage
        for field in ("id", "title", "topic", "text"):
            assert isinstance(passage[field], str) and passage[field].strip(), (field, passage["id"])
        assert isinstance(passage["fact_ids"], list) and passage["fact_ids"], passage["id"]
        assert all(isinstance(i, str) and i for i in passage["fact_ids"]), passage["id"]
    ids = [passage["id"] for passage in passages]
    assert len(ids) == len(set(ids)), "duplicate ids: " + str(sorted({i for i in ids if ids.count(i) > 1}))


def test_every_fact_in_exactly_one_passage_and_no_unknown_ids():
    passages, facts = load()
    used = Counter(i for passage in passages for i in passage["fact_ids"])
    known = {fact["id"] for fact in facts}
    assert not set(used) - known, f"unknown fact ids: {sorted(set(used) - known)}"
    assert not known - set(used), f"facts in no passage: {sorted(known - set(used))}"
    assert not [i for i, n in used.items() if n > 1], f"facts in more than one passage: {[i for i, n in used.items() if n > 1]}"


def test_no_email_phone_or_link():
    passages, _ = load()
    for passage in passages:
        for value in [passage["id"], passage["title"], passage["topic"], passage["text"], *passage["fact_ids"]]:
            assert not EMAIL.search(value), f"email-like text in {passage['id']}"
            phone = PHONE.search(value)
            assert not phone, f"phone-like number in {passage['id']}: {phone.group(0) if phone else ''!r}"
            assert "http" not in value.lower(), f"link in {passage['id']}"


def test_every_portfolio_passage_says_sample_project():
    passages, _ = load()
    portfolio = [p for p in passages if p["id"].startswith("portfolio-")]
    assert portfolio, "no portfolio passages"
    for passage in portfolio:
        assert "Sample project" in passage["text"], passage["id"]


def test_fewer_passages_than_facts():
    passages, facts = load()
    assert len(passages) < len(facts), (len(passages), len(facts))


if __name__ == "__main__":
    tests = [func for name, func in sorted(globals().items()) if name.startswith("test_") and callable(func)]
    for test in tests:
        test()
        print("ok  ", test.__name__)
    passages, facts = load()
    print(f"{len(tests)} tests passed, {len(passages)} passages from {len(facts)} facts")
