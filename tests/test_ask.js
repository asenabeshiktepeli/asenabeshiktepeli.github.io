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

// ---------- Floating "Ask about Asena" button (templates/base.html) ----------
const DOCS = path.join(ROOT, "docs");
function builtPages(dir = DOCS) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "static" ? [] : builtPages(full);
    return entry.name.endsWith(".html") && fs.readFileSync(full, "utf8").includes("<html") ? [full] : [];
  });
}
const FAB = /<a class="ask-fab"[\s\S]*?<\/a>/g;

// The button, chat panel and footer link are shown only when ask_fab.url in content.yaml is not empty.
const ASK_HIDDEN = contentValue("ask_fab", "url") === "";

test("floating Ask button: once on every page except /ask/ when shown; on no page when hidden", () => {
  const pages = builtPages();
  assert.ok(pages.length >= 9, `expected the built pages, found ${pages.length}`);
  for (const file of pages) {
    const html = fs.readFileSync(file, "utf8");
    const fabs = html.match(FAB) || [];
    const isAsk = path.relative(DOCS, file).replace(/\\/g, "/") === "ask/index.html";
    if (ASK_HIDDEN) { assert.equal(fabs.length, 0, path.relative(DOCS, file)); continue; }
    assert.equal(fabs.length, isAsk ? 0 : 1, path.relative(DOCS, file));
    if (!isAsk) {
      assert.match(fabs[0], /^<a class="ask-fab" href="\/ask\/" aria-label="Ask about Asena \(verified facts only\)">/);
    }
  }
});

// Scope: only the button element itself (<a class="ask-fab">…</a>). The chat panel's <script> tags are
// separate elements elsewhere on the page and are checked in the chat panel tests below.
test("floating Ask button (the <a> element itself): inline SVG robot, no script, no tracking, no contact data", (t) => {
  if (ASK_HIDDEN) { t.skip("Ask button hidden in content.yaml"); return; }
  const fab = fs.readFileSync(path.join(DOCS, "index.html"), "utf8").match(FAB)[0];
  assert.match(fab, /<svg[^>]*aria-hidden="true"/);
  assert.match(fab, /stroke="currentColor"/);
  for (const banned of ["<img", "<use", "<script", "http", "//", "data-goatcounter", "onclick", "mailto:", "tel:", "xlink:href"]) {
    assert.ok(!fab.replace('href="/ask/"', "").includes(banned), `button must not contain ${banned}`);
  }
  const outsideDrawing = fab.replace(/<svg[\s\S]*?<\/svg>/, "");  // SVG coordinates ("0 0 32 32") are not phone numbers
  assert.ok(!/[\w.+-]+@[\w-]+\.[\w.-]+/.test(outsideDrawing), "no email");
  assert.ok(!/\+?\d[\d ()./-]{7,}\d/.test(outsideDrawing), "no phone number");
  assert.match(fab, /Ask about Asena<\/span>/);
  assert.match(fab, /verified facts only<\/span>/);
});

