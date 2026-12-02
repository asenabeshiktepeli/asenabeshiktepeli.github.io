// Tests for /ask/ (static/ask.js, published as docs/static/ask.js) against docs/static/passages.json.
// Built-in node test runner only, no packages. Run build.py first, then:
//   node --test tests/test_ask.js
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ASK_JS = path.join(ROOT, "docs", "static", "ask.js");
const ask = require(ASK_JS);
const passages = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "static", "passages.json"), "utf8"));
const index = ask.buildIndex(passages);
const FALLBACK_QUESTIONS = ["What is your phone number?", "Do you know Shopify?", "What is your salary?"];

test("Do you speak Turkish? -> the languages passage first", () => {
  const r = ask.answer("Do you speak Turkish?", index);
  assert.equal(r.status, "answer");
  assert.equal(r.passages[0].id, "contact-languages");
});

test("What is the Order Reply Helper? -> portfolio-items-10 first, with its Sample project label", () => {
  const r = ask.answer("What is the Order Reply Helper?", index);
  assert.equal(r.status, "answer");
  assert.equal(r.passages[0].id, "portfolio-items-10");
  assert.match(r.passages[0].label, /Sample project/);
});

for (const q of FALLBACK_QUESTIONS) {
  test(`${q} -> fallback, no passage`, () => {
    const r = ask.answer(q, index);
    assert.equal(r.status, "fallback");
    assert.equal(r.passages.length, 0);
    assert.ok(r.notFound.length > 0, "the missing words are reported");
  });
}

test("the reported missing words are the ones from the question", () => {
  assert.deepEqual(ask.answer("Do you know Shopify?", index).notFound, ["shopify"]);
  assert.deepEqual(ask.answer("What is your salary?", index).notFound, ["salary"]);
  assert.ok(ask.answer("What is your phone number?", index).notFound.includes("phone"));
});

test("passages are shown word for word, at most 3", () => {
  const byId = new Map(passages.map((p) => [p.id, p]));
  for (const q of ["Do you speak Turkish?", "Are you HubSpot certified?", "Can you clean my order export?", "customer"]) {
    const r = ask.answer(q, index);
    assert.ok(r.passages.length <= 3, q);
    for (const p of r.passages) {
      assert.equal(p.text, byId.get(p.id).text, `${q}: ${p.id} text must be unchanged`);
      assert.equal(p.title, byId.get(p.id).title);
    }
  }
});

test("a question without meaningful words falls back", () => {
  const r = ask.answer("What is it?", index);
  assert.equal(r.status, "fallback");
  assert.deepEqual(r.notFound, []);
});

test("tokenize: lower case, punctuation, stopwords and plural s", () => {
  assert.deepEqual(ask.tokenize("Do you speak TURKISH?!"), ["turkish"]);
  assert.deepEqual(ask.tokenize("Sample projects, tools & reports."), ["sample", "project", "tool", "report"]);
  assert.deepEqual(ask.tokenize("address class"), ["address", "class"]);  // "ss" is not a plural
});

test("BM25 settings and title weight", () => {
  assert.equal(ask.settings.K1, 1.5);
  assert.equal(ask.settings.B, 0.75);
  assert.equal(ask.settings.MIN_COVERAGE, 0.6);
  const doc = index.docs.find((d) => d.passage.id === "portfolio-items-10");
  const term = ask.tokenize("helper")[0];  // the indexed (stemmed) form of the title word "Helper"
  const inText = ask.tokenize(doc.passage.text).filter((t) => t === term).length;
  assert.equal(doc.tf.get(term), inText + 2, "title words count twice");
});

test("privacy: one request (passages.json), no storage, no beacons, no innerHTML", () => {
  const src = fs.readFileSync(ASK_JS, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");  // code only
  assert.equal((src.match(/\bfetch\(/g) || []).length, 1);
  for (const banned of ["XMLHttpRequest", "sendBeacon", "WebSocket", "localStorage", "sessionStorage", "indexedDB", "document.cookie", "goatcounter", "innerHTML", "http://", "https://"]) {
    assert.ok(!src.includes(banned), `ask.js must not use ${banned}`);
  }
});

test("built page: nameless input, live results, no click events", () => {
  const html = fs.readFileSync(path.join(ROOT, "docs", "ask", "index.html"), "utf8");
  const input = html.match(/<input[^>]*id="ask-input"[^>]*>/)[0];
  assert.ok(!/\sname=/.test(input), "the question field has no name, so it never reaches a URL");
  assert.match(html, /<label[^>]*for="ask-input"/);
  assert.match(html, /data-ask-results aria-live="polite"/);
  assert.ok(!/data-goatcounter-click/.test(html.slice(html.indexOf("<main"), html.indexOf("</main>"))), "no click events on the page");
});

test("/ask/ is public: in the sitemap, no noindex, linked once from the homepage footer", () => {
  const html = fs.readFileSync(path.join(ROOT, "docs", "ask", "index.html"), "utf8");
  assert.ok(!/<meta name="robots"[^>]*noindex/i.test(html), "no noindex on /ask/");
  const sitemap = fs.readFileSync(path.join(ROOT, "docs", "sitemap.xml"), "utf8");
  assert.match(sitemap, /<loc>https:\/\/asenabeshiktepeli\.github\.io\/ask\/<\/loc>/);
  const home = fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8");
  const links = home.match(/<a href="ask\/">[^<]*<\/a>/g) || [];
  assert.equal(links.length, 1, "exactly one link to ask/ on the homepage");
  const footer = home.slice(home.indexOf('<footer class="site-footer">'), home.indexOf("</footer>", home.indexOf('<footer class="site-footer">')));
  assert.ok(footer.includes('<a href="ask/">Ask about Asena</a>'), "the link sits in the footer, with the text from content.yaml");
});
