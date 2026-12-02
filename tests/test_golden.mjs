// Golden-set evaluation for /ask/: runs every question in eval/golden_qa.yaml through ask.js answer().
// Built-in node only, no packages. Run build.py first, then:  node tests/test_golden.mjs
//
// Every question always runs. Answerable misses are only reported; the exit code is 1 when ANY trap
// question gets an answer (a false positive), or when the golden file cannot be read at all.
// Optional floors (used by CI):  node tests/test_golden.mjs --min-dev 24 --min-holdout 15
// = the minimum number of CORRECT questions per set; fewer than that also gives exit code 1.
// Without these options the behaviour is unchanged.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const ask = require(join(ROOT, "docs", "static", "ask.js"));
const passages = JSON.parse(readFileSync(join(ROOT, "docs", "static", "passages.json"), "utf8"));
const index = ask.buildIndex(passages);
const passageIds = new Set(passages.map((p) => p.id));

// "--min-dev 24" -> 24; missing option -> null (no floor). A bad value stops the run with exit code 1.
function readFloor(name) {
  const at = process.argv.indexOf(name);
  if (at === -1) return null;
  const value = Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 0) {
    console.error(`${name} needs a whole number of correct questions, got ${JSON.stringify(process.argv[at + 1])}`);
    process.exit(1);
  }
  return value;
}
const floors = { dev: readFloor("--min-dev"), holdout: readFloor("--min-holdout") };

// eval/golden_qa.yaml: one "- {json}" line per question; comments and blank lines are skipped.
function loadGolden(file) {
  const items = [];
  readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
    const text = line.trim();
    if (!text || text.startsWith("#")) return;
    if (!text.startsWith("- ")) throw new Error(`line ${i + 1}: expected "- {json}", got ${JSON.stringify(text.slice(0, 40))}`);
    items.push(JSON.parse(text.slice(2)));
  });
  return items;
}

let golden;
try {
  golden = loadGolden(join(ROOT, "eval", "golden_qa.yaml"));
} catch (error) {
  console.error("Cannot read eval/golden_qa.yaml:", error.message);
  process.exit(1);
}

// Shape checks are warnings only: every question still runs.
const warnings = [];
const ids = golden.map((q) => q.id);
if (new Set(ids).size !== ids.length) warnings.push("duplicate question ids");
for (const q of golden) {
  if (!q.id || !q.question || !q.expect || !["dev", "holdout"].includes(q.set)) warnings.push(`${q.id || "?"}: missing id/question/expect/set`);
  if (q.expect && q.expect.passage && !passageIds.has(q.expect.passage)) warnings.push(`${q.id}: expected passage "${q.expect.passage}" is not in passages.json`);
}

const describe = (r) => r.status === "answer"
  ? r.passages.map((p) => `${p.id} (${p.score.toFixed(2)})`).join(", ")
  : `fallback (coverage ${(r.coverage * 100).toFixed(0)}%, best ${r.bestScore.toFixed(2)}${r.notFound.length ? ", not found: " + r.notFound.join(", ") : ""})`;

const results = golden.map((q) => {
  let r;
  try {
    r = ask.answer(q.question, index);
  } catch (error) {
    return { q, ok: false, trap: !!(q.expect && q.expect.fallback), got: "error: " + error.message, falsePositive: false };
  }
  const trap = !!q.expect.fallback;
  const ok = trap ? r.status === "fallback" : r.status === "answer" && r.passages[0].id === q.expect.passage;
  const rank = !trap && r.status === "answer" ? r.passages.findIndex((p) => p.id === q.expect.passage) + 1 : 0;
  return { q, ok, trap, got: describe(r), rank, shown: r.passages.length, falsePositive: trap && r.status === "answer" };
});

const failures = results.filter((x) => !x.ok);
console.log(`Golden set: ${golden.length} questions (${results.filter((x) => x.trap).length} traps), ${passages.length} passages`);
warnings.forEach((w) => console.log("WARN", w));
console.log(`\nFailures (${failures.length}):`);
for (const f of failures) {
  const expected = f.trap ? "fallback" : `${f.q.expect.passage} first`;
  const note = f.falsePositive ? "  <-- TRAP ANSWERED" : f.rank > 1 ? `  (expected passage shown at #${f.rank})` : "";
  console.log(`  ${f.q.id} [${f.q.set}] ${JSON.stringify(f.q.question)}\n      expected: ${expected}\n      got:      ${f.got}${note}`);
}

const pct = (set) => {
  const rows = results.filter((x) => x.q.set === set);
  const ok = rows.filter((x) => x.ok).length;
  return `${set} ${ok}/${rows.length} (${rows.length ? ((ok / rows.length) * 100).toFixed(1) : "0.0"}%)`;
};
const falsePositives = results.filter((x) => x.falsePositive);
const traps = results.filter((x) => x.trap);
// Metric only (never a failure): passages shown per answerable question (a fallback counts as 0).
const avgShown = (set) => {
  const rows = results.filter((x) => !x.trap && (!set || x.q.set === set));
  return rows.length ? (rows.reduce((sum, x) => sum + (x.shown || 0), 0) / rows.length).toFixed(2) : "0.00";
};
console.log(`\nAverage passages shown per answerable question: all ${avgShown()} | dev ${avgShown("dev")} | holdout ${avgShown("holdout")}`);
console.log(`Traps answered by mistake: ${falsePositives.length}/${traps.length}${falsePositives.length ? " -> " + falsePositives.map((x) => x.q.id).join(", ") : ""}`);
const correct = (set) => results.filter((x) => x.q.set === set && x.ok).length;
const belowFloor = Object.entries(floors).filter(([set, min]) => min !== null && correct(set) < min);
if (floors.dev !== null || floors.holdout !== null) {
  console.log("Minimum correct: " + Object.entries(floors).filter(([, min]) => min !== null)
    .map(([set, min]) => `${set} ${correct(set)} correct, minimum ${min}: ${correct(set) < min ? "BELOW" : "ok"}`).join(" | "));
}
console.log(`Accuracy: ${pct("dev")} | ${pct("holdout")}`);
process.exitCode = falsePositives.length || belowFloor.length ? 1 : 0;