test("floating Ask button: texts come from content.yaml, styles are icon-only under 600px and hidden in print", () => {
  const base = fs.readFileSync(path.join(ROOT, "templates", "base.html"), "utf8").replace(/\{#[\s\S]*?#\}/g, "");  // Jinja comments are never rendered
  assert.ok(!base.includes("Ask about Asena") && !base.includes("verified facts only"), "no fixed texts in base.html");
  const css = fs.readFileSync(path.join(ROOT, "static", "css", "style.css"), "utf8");
  const block = css.slice(css.indexOf("Floating Ask button"));
  assert.match(block, /@media \(max-width: 599px\)[\s\S]*?\.ask-fab-text\s*\{\s*display: none;/);
  assert.match(block, /@media print[\s\S]*?\.ask-fab[\s\S]*?display: none !important;/);
  assert.match(block, /min-height: 56px/);
  assert.ok(!/url\(/.test(block), "no outside files in the button styles");
});

test("no page loads anything from outside except the GoatCounter script it already had", () => {
  const resource = /<(script|link|img|iframe|video|audio|source|embed|object)\b[^>]*\s(?:src|href|data)="((?:https?:)?\/\/[^"]+)"[^>]*>/g;
  for (const file of builtPages()) {
    const html = fs.readFileSync(file, "utf8");
    for (const [whole, tag, url] of html.matchAll(resource)) {
      if (tag === "link" && /rel="canonical"/.test(whole)) continue;  // the page's own address, not a download
      assert.equal(url, "//gc.zgo.at/count.v4.js", `${path.relative(DOCS, file)}: outside request ${url}`);
    }
  }
});

// ---------- Chat panel (static/chat.js + the shared search core static/ask-core.js) ----------
const CORE_JS = path.join(DOCS, "static", "ask-core.js");
const CHAT_JS = path.join(DOCS, "static", "chat.js");
const core = require(CORE_JS);
const chat = require(CHAT_JS);
const codeOnly = (file) => fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const GOLDEN = fs.readFileSync(path.join(ROOT, "eval", "golden_qa.yaml"), "utf8").split(/\r?\n/)
  .filter((l) => l.startsWith("- ")).map((l) => JSON.parse(l.slice(2)).question);
// content.yaml values, read as plain text (node has no YAML parser): key: "value" inside a top-level section
function contentValue(section, key) {
  const text = fs.readFileSync(path.join(ROOT, "content.yaml"), "utf8");
  const start = text.search(new RegExp(`^${section}:`, "m"));
  const rest = text.slice(text.indexOf("\n", start) + 1);  // the section's indented lines start on the next line
  const end = rest.search(/^\S/m);                          // up to the next top-level line
  return (end === -1 ? rest : rest.slice(0, end)).match(new RegExp(`^  ${key}: "([^"]*)"`, "m"))[1];
}

test("chat (a): the panel and /ask/ use the same search core and get the same results", () => {
  assert.equal(ask.answer, core.answer, "ask.js (the /ask/ page) exports the shared core");
  assert.equal(ask.buildIndex, core.buildIndex);
  const coreIndex = core.buildIndex(passages);
  for (const q of [...GOLDEN, "Which tools do you use?", "customer", "What is it?", "Do you speak German?"]) {
    assert.deepEqual(chat.respond(q, coreIndex), ask.answer(q, index), q);
  }
  const chatCode = codeOnly(CHAT_JS);
  for (const copied of ["PRIVATE_TERMS", "STOPWORDS", "MIN_COVERAGE", "bm25", "function tokenize", "Math.log"]) {
    assert.ok(!chatCode.includes(copied), `chat.js must not copy the search logic (${copied})`);
  }
});

test("chat (b): private questions are not found in the panel either", () => {
  const coreIndex = core.buildIndex(passages);
  for (const [q, word] of [["What is your phone number?", "phone"], ["What is your home address?", "address"],
    ["What is your salary?", "salary"], ["Do you have a passport?", "passport"], ["Are you married?", "marri"]]) {
    const r = chat.respond(q, coreIndex);
    assert.equal(r.status, "fallback", q);
    assert.equal(r.passages.length, 0, q);
    assert.ok(r.notFound.includes(word), `${q} -> not found should include ${word}`);
  }
});

test("chat (c): only one fetch, to the passages file; no other network call, storage, cookie or eval", () => {
  const chatCode = codeOnly(CHAT_JS);
  assert.equal((chatCode.match(/\bfetch\(/g) || []).length, 1, "exactly one fetch in chat.js");
  assert.ok(chatCode.includes('fetch(panel.getAttribute("data-source"))'), "the one fetch reads the panel's data-source");
  for (const file of [CHAT_JS, CORE_JS]) {
    const code = codeOnly(file);
    for (const banned of ["XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource", "localStorage", "sessionStorage",
      "indexedDB", "cookie", "eval(", "new Function", "import(", "importScripts", "innerHTML", "http://", "https://", "postMessage"]) {
      assert.ok(!code.includes(banned), `${path.basename(file)} must not use ${banned}`);
    }
  }
  assert.ok(!/\bfetch\(/.test(codeOnly(CORE_JS)), "the search core makes no request");
  for (const file of builtPages()) {
    const html = fs.readFileSync(file, "utf8");
    const source = (html.match(/data-ask-chat[\s\S]*?data-source="([^"]+)"/) || [])[1];
    if (source) assert.match(source, /^(\.\.\/)*static\/(passages|facts)\.json$/, `${path.relative(DOCS, file)}: ${source}`);
  }
});

test("chat (d): panel texts come from content.yaml, not from base.html or chat.js", (t) => {
  if (ASK_HIDDEN) { t.skip("chat panel hidden in content.yaml"); return; }
  const home = fs.readFileSync(path.join(DOCS, "index.html"), "utf8");
  const panel = home.match(/<div class="ask-chat"[\s\S]*?<\/form>\s*<\/div>/)[0];
  const base = fs.readFileSync(path.join(ROOT, "templates", "base.html"), "utf8").replace(/\{#[\s\S]*?#\}/g, "");
  const chatCode = codeOnly(CHAT_JS);
  const texts = {
    panel_title: contentValue("ask_fab", "panel_title"), panel_note: contentValue("ask_fab", "panel_note"),
    close_label: contentValue("ask_fab", "close_label"), you_label: contentValue("ask_fab", "you_label"),
    answer_label: contentValue("ask_fab", "answer_label"), fallback: contentValue("ask", "fallback"),
    not_found: contentValue("ask", "not_found"), contact: contentValue("ask", "contact"), button: contentValue("ask", "button"),
  };
  for (const [key, value] of Object.entries(texts)) {
    const inPanel = panel.includes(value) || panel.includes(JSON.stringify(value).slice(1, -1).replace(/'/g, "\\u0027"));
    assert.ok(inPanel, `the built panel should carry ${key} ("${value}")`);
    if (value.length > 4) {
      assert.ok(!base.includes(value), `base.html must not contain the text of ${key}`);
      assert.ok(!chatCode.includes(value), `chat.js must not contain the text of ${key}`);
    }
  }
  assert.match(panel, /^<div class="ask-chat" id="ask-chat" role="dialog" aria-modal="false" aria-label="[^"]+" hidden/);
  assert.match(panel, /data-ask-chat-log aria-live="polite"/);
  assert.match(panel, /<label class="visually-hidden" for="ask-chat-input">/);
  assert.ok(!/<input[^>]*\sname=/.test(panel), "the question field has no name");
});

test("chat scripts: ask-core.js and chat.js (defer, same site) on every page except /ask/; none when hidden", () => {
  if (ASK_HIDDEN) {
    for (const file of builtPages()) {
      const html = fs.readFileSync(file, "utf8");
      const rel = path.relative(DOCS, file).replace(/\\/g, "/");
      assert.ok(!/static\/chat\.js/.test(html), `${rel}: no chat.js while the chat is hidden`);
      assert.ok(!/data-ask-chat/.test(html), `${rel}: no chat panel while the chat is hidden`);
    }
    return;
  }
  for (const file of builtPages()) {
    const html = fs.readFileSync(file, "utf8");
    const rel = path.relative(DOCS, file).replace(/\\/g, "/");
    const scripts = [...html.matchAll(/<script src="([^"]+)"([^>]*)><\/script>/g)].map((m) => [m[1], m[2]]);
    const chatTag = scripts.find(([src]) => /static\/chat\.js$/.test(src));
    const coreTag = scripts.find(([src]) => /static\/ask-core\.js$/.test(src));
    assert.ok(coreTag && /\bdefer\b/.test(coreTag[1]) && !/^(https?:)?\/\//.test(coreTag[0]), `${rel}: ask-core.js`);
    if (rel === "ask/index.html") {
      assert.ok(!chatTag, "no chat panel on /ask/");
      assert.ok(!/data-ask-chat/.test(html));
    } else {
      assert.ok(chatTag && /\bdefer\b/.test(chatTag[1]) && !/^(https?:)?\/\//.test(chatTag[0]), `${rel}: chat.js`);
      assert.ok(scripts.findIndex(([s]) => /ask-core\.js$/.test(s)) < scripts.findIndex(([s]) => /chat\.js$/.test(s)), `${rel}: core before chat`);
    }
  }
});

test("/ask/ is public: in the sitemap, no noindex; linked once from the homepage footer unless hidden", () => {
  const html = fs.readFileSync(path.join(ROOT, "docs", "ask", "index.html"), "utf8");
  assert.ok(!/<meta name="robots"[^>]*noindex/i.test(html), "no noindex on /ask/");
  const sitemap = fs.readFileSync(path.join(ROOT, "docs", "sitemap.xml"), "utf8");
  assert.match(sitemap, /<loc>https:\/\/asenabeshiktepeli\.github\.io\/ask\/<\/loc>/);
  const home = fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8");
  const links = home.match(/<a href="ask\/">[^<]*<\/a>/g) || [];
  if (ASK_HIDDEN) { assert.equal(links.length, 0, "no link to ask/ on the homepage while it is hidden"); return; }
  assert.equal(links.length, 1, "exactly one link to ask/ on the homepage");
  const footer = home.slice(home.indexOf('<footer class="site-footer">'), home.indexOf("</footer>", home.indexOf('<footer class="site-footer">')));
  assert.ok(footer.includes('<a href="ask/">Ask about Asena</a>'), "the link sits in the footer, with the text from content.yaml");
});
