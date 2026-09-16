// Offline acceptance simulation for M8: digest computation against synthetic
// sheet rows, generator determinism/distribution/edge cases, and the
// benchmark summarizer with a known-answer result set.
const fs = require("fs");
const path = require("path");
const { generate } = require("./generate-synthetic-leads");
const { percentile, summarize, buildReadmeLine } = require("./benchmark");

const root = path.join(__dirname, "..");
let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "06-metrics-digest.json"), "utf8"));

// ---------- 1. workflow structure + resilience ----------
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) structOk = false;
  for (const b of conns.main) for (const t of b || []) if (!nodeNames.has(t.node)) structOk = false;
}
check("06: connections resolve", structOk);
check("06: sheet read + both API calls continue-on-error",
  ["Read Shadow Rows", "Fetch Workflows", "Fetch Executions"].every((n) => wf.nodes.find((x) => x.name === n).onError === "continueRegularOutput"));
check("06: Telegram digest has retryOnFail", wf.nodes.find((n) => n.name === "Send Digest").retryOnFail === true);

// ---------- 2. Compute Daily Metrics against synthetic rows ----------
const computeCode = wf.nodes.find((n) => n.name === "Compute Daily Metrics").parameters.jsCode;
const buildCode = wf.nodes.find((n) => n.name === "Build Digest").parameters.jsCode;
function runItems(jsCode, itemJsons, refs = {}) {
  const sandbox = { items: itemJsons.map((j) => ({ json: j })), $json: itemJsons[0] ?? {}, $env: {}, $: (name) => ({ first: () => ({ json: refs[name] }) }) };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

const now = Date.now();
const iso = (agoH) => new Date(now - agoH * 3600 * 1000).toISOString();
const row = (agoH, outcome, dur, flags = "", lang = "uk", intent = "purchase") => ({ ts: iso(agoH), lead_id: "x", channel: "gmail", language: lang, intent, urgency: "med", qual_confidence: 0.9, send_confidence: 0.9, guardrail_flags: flags, gate_decision: "auto_send", outcome, duration_ms: dur });

// 24h window: 2 auto_sent, 3 approved, 1 edited, 1 rejected, 1 expired, 2 discarded (10 total)
// + 5 rows OUTSIDE the window that must be excluded from 24h but count all-time
const rows = [
  row(1, "auto_sent", 10000), row(2, "auto_sent", 20000),
  row(3, "approved", 30000), row(4, "approved", 40000), row(5, "approved", 50000),
  row(6, "edited", 60000, "length_exceeded"),
  row(7, "rejected", 70000),
  row(8, "expired", 80000),
  row(9, "discarded", 1000, "", "en", "spam"), row(10, "discarded", 1000, "", "ru", "spam"),
  row(30, "approved", 99000), row(40, "approved", 99000), row(50, "approved", 99000), row(60, "approved", 99000), row(70, "approved", 99000),
];
let m = runItems(computeCode, rows)._m;
check("24h window filters correctly (10 in, 15 all-time)", m.day_total === 10 && m.all_time === 15);
check("auto-resolve % = auto/(non-discard) = 2/8 = 25%", m.auto_resolve_pct === 25, String(m.auto_resolve_pct));
check("agreement % = approved/human = 3/5 = 60%", m.agreement_pct === 60, String(m.agreement_pct));
check("flagged count from non-empty guardrail_flags", m.flagged === 1);
// durations sorted: 1000,1000,10000..80000 (n=10) -> p95 = ceil(0.95*10)=10th = 80000
check("p95 duration = 80000ms", m.p95_ms === 80000, String(m.p95_ms));
check("language + intent distributions present", m.langs.uk === 8 && m.langs.en === 1 && m.intents.spam === 2);

// empty sheet / error shape -> zeroed but alive
m = runItems(computeCode, [{ error: { message: "sheets down" } }])._m;
check("sheet error -> zeroed metrics, sheet_ok=false", m.day_total === 0 && m.sheet_ok === false && m.agreement_pct === null);

// ---------- 3. Build Digest ----------
const okM = runItems(computeCode, rows)._m;
const wfList = { data: [{ id: "w1", name: "LeadFlow · 02 Qualifier" }, { id: "w2", name: "LeadFlow · 04 Drafter" }, { id: "w9", name: "Unrelated" }] };
const exList = { data: [
  { workflowId: "w1", status: "success", startedAt: iso(1), stoppedAt: new Date(now - 1 * 3600 * 1000 + 7000).toISOString() },
  { workflowId: "w1", status: "error", startedAt: iso(2), stoppedAt: iso(2) },
  { workflowId: "w2", status: "success", startedAt: iso(3), stoppedAt: new Date(now - 3 * 3600 * 1000 + 9000).toISOString() },
  { workflowId: "w1", status: "success", startedAt: iso(30), stoppedAt: iso(30) }, // outside 24h
  { workflowId: "w9", status: "success", startedAt: iso(1), stoppedAt: iso(1) },   // not LeadFlow
] };
let digest = runItems(buildCode, [exList], { "Compute Daily Metrics": { _m: okM }, "Fetch Workflows": wfList }, )._digest;
check("digest: headline numbers present", digest.includes("Leads: 10 (2 discarded)") && digest.includes("Auto-sent: 2 (25% of non-spam)") && digest.includes("agreement 60%"));
check("digest: per-agent 24h stats (2 runs, 1 err, avg 7.0s)", digest.includes("02 Qualifier: 2 runs · 1 err · avg 7.0s") && digest.includes("04 Drafter: 1 runs · 0 err · avg 9.0s"));
check("digest: markdown-safe (no *_`[] chars)", !/[*_`\[\]]/.test(digest));
digest = runItems(buildCode, [{ error: "api down" }], { "Compute Daily Metrics": { _m: okM }, "Fetch Workflows": { error: "api down" } })._digest;
check("digest: API down -> skip note, digest still built", digest.includes("per-agent stats skipped") && digest.includes("Leads: 10"));

// ---------- 4. generator: determinism, distribution, edges ----------
const a = generate(500, 42);
const b = generate(500, 42);
check("generator deterministic: seed 42 twice -> identical", JSON.stringify(a) === JSON.stringify(b));
check("generator: different seed -> different set", JSON.stringify(a) !== JSON.stringify(generate(500, 7)));
check("500 leads, unique ids, non-empty bodies", a.length === 500 && new Set(a.map((l) => l.id)).size === 500 && a.every((l) => l.message.body.length > 0));
const share = (pred) => a.filter(pred).length / a.length;
check("intent distribution ~45/20/17/10/8 (±6%)",
  Math.abs(share((l) => l._intended === "purchase") - 0.45) < 0.06 &&
  Math.abs(share((l) => l._intended === "support") - 0.2) < 0.06 &&
  Math.abs(share((l) => l._intended === "spam") - 0.17) < 0.06);
check("channel mix + empty subjects + missing emails present",
  share((l) => l.channel === "gmail") > 0.25 && share((l) => l.message.subject === "") > 0.25 && a.some((l) => l.contact.email === ""));
check("fixtures: vip + returning + degraded(null) present",
  a.some((l) => l.enrichment && (l.enrichment.tags || []).includes("vip")) &&
  a.some((l) => l.enrichment && (l.enrichment.tags || []).includes("repeat")) &&
  a.some((l) => l.enrichment === null));
check("edge cases: mixed-language + long bodies present",
  a.some((l) => /выйдет/.test(l.message.body)) && a.some((l) => l.message.body.length > 500));

// ---------- 5. benchmark summarizer with known answers ----------
check("percentile: p95 of 1..100 = 95", percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95) === 95);
const mk = (conf, flags = [], discard = false, ms = 1000) => ({ ms, lead: { routing: { decision: discard ? "discard" : null }, message: { language: "uk" }, draft: { reply_text: "x", send_confidence: conf, guardrail_flags: flags } } });
const results = [
  mk(0.95, [], false, 1000), mk(0.95, [], false, 2000), mk(0.92, [], false, 3000), // auto ×3
  mk(0.7, [], false, 4000), mk(0.95, ["discount_promise"], false, 5000),            // human ×2 (one flagged)
  mk(0, [], true, 500), mk(0, [], true, 500),                                       // discard ×2
  { ms: 9000, error: "HTTP 500" },                                                  // error ×1
];
const s = summarize(results, 0.9);
check("summarize: 8 total, 1 error, 2 discard, 3 auto, 2 human", s.n === 8 && s.errors === 1 && s.discarded === 2 && s.auto_send === 3 && s.human_review === 2);
check("auto-resolve 3/5 = 60%, violations 1/5 = 20%", s.auto_resolve_pct === 60 && s.guardrail_violation_pct === 20);
check("latency: p95 = 5000 (errors excluded)", s.latency_ms.p95 === 5000, String(s.latency_ms.p95));
const line = buildReadmeLine(s, 120);
check("README line format", line.includes("8 leads") && line.includes("60% auto-resolved at ≥0.9") && line.includes("p95 latency 5.0s") && line.includes("1 silent failures"));

console.log(pass ? "\nM8 simulation: GREEN" : "\nM8 simulation: RED");
process.exit(pass ? 0 : 1);
