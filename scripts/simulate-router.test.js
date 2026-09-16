// Offline acceptance simulation for M6. The centerpiece: MACHINE-CHECKED
// parity between the Router's embedded gate and eval/gate.js across a grid
// of leads — the "keep in sync" comment is enforced, not hoped for.
const fs = require("fs");
const path = require("path");
const os = require("os");
const cp = require("child_process");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");
const { gate } = require("../eval/gate");

const root = path.join(__dirname, "..");
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "05-router.json"), "utf8"));

let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// --- structural check + resilience wiring ---
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) structOk = false;
  for (const branch of conns.main) for (const c of branch || []) if (!nodeNames.has(c.node)) structOk = false;
}
check("connections: all node refs valid", structOk);
const gmailErr = wf.connections["Send Reply"].main[1]?.[0]?.node;
check("Gmail failure falls back to review path", gmailErr === "Prep Review Card", String(gmailErr));
const sheets = wf.nodes.find((n) => n.name === "Append Log Row");
check("Sheets append is non-blocking", sheets.onError === "continueRegularOutput");

const code = (name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;
function runNode(jsCode, json, refs = {}, env = {}) {
  const sandbox = { $json: json, $env: env, $: (name) => ({ first: () => ({ json: refs[name] }) }) };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = JSON.parse(fs.readFileSync(path.join(root, "schema", "lead.schema.json"), "utf8"));
const validate = ajv.compile(schema);

// drafted lead fixture
function mkLead(over = {}) {
  const base = JSON.parse(fs.readFileSync(path.join(root, "schema", "samples", "01-fresh-intake-gmail.json"), "utf8"));
  base.message.language = "uk";
  base.qualification = { is_lead: true, intent: "purchase", urgency: "med", product_interest: ["Jordan 4"], confidence: 0.92 };
  base.draft = { reply_text: "Дякуємо! Перевіримо наявність і повернемось.", send_confidence: 0.95, guardrail_flags: [] };
  return { ...base, ...over };
}

// --- 1. GATE PARITY: router's embedded gate vs eval/gate.js over a grid ---
const applyGateCode = code("Apply Gate");
const grid = [];
for (const decision of [null, "discard"])
  for (const lang of ["uk", "unknown"])
    for (const flags of [[], ["discount_promise"]])
      for (const conf of [0.5, 0.89, 0.9, 0.95])
        grid.push(mkLead({
          routing: { decision, decided_by: decision ? "gate" : null, resolved_at: decision ? "2026-07-03T00:00:00Z" : null },
          message: { subject: "s", body: "b", language: lang },
          draft: { reply_text: "x", send_confidence: conf, guardrail_flags: flags },
        }));
let parityOk = true;
for (const lead of grid) {
  const routerOut = runNode(applyGateCode, lead, {}, { AUTO_SEND_CONFIDENCE_THRESHOLD: "0.9", AUTO_SEND_ENABLED: "true" });
  const evalOut = gate(lead, 0.9);
  if (routerOut._gate_decision !== evalOut) {
    parityOk = false;
    console.error(`    parity break: router=${routerOut._gate_decision} eval=${evalOut} (lang=${lead.message.language}, conf=${lead.draft.send_confidence}, flags=${lead.draft.guardrail_flags.length}, routing=${lead.routing.decision})`);
  }
}
check(`gate parity: router == eval/gate.js over ${grid.length}-lead grid`, parityOk);

// --- 2. kill switch semantics ---
let out = runNode(applyGateCode, mkLead(), {}, { AUTO_SEND_ENABLED: "false", AUTO_SEND_CONFIDENCE_THRESHOLD: "0.9" });
check("shadow mode: gate says auto_send, path is review", out._gate_decision === "auto_send" && out._path === "review");
out = runNode(applyGateCode, mkLead(), {}, { AUTO_SEND_ENABLED: "true", AUTO_SEND_CONFIDENCE_THRESHOLD: "0.9" });
check("kill switch on: auto_send flows to auto path", out._path === "auto");
out = runNode(applyGateCode, mkLead(), {}, {});
check("env unset defaults to shadow mode", out._path === "review");
const spam = mkLead({ routing: { decision: "discard", decided_by: "gate", resolved_at: "2026-07-03T00:00:00Z" } });
out = runNode(applyGateCode, spam, {}, { AUTO_SEND_ENABLED: "false" });
check("discard sticks regardless of kill switch", out._path === "discard");

// --- 3. review round-trip: card prep, sanitization, outcomes ---
const gated = runNode(applyGateCode, mkLead({ draft: { reply_text: "Дякуємо *за* [звернення]!", send_confidence: 0.7, guardrail_flags: [] } }), {}, {});
const prep = runNode(code("Prep Review Card"), gated, {}, {});
check("card: markdown chars stripped from user content", !/[*_\[\]`]/.test(prep._tg_text));
check("card: shows gate decision + confidence + customer line", prep._tg_text.includes("Gate: human review") && prep._tg_text.includes("conf 0.7") && prep._tg_text.includes("Клієнт:"));

const recordCode = code("Record Outcome");
for (const [q, expected] of [[{ outcome: "approved" }, "approved"], [{ outcome: "edited" }, "edited"], [{ outcome: "rejected" }, "rejected"], [{}, "expired"], [{ outcome: "hacky" }, "expired"]]) {
  const rec = runNode(recordCode, { query: q }, { "Prep Review Card": prep });
  const ok = rec._human_outcome === expected && rec.routing.decision === "human_review" && rec.routing.decided_by === "human" && !!rec.routing.resolved_at;
  check(`outcome '${q.outcome ?? "(none)"}' -> ${expected}, routing marked by human`, ok);
}

// --- 4. auto + discard marks ---
const autoGated = runNode(applyGateCode, mkLead(), {}, { AUTO_SEND_ENABLED: "true" });
const marked = runNode(code("Mark Auto-Sent"), { gmail: "response" }, { "Apply Gate": autoGated });
check("auto-sent: routing auto_send/gate, duration stamped", marked.routing.decision === "auto_send" && marked.routing.decided_by === "gate" && marked.pipeline.duration_ms >= 0 && marked._human_outcome === "auto_sent");
const discMarked = runNode(code("Mark Discarded"), runNode(applyGateCode, spam, {}, {}));
check("discard: outcome 'discarded', duration stamped", discMarked._human_outcome === "discarded" && discMarked.pipeline.duration_ms >= 0);

// --- 5. logging chain: flat row, restore, schema-valid, no meta leak ---
const rec = runNode(recordCode, { query: { outcome: "edited" } }, { "Prep Review Card": prep });
const fin = runNode(code("Finalize & Prep Row"), rec);
const row = fin._row;
check("row: flat, all 12 columns, flags joined", Object.keys(row).length === 12 && row.outcome === "edited" && row.gate_decision === "human_review" && typeof row.guardrail_flags === "string");
const restored = runNode(code("Restore Lead"), { sheets: "response" }, { "Finalize & Prep Row": fin });
check("restored lead schema-valid (ajv)", validate(restored), JSON.stringify(validate.errors?.slice(0, 2) ?? []));
check("no meta keys leak", !Object.keys(restored).some((k) => k.startsWith("_")));

// resume URL buttons present in the Telegram node
const tg = wf.nodes.find((n) => n.name === "Send Review Card");
const btns = tg.parameters.inlineKeyboard.rows[0].row.buttons;
check("Telegram: 3 resume-URL buttons (approved/edited/rejected)", btns.length === 3 && ["approved", "edited", "rejected"].every((o) => btns.some((b) => b.additionalFields.url.includes("outcome=" + o)) ) && btns.every((b) => b.additionalFields.url.includes("$execution.resumeUrl")));

// --- 6. shadow analyzer: synthetic CSV with a known answer ---
// conf 0.95+: 19/20 approved (95%); 0.90-0.95: 14/20 (70%); below: junk.
// cumulative at 0.95 = 95% -> recommend 0.95; at 0.90 = 82.5% -> not 0.90.
const lines = ["ts,lead_id,channel,language,intent,urgency,qual_confidence,send_confidence,guardrail_flags,gate_decision,outcome,duration_ms"];
let n = 0;
const push = (conf, outcome, flags = "") => lines.push(`2026-07-01T00:00:00Z,id-${n++},gmail,uk,purchase,med,0.9,${conf},${flags},human_review,${outcome},1000`);
for (let i = 0; i < 19; i++) push(0.96, "approved");
push(0.97, "edited");
for (let i = 0; i < 14; i++) push(0.92, "approved");
for (let i = 0; i < 6; i++) push(0.91, "rejected");
for (let i = 0; i < 10; i++) push(0.6, "rejected");
push(0.99, "approved", "discount_promise"); // flagged -> must be excluded
const tmp = path.join(os.tmpdir(), "shadow-test.csv");
fs.writeFileSync(tmp, lines.join("\n"));
const outAn = cp.execSync(`node ${path.join(root, "scripts", "analyze-shadow.js")} ${tmp} --agreement 0.95 --support 10`).toString();
check("analyzer: recommends 0.95, not 0.90", outAn.includes("AUTO_SEND_CONFIDENCE_THRESHOLD=0.95"), outAn.split("\n").find((l) => l.includes("RECOMMENDATION")) ?? "no recommendation");
check("analyzer: flagged rows excluded from math", outAn.includes("rows analyzed: 50"));
const outNone = cp.execSync(`node ${path.join(root, "scripts", "analyze-shadow.js")} ${tmp} --agreement 0.99 --support 10`).toString();
check("analyzer: impossible target -> honest 'keep collecting'", outNone.includes("NO THRESHOLD QUALIFIES"));

console.log(pass ? "\nM6 simulation: GREEN" : "\nM6 simulation: RED");
process.exit(pass ? 0 : 1);
