/* /ask/ ("Ask about Asena"): answers ONLY from static/passages.json, the verified facts of this site.
   Nothing is written or summarised: at most 3 passages are shown word for word, each with its source.
   When the question's words are not in the passages (or the match is weak) it says so instead.
   Privacy: what the visitor types is never sent, stored or counted. The only request this file makes
   is the passages.json download; there is no tracking event on the form.
   The search itself lives in static/ask-core.js (loaded before this file, shared with the chat panel).
   For node tests this file exports that same core (tokenize, buildIndex, bm25Rank, answer, ...). */
(function () {
  "use strict";

  var core = typeof window !== "undefined" && window.AskCore ? window.AskCore : require("./ask-core.js");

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
      .then(core.buildIndex);
    form.addEventListener("submit", function (event) {
      event.preventDefault();  // the question never goes into the URL
      var query = input.value.trim();
      if (!query) { input.focus(); return; }
      indexPromise
        .then(function (index) { render(out, core.answer(query, index), t, contactUrl); })
        .catch(function () { out.replaceChildren(el("p", "ai-callout", t.load_error)); });
    });
  }

  if (typeof module !== "undefined" && module.exports) module.exports = core;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})();
