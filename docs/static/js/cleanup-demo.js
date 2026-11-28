/* Data Cleanup Demo (/cleanup-demo/). Cleans a pasted CSV order list in the browser:
   nothing is uploaded or stored. Texts come from the page (content.yaml "cleanup_demo").

   The cleaning rules (cleanCsv and helpers) have no DOM code, so they can be tested in Node:
   module.exports = { ... } when loaded outside a browser. */
(function () {
  "use strict";

  var COLUMNS = ["order_id", "customer", "email", "date", "amount", "country"];

  // ---------- Parsing ----------

  // Minimal CSV: commas, double-quoted fields ("" = a quote inside), \n or \r\n line ends.
  function parseCsv(text) {
    var rows = [], row = [], field = "", inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuotes) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') inQuotes = false;
        else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    // Drop blank lines
    return rows.filter(function (r) { return r.some(function (v) { return v.trim() !== ""; }); });
  }

  // ---------- One rule per column ----------

  function titleCase(value) {
    // Capital letter at the start and after a space, hyphen or apostrophe: "o'neil" -> "O'Neil"
    return value.trim().toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, function (m, sep, ch) {
      return sep + ch.toUpperCase();
    }).replace(/\s+/g, " ");
  }

  var EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

  function cleanEmail(value) {
    var email = value.trim().toLowerCase();
    return { value: email, valid: EMAIL_RE.test(email) };
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function validDate(y, m, d) {
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  // 2026-11-03, 03.11.2026, 3/11/2026 (day first) -> "2026-11-03"; null if unreadable
  function cleanDate(value) {
    var v = value.trim(), m, y, mo, d;
    if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = v.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else return null;
    return validDate(y, mo, d) ? y + "-" + pad(mo) + "-" + pad(d) : null;
  }

  var SYMBOLS = { "$": "USD", "€": "EUR", "£": "GBP" };

  // "$1,250.50" -> 1250.50 USD, "49,90 EUR" -> 49.90 EUR, "1.200,00 EUR" -> 1200.00 EUR, " 75 " -> 75
  function cleanAmount(value) {
    var v = value.trim(), currency = "";
    var code = v.match(/\b(USD|EUR|GBP)\b/i);
    if (code) { currency = code[1].toUpperCase(); v = v.replace(code[0], ""); }
    var sym = v.match(/[$€£]/);
    if (sym) { currency = currency || SYMBOLS[sym[0]]; v = v.replace(sym[0], ""); }
    v = v.replace(/\s+/g, "");
    if (!/^\d[\d.,]*$/.test(v)) return null;
    var lastDot = v.lastIndexOf("."), lastComma = v.lastIndexOf(",");
    var decimal = "";
    if (lastDot >= 0 && lastComma >= 0) decimal = lastDot > lastComma ? "." : ",";   // the later one is the decimal mark
    else if (lastComma >= 0) decimal = /,\d{1,2}$/.test(v) ? "," : "";               // "49,90" decimal, "1,250" thousands
    else if (lastDot >= 0) decimal = /\.\d{1,2}$/.test(v) ? "." : "";
    var intPart = v, frac = "";
    if (decimal) { var at = v.lastIndexOf(decimal); intPart = v.slice(0, at); frac = v.slice(at + 1); }
    intPart = intPart.replace(/[.,]/g, "");
    if (!intPart || /[.,]/.test(frac)) return null;
    var number = Number(intPart + (frac ? "." + frac : ""));
    if (!isFinite(number)) return null;
    return { value: number.toFixed(2), currency: currency };
  }

  var COUNTRY_ALIASES = { "uk": "United Kingdom", "u.k.": "United Kingdom", "united kingdom": "United Kingdom" };

  function cleanCountry(value) {
    var key = value.trim().toLowerCase().replace(/\s+/g, " ");
    if (COUNTRY_ALIASES[key]) return COUNTRY_ALIASES[key];
    if (key === "usa" || key === "us") return key.toUpperCase();   // short codes stay in capitals
    return titleCase(value);
  }

  // ---------- Whole list ----------

  function fillIn(template, values) {
    return String(template || "").replace(/\{(\w+)\}/g, function (m, k) { return values[k] !== undefined ? values[k] : m; });
  }

  // Returns { error } or { rows, review, summary }. messages: texts from content.yaml.
  function cleanCsv(text, messages) {
    messages = messages || {};
    var rows = parseCsv(text || "");
    if (rows.length < 2) return { error: messages.empty || "Nothing to clean." };
    var header = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    var index = {};
    COLUMNS.forEach(function (c) { index[c] = header.indexOf(c); });
    var missing = COLUMNS.filter(function (c) { return index[c] < 0; });
    if (missing.length) return { error: fillIn(messages.missing_columns, { columns: missing.join(", ") }) };

    var out = [], review = [], seen = {}, duplicates = 0, fixed = 0;
    rows.slice(1).forEach(function (raw, i) {
      var line = i + 2;   // line number in the text box (header is line 1)
      var get = function (c) { var v = raw[index[c]]; return v === undefined ? "" : v; };
      var problems = [];
      if (raw.length !== header.length) problems.push(fillIn(messages.wrong_columns, { expected: header.length, found: raw.length }));

      var id = get("order_id").trim();
      var email = cleanEmail(get("email"));
      var date = cleanDate(get("date"));
      var amount = cleanAmount(get("amount"));
      var row = {
        order_id: id,
        customer: titleCase(get("customer")),
        email: email.value,
        date: date === null ? get("date").trim() : date,
        amount: amount === null ? get("amount").trim() : amount.value,
        currency: amount === null ? "" : amount.currency,
        country: cleanCountry(get("country"))
      };

      // Exact repeat of an earlier row (same cleaned values): removed
      var key = COLUMNS.map(function (c) { return row[c]; }).concat(row.currency).join("\u0001");
      if (id && seen[id]) {
        if (seen[id] === key) { duplicates++; return; }
        problems.push(messages.id_conflict || "Same order_id, different details");
      }
      if (id && !seen[id]) seen[id] = key;

      if (!id) problems.push(messages.missing_id || "Missing order_id");
      if (!email.valid) problems.push(fillIn(messages.invalid_email, { value: email.value }));
      if (date === null) problems.push(fillIn(messages.bad_date, { value: get("date").trim() }));
      if (amount === null) problems.push(fillIn(messages.bad_amount, { value: get("amount").trim() }));

      // Values fixed: cells whose cleaned text differs from what was pasted
      ["order_id", "customer", "email", "date", "amount", "country"].forEach(function (c) {
        if (row[c] !== get(c)) fixed++;
      });

      row.line = line;
      row.flagged = problems.length > 0;
      out.push(row);
      if (problems.length) review.push({ line: line, order_id: id, problems: problems });
    });

    return {
      rows: out,
      review: review,
      summary: { rows_in: rows.length - 1, rows_out: out.length, duplicates: duplicates, fixed: fixed, flagged: review.length }
    };
  }

  var api = { parseCsv: parseCsv, titleCase: titleCase, cleanEmail: cleanEmail, cleanDate: cleanDate,
              cleanAmount: cleanAmount, cleanCountry: cleanCountry, cleanCsv: cleanCsv };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  // ---------- Page ----------

  function setup(root) {
    var input = root.querySelector("#cd-input");
    var cleanBtn = root.querySelector("[data-cd-clean]");
    var resetBtn = root.querySelector("[data-cd-reset]");
    var error = root.querySelector("[data-cd-error]");
    var results = root.querySelector("[data-cd-results]");
    var summaryEl = root.querySelector("[data-cd-summary]");
    var reviewEl = root.querySelector("[data-cd-review]");
    var tbody = root.querySelector("[data-cd-tbody]");
    var announce = root.querySelector("[data-cd-announce]");
    var messages = JSON.parse(root.getAttribute("data-messages") || "{}");
    var labels = JSON.parse(root.getAttribute("data-summary") || "{}");
    var reviewEmpty = root.getAttribute("data-review-empty") || "";

    function el(tag, text, className) {
      var node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    }

    function run() {
      var result = cleanCsv(input.value, messages);
      if (result.error) {
        error.textContent = result.error;
        error.hidden = false;
        results.hidden = true;
        return;
      }
      error.hidden = true;

      summaryEl.textContent = "";
      ["rows_in", "rows_out", "duplicates", "fixed", "flagged"].forEach(function (k) {
        var item = el("div", undefined, "cd-stat");
        item.appendChild(el("dt", labels[k] || k));
        item.appendChild(el("dd", String(result.summary[k])));
        summaryEl.appendChild(item);
      });

      reviewEl.textContent = "";
      if (!result.review.length) reviewEl.appendChild(el("li", reviewEmpty, "cd-review-empty"));
      result.review.forEach(function (r) {
        var li = el("li");
        li.appendChild(el("strong", (r.order_id || "—") + " (line " + r.line + "): "));
        li.appendChild(document.createTextNode(r.problems.join("; ")));
        reviewEl.appendChild(li);
      });

      tbody.textContent = "";
      result.rows.forEach(function (r) {
        var tr = el("tr", undefined, r.flagged ? "is-flagged" : "");
        ["order_id", "customer", "email", "date", "amount", "currency", "country"].forEach(function (c, i) {
          var cell = el(i === 0 ? "th" : "td", r[c]);
          if (i === 0) cell.setAttribute("scope", "row");
          tr.appendChild(cell);
        });
        tbody.appendChild(tr);
      });

      results.hidden = false;
      var s = result.summary;
      announce.textContent = [labels.rows_in + ": " + s.rows_in, labels.rows_out + ": " + s.rows_out,
        labels.duplicates + ": " + s.duplicates, labels.fixed + ": " + s.fixed, labels.flagged + ": " + s.flagged].join(". ");
    }

    cleanBtn.addEventListener("click", run);
    resetBtn.addEventListener("click", function () {
      input.value = input.defaultValue;   // the sample as it came with the page
      error.hidden = true;
      results.hidden = true;
      announce.textContent = "";
      input.focus();
    });
  }

  function init() { Array.prototype.forEach.call(document.querySelectorAll("[data-cleanup]"), setup); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
