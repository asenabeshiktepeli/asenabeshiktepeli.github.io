/* Chat panel for "Ask about Asena" (templates/base.html, every page except /ask/).
   The floating button stays a plain link to /ask/. A plain left click opens this panel instead; any other
   click (Ctrl/Cmd/Shift/Alt, middle or right button) works as a normal link, and without JavaScript the
   link simply opens /ask/. While the panel is open the button closes it again (aria-expanded).
   Answers: the shared search core (static/ask-core.js, window.AskCore) over static/passages.json, the
   same rules as /ask/: at most 3 passages word for word with their source, or the fallback message.
   passages.json is downloaded only when the panel is opened the first time, never on page load.
   Privacy: questions are never sent, stored or counted. The conversation exists only in this page's
   memory (the panel) and is gone when the page closes: no storage, no cookies, no other requests.
   All texts come from the page (data-messages and the panel markup, content.yaml). */
(function () {
  "use strict";

  var core = typeof window !== "undefined" && window.AskCore ? window.AskCore
    : typeof require === "function" ? require("./ask-core.js") : null;

  // One question -> the same result /ask/ shows (status "answer" with passages, or "fallback").
  function respond(query, index) {
    return core.answer(query, index);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;  // never innerHTML: questions and passages stay plain text
    return node;
  }

  function init() {
    var fab = document.querySelector(".ask-fab");
    var panel = document.querySelector("[data-ask-chat]");
    if (!fab || !panel || !core) return;  // the button then keeps working as a link to /ask/
    var log = panel.querySelector("[data-ask-chat-log]");
    var form = panel.querySelector("[data-ask-chat-form]");
    var input = panel.querySelector("[data-ask-chat-input]");
    var closeButton = panel.querySelector("[data-ask-chat-close]");
    var t = JSON.parse(panel.getAttribute("data-messages"));
    var contactUrl = panel.getAttribute("data-contact");
    var indexPromise = null;

    fab.setAttribute("aria-controls", panel.id);
    fab.setAttribute("aria-expanded", "false");

    function loadIndex() {
      if (!indexPromise) {
        indexPromise = fetch(panel.getAttribute("data-source"))
          .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
          .then(core.buildIndex)
          .catch(function (error) { indexPromise = null; throw error; });  // try again on the next question
      }
      return indexPromise;
    }

    function open() {
      panel.hidden = false;
      fab.setAttribute("aria-expanded", "true");
      loadIndex().catch(function () {});  // a failed download shows its message when a question is asked
      input.focus();
    }

    function close() {
      panel.hidden = true;
      fab.setAttribute("aria-expanded", "false");
      fab.focus();
    }

    function bubble(className, label) {
      var node = el("div", className);
      node.appendChild(el("span", "visually-hidden", label + " "));
      log.appendChild(node);
      return node;
    }

    function showAnswer(result) {
      var node = bubble("ask-chat-msg ask-chat-a", t.answer);
      if (result.status === "answer") {
        result.passages.forEach(function (p) {
          var item = el("div", "ask-chat-passage");
          item.appendChild(el("p", "", p.text));
          var source = el("p", "ask-chat-source", t.source + " " + p.title);
          if (p.label) {
            source.appendChild(document.createTextNode(" "));
            source.appendChild(el("span", "badge", p.label));
          }
          item.appendChild(source);
          node.appendChild(item);
        });
      } else {
        node.appendChild(el("p", "", t.fallback));
        if (result.notFound.length) node.appendChild(el("p", "", t.not_found + " " + result.notFound.join(", ")));
        var link = el("a", "", t.contact);
        link.href = contactUrl;
        var line = el("p");
        line.appendChild(link);
        node.appendChild(line);
      }
      log.scrollTop = log.scrollHeight;
    }

    fab.addEventListener("click", function (event) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;  // normal link
      event.preventDefault();
      if (panel.hidden) open();
      else close();
    });
    closeButton.addEventListener("click", close);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !panel.hidden) {
        event.preventDefault();
        close();
      }
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();  // the question never goes into the URL
      var query = input.value.trim();
      if (!query) { input.focus(); return; }
      input.value = "";
      bubble("ask-chat-msg ask-chat-q", t.you).appendChild(document.createTextNode(query));
      log.scrollTop = log.scrollHeight;
      loadIndex()
        .then(function (index) { showAnswer(respond(query, index)); })
        .catch(function () { bubble("ask-chat-msg ask-chat-a", t.answer).appendChild(el("p", "", t.load_error)); });
    });
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { respond: respond };
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})();
