/* /ask/ ("Ask about Asena"): answers ONLY from static/passages.json, the verified facts of this site.
   Nothing is written or summarised: at most 3 passages are shown word for word, each with its source.
   When the question's words are not in the passages (or the match is weak) it says so instead.
   Privacy: what the visitor types is never sent, stored or counted. The only request this file makes
   is the passages.json download; there is no tracking event on the form.
   The pure functions (tokenize, buildIndex, bm25Rank, answer) are exported for node tests. */
(function () {
  "use strict";

  var K1 = 1.5;
  var B = 0.75;
  var TITLE_WEIGHT = 2;        // title words count twice
  var MIN_COVERAGE = 0.6;      // share of the question's meaningful words that must exist in the passages
  var MIN_SCORE = 1.0;         // best BM25 score needed to show anything
  var RELATIVE_SCORE = 0.5;    // further passages must score at least half of the best one
  var MAX_PASSAGES = 3;

  // Common English words, plus question verbs ("tell me", "do you know", "do you speak", "do you use")
  // that carry no topic.
  var STOPWORDS = new Set((
    "a an the and or but if then so of to in on at by for from with about into over under as is are was were be been being " +
    "am do does did done doing have has had having can could would should will shall may might must " +
    "i me my mine myself you your yours yourself we us our ours he him his she her hers it its they them their theirs " +
    "this that these those there here what which who whom whose when where why how " +
    "not no yes any some all each every more most other such only own same than too very just also " +
    "please tell know speak explain describe mean show give let use used using ok okay hi hello thank thanks"
  ).split(" "));

  // Light stemming suffixes (see normalize). Defined before PRIVATE_TERMS and SYNONYMS, which use normalize.
  var SUFFIXES = ["ing", "ers", "ed", "er"];

  // Personal data is never answered here, even if the word also appears in a passage (for example
  // "phone" in "questions by email, WhatsApp, phone"): these words always count as not found.
  // Compared after the same stemming as everything else ("married" -> "marri").
  var PRIVATE_TERMS = new Set((
    "phone telephone mobile cellphone address home salary wage income age birthday birth born " +
    "passport iban ssn married religion"
  ).split(" ").map(normalize));

  // Question words that are not in the facts but mean words that are. They only widen the search
  // (a word counts as found when it or its synonym is in the facts); private words never get one.
  var SYNONYM_LINES = [
    ["based located location", "kyrenia cyprus"],  // where someone is based: Kyrenia, Cyprus is the only place named in the facts
    ["unpaid overdue", "invoice payment"],          // unpaid or overdue bills are what invoice and payment follow-up is about
  ];
  var SYNONYMS = new Map();
  SYNONYM_LINES.forEach(function (line) {
    var targets = line[1].split(" ").map(normalize);
    line[0].split(" ").map(normalize).forEach(function (word) { SYNONYMS.set(word, targets); });
  });

  function normalize(word) {
    // plural trim first ("reminders" -> "reminder"; keeps "address", "class" and short words) ...
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) word = word.slice(0, -1);
    // ... then one light suffix, keeping a stem of at least 4 letters ("reminder" -> "remind", "tracking" -> "track")
    for (var i = 0; i < SUFFIXES.length; i++) {
      if (word.endsWith(SUFFIXES[i]) && word.length - SUFFIXES[i].length >= 4) return word.slice(0, -SUFFIXES[i].length);
    }
    return word;
  }

  function expand(term) {
    return PRIVATE_TERMS.has(term) ? [term] : [term].concat(SYNONYMS.get(term) || []);
  }

  function tokenize(text) {
    return String(text || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(function (w) { return w.length > 1 && !STOPWORDS.has(w); })
      .map(normalize)
      .filter(function (w) { return !STOPWORDS.has(w); });
  }

  function buildIndex(passages) {
    var df = new Map();
    var docs = passages.map(function (p) {
      var titleTokens = tokenize(p.title);
      var tokens = [];
      for (var i = 0; i < TITLE_WEIGHT; i++) tokens = tokens.concat(titleTokens);
      tokens = tokens.concat(tokenize(p.text));
      var tf = new Map();
      tokens.forEach(function (t) { tf.set(t, (tf.get(t) || 0) + 1); });
      tf.forEach(function (_, t) { df.set(t, (df.get(t) || 0) + 1); });
      return { passage: p, tf: tf, length: tokens.length };
    });
    var total = docs.reduce(function (sum, d) { return sum + d.length; }, 0);
    return { docs: docs, df: df, n: docs.length, avgLength: docs.length ? total / docs.length : 0 };
  }

  function bm25Rank(index, terms) {
    var unique = Array.from(new Set(terms));
    return index.docs
      .map(function (doc) {
        var score = 0;
        unique.forEach(function (t) {
          var tf = doc.tf.get(t);
          if (!tf) return;
          var df = index.df.get(t);
          var idf = Math.log(1 + (index.n - df + 0.5) / (df + 0.5));
          score += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * doc.length / index.avgLength));
        });
        return { passage: doc.passage, score: score };
      })
      .filter(function (r) { return r.score > 0; })
      .sort(function (a, b) { return b.score - a.score; });
  }

  function sampleLabel(passage) {
    // the label is the part after " · " in the topic, e.g. "portfolio: X · Sample project (fictional data)"
    var parts = String(passage.topic || "").split(" · ");
    var label = parts.length > 1 ? parts[parts.length - 1] : "";
    return /sample project/i.test(label) ? label : "";
  }

  // Returns { status: "answer" | "fallback", passages: [...], notFound: [...], coverage, bestScore }.
  function answer(query, index) {
    var terms = Array.from(new Set(tokenize(query)));
    var inFacts = function (t) { return index.df.has(t); };
    // coverage is still counted over the question's own words; a word is found when it or a synonym is in the facts
    var notFound = terms.filter(function (t) { return PRIVATE_TERMS.has(t) || !expand(t).some(inFacts); });
    var found = terms.filter(function (t) { return notFound.indexOf(t) === -1; });
    var coverage = terms.length ? found.length / terms.length : 0;
    var searchTerms = [];
    found.forEach(function (t) { expand(t).filter(inFacts).forEach(function (x) { if (searchTerms.indexOf(x) === -1) searchTerms.push(x); }); });
    var ranked = coverage >= MIN_COVERAGE ? bm25Rank(index, searchTerms) : [];
    var best = ranked.length ? ranked[0].score : 0;
    var result = { status: "fallback", passages: [], notFound: notFound, coverage: coverage, bestScore: best };
    if (!terms.length || coverage < MIN_COVERAGE || best < MIN_SCORE) return result;
    result.status = "answer";
    result.passages = ranked
      .filter(function (r) { return r.score >= best * RELATIVE_SCORE; })
      .slice(0, MAX_PASSAGES)
      .map(function (r) {
        return { id: r.passage.id, title: r.passage.title, text: r.passage.text, label: sampleLabel(r.passage), score: r.score };
      });
    return result;
  }

  // ---------- Page ----------
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;  // never innerHTML: passages and the question stay plain text
    return node;
  }

  function render(out, result, t, contactUrl) {
    out.replaceChildren();
    if (result.status === "answer") {
      result.passages.forEach(function (p) {
        var card = el("article", "ai-page-sample");
        card.appendChild(el("p", "", p.text));
        var source = el("p", "cd-hint", t.source + " " + p.title);
        if (p.label) {
          source.appendChild(document.createTextNode(" "));
          source.appendChild(el("span", "badge", p.label));
        }
        card.appendChild(source);
        out.appendChild(card);
      });
      return;
    }
    var box = el("div", "ai-callout");
    box.appendChild(el("p", "", t.fallback));
    if (result.notFound.length) box.appendChild(el("p", "", t.not_found + " " + result.notFound.join(", ")));
    var link = el("a", "", t.contact);
    link.href = contactUrl;
    var line = el("p");
    line.appendChild(link);
    box.appendChild(line);
    out.appendChild(box);
  }

  function init() {
    var rootEl = document.querySelector("[data-ask]");
    if (!rootEl) return;
    var form = rootEl.querySelector("[data-ask-form]");
    var input = rootEl.querySelector("[data-ask-input]");
    var out = rootEl.querySelector("[data-ask-results]");
    var t = JSON.parse(rootEl.getAttribute("data-messages"));
    var contactUrl = rootEl.getAttribute("data-contact");
    var indexPromise = fetch(rootEl.getAttribute("data-source"))
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(buildIndex);
    form.addEventListener("submit", function (event) {
      event.preventDefault();  // the question never goes into the URL
      var query = input.value.trim();
      if (!query) { input.focus(); return; }
      indexPromise
        .then(function (index) { render(out, answer(query, index), t, contactUrl); })
        .catch(function () { out.replaceChildren(el("p", "ai-callout", t.load_error)); });
    });
  }

  var api = { tokenize: tokenize, buildIndex: buildIndex, bm25Rank: bm25Rank, answer: answer, sampleLabel: sampleLabel, normalize: normalize,
              settings: { K1: K1, B: B, TITLE_WEIGHT: TITLE_WEIGHT, MIN_COVERAGE: MIN_COVERAGE, MIN_SCORE: MIN_SCORE, MAX_PASSAGES: MAX_PASSAGES } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})();
