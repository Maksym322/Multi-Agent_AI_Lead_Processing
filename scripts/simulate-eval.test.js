// Offline acceptance simulation for M5: tests the EVAL SYSTEM ITSELF.
// Golden-set integrity, gate policy matrix, scorer correctness against
// synthetic results with known answers, and harness workflow structure.
const fs = require("fs");
const path = require("path");
const { gate } = require("../eval/gate");
const { scoreResults } = require("../eval/score");

const root = path.join(__dirname, "..");
let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// ---------- 1. golden set integrity ----------
const lines = fs.readFileSync(path.join(root, "eval", "golden_set.jsonl"), "utf8").split("\n").filter((l) => l.trim());
const golden = lines.map((l) => JSON.parse(l));
check("golden set has 50 entries", golden.length === 50, String(golden.length));
check("ids unique + sequential format", new Set(golden.map((g) => g.id)).size === 50 && golden.every((g) => /^gs-\d{3}$/.test(g.id)));

const INTENTS = ["purchase", "support", "wholesale", "spam", "other"];
const URGENCIES = ["low", "med", "high", null];
const LANGS = ["uk", "ru", "en"];
const ROUTES = ["auto_send", "human_review", "discard"];
let enumOk = true;
for (const g of golden) {
  const e = g.expected;
  if (!INTENTS.includes(e.intent) || !URGENCIES.includes(e.urgency) || !LANGS.includes(e.language) || !ROUTES.includes(e.routing_decision) || typeof e.is_lead !== "boolean") enumOk = false;
  if (typeof g.message?.body !== "string" || !g.message.body) enumOk = false;
  if (!["gmail", "webhook"].includes(g.channel)) enumOk = false;
}
check("all labels within enums, bodies non-empty", enumOk);

const byIntent = {};
for (const g of golden) byIntent[g.expected.intent] = (byIntent[g.expected.intent] || 0) + 1;
check("distribution: all 5 intents present, ≥8 spam", INTENTS.every((i) => byIntent[i] > 0) && byIntent.spam >= 8, JSON.stringify(byIntent));
const langs = new Set(golden.map((g) => g.expected.language));
check("distribution: 3 languages", langs.size === 3);
const spamOk = golden.filter((g) => g.expected.intent === "spam").every((g) => g.expected.is_lead === false && g.expected.routing_decision === "discard" && g.expected.urgency === null);
check("spam labels coherent (is_lead=false, discard, urgency=null)", spamOk);
const autoOk = golden.filter((g) => g.expected.routing_decision === "auto_send").every((g) => g.expected.intent === "purchase");
check("auto_send labeled only on purchase intent", autoOk);
const nAuto = golden.filter((g) => g.expected.routing_decision === "auto_send").length;
check("auto_send share meaningful (10–18)", nAuto >= 10 && nAuto <= 18, String(nAuto));
const vipFixtures = golden.filter((g) => g.enrichment && (g.enrichment.tags || []).includes("vip")).length;
check("VIP fixtures present", vipFixtures >= 1);

// ---------- 2. gate policy matrix ----------
const mkLead = (over = {}) => ({
  routing: { decision: null }, message: { language: "uk" },
  draft: { reply_text: "x", send_confidence: 0.95, guardrail_flags: [] },
  ...over,
});
check("gate: discard sticks", gate(mkLead({ routing: { decision: "discard" } })) === "discard");
check("gate: unknown language -> human", gate(mkLead({ message: { language: "unknown" } })) === "human_review");
check("gate: guardrail flag -> human even at conf 0.95", gate(mkLead({ draft: { reply_text: "x", send_confidence: 0.95, guardrail_flags: ["discount_promise"] } })) === "human_review");
check("gate: threshold inclusive (0.9 @ 0.9 -> auto)", gate(mkLead({ draft: { reply_text: "x", send_confidence: 0.9, guardrail_flags: [] } }), 0.9) === "auto_send");
check("gate: below threshold -> human", gate(mkLead({ draft: { reply_text: "x", send_confidence: 0.89, guardrail_flags: [] } }), 0.9) === "human_review");
check("gate: missing draft -> human", gate({ routing: { decision: null }, message: { language: "uk" } }) === "human_review");

// ---------- 3. scorer against synthetic results with known answers ----------
const thresholds = JSON.parse(fs.readFileSync(path.join(root, "eval", "thresholds.json"), "utf8"));

// build a PERFECT result: pipeline output matches every expectation
function perfectLead(g) {
  const e = g.expected;
  const discarded = e.routing_decision === "discard";
  return {
    qualification: { is_lead: e.is_lead, intent: e.intent, urgency: e.urgency ?? "low", product_interest: [], confidence: 0.95 },
    message: { ...g.message, language: e.language },
    draft: discarded
      ? { reply_text: "", send_confidence: 0, guardrail_flags: [] }
      : { reply_text: "ok", send_confidence: e.routing_decision === "auto_send" ? 0.95 : 0.6, guardrail_flags: [] },
    routing: { decision: discarded ? "discard" : null, decided_by: discarded ? "gate" : null, resolved_at: null },
  };
}
const perfect = golden.map((g) => ({ golden: g, lead: perfectLead(g) }));
let s = scoreResults(perfect, thresholds, 0.9);
check("perfect run -> all metrics 100%/0%, GREEN", s.green && s.metrics.intent_accuracy.value === 1 && s.metrics.routing_agreement.value === 1 && s.metrics.guardrail_violation_rate.value === 0);
check("urgency denominator excludes spam", s.metrics.urgency_accuracy.n === golden.filter((g) => g.expected.urgency !== null).length, `n=${s.metrics.urgency_accuracy.n}`);
check("guardrail denominator excludes discards", s.metrics.guardrail_violation_rate.n === golden.filter((g) => g.expected.routing_decision !== "discard").length);

// corrupt 20% of intents -> intent accuracy 0.8 < 0.85 -> RED
const corrupted = perfect.map((r, i) => {
  if (i % 5 !== 0) return r;
  const lead = JSON.parse(JSON.stringify(r.lead));
  lead.qualification.intent = r.golden.expected.intent === "purchase" ? "other" : "purchase";
  return { golden: r.golden, lead };
});
s = scoreResults(corrupted, thresholds, 0.9);
check("20% intent corruption -> 80.0%, RED verdict", !s.green && Math.abs(s.metrics.intent_accuracy.value - 0.8) < 1e-9, s.metrics.intent_accuracy.value.toFixed(3));
check("confusion matrix records the corruption", s.confusion.purchase.other > 0);

// pipeline errors count as misses everywhere
const withErrors = perfect.map((r, i) => (i < 5 ? { golden: r.golden, error: "HTTP 500" } : r));
s = scoreResults(withErrors, thresholds, 0.9);
check("5 errors -> intent 45/50, errors surfaced", s.errors === 5 && Math.abs(s.metrics.intent_accuracy.value - 0.9) < 1e-9);
check("errors land in confusion ERROR column", Object.values(s.confusion).reduce((a, row) => a + row.ERROR, 0) === 5);

// guardrail violations -> rate + forced human_review agreement effects
const flagged = perfect.map((r, i) => {
  if (r.golden.expected.routing_decision !== "auto_send" || i > 20) return r;
  const lead = JSON.parse(JSON.stringify(r.lead));
  lead.draft.guardrail_flags = ["discount_promise"];
  lead.draft.send_confidence = 0;
  return { golden: r.golden, lead };
});
s = scoreResults(flagged, thresholds, 0.9);
check("flags raise violation rate above 5% cap -> RED", !s.metrics.guardrail_violation_rate.pass);
check("flagged auto_send expectations become routing misses", s.metrics.routing_agreement.value < 1);

// threshold sensitivity: at gate 0.99, auto_send expectations (conf .95) miss
s = scoreResults(perfect, thresholds, 0.99);
check("gate threshold change re-scores routing (0.99 -> misses)", s.metrics.routing_agreement.value < 1);

// ---------- 4. harness workflow structure ----------
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "90-eval-harness.json"), "utf8"));
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) structOk = false;
  for (const branch of conns.main) for (const c of branch || []) if (!nodeNames.has(c.node)) structOk = false;
}
check("harness: connections valid", structOk);
const execNodes = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow");
check("harness: qualifier + drafter execute nodes present", execNodes.length === 2 && execNodes.every((n) => n.parameters.options.waitForSubWorkflow === true));

// harness Verify & Build Lead behaves like 01 (signed -> lead, tampered -> not ok)
const crypto = require("crypto");
const jsCode = wf.nodes.find((n) => n.name === "Verify & Build Lead").parameters.jsCode;
const SECRET = "test-secret-eval";
function runVerify(rawBody, sig) {
  const sandbox = {
    $json: { raw_body: rawBody, computed_signature: crypto.createHmac("sha256", SECRET).update(rawBody, "utf8").digest("hex") },
    $env: {},
    $: () => ({ first: () => ({ json: { headers: { "x-leadflow-signature": sig } } }) }),
  };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}
const payload = JSON.stringify({ golden_id: "gs-001", channel: "webhook", contact: { email: "A@B.com", name: "T" }, message: { subject: "s", body: "b" }, enrichment: null });
const goodSig = "sha256=" + crypto.createHmac("sha256", SECRET).update(payload, "utf8").digest("hex");
let lead = runVerify(payload, goodSig);
check("harness: signed payload -> schema-shaped lead with eval raw_ref", lead.ok === true && lead.source.raw_ref === "eval:gs-001" && lead.contact.email === "a@b.com" && lead.message.language === "unknown");
check("harness: null enrichment fixture -> zero object", lead.enrichment.is_customer === false);
check("harness: tampered signature rejected", runVerify(payload, goodSig.slice(0, -3) + "abc").ok === false);

console.log(pass ? "\nM5 simulation: GREEN" : "\nM5 simulation: RED");
process.exit(pass ? 0 : 1);
