// Offline acceptance simulation for M7: the DLQ classification matrix,
// snapshot extraction from execution data, the silent-loss guard, verified
// stub replacement across 01/02/04, router retries, and replay payloads.
const fs = require("fs");
const path = require("path");
const { parseCsv, buildReplayPayload } = require("./replay-dlq");

const root = path.join(__dirname, "..");
let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

const load = (f) => JSON.parse(fs.readFileSync(path.join(root, "workflows", f), "utf8"));
const codeOf = (wf, name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;
function runNode(jsCode, json, refs = {}, env = {}) {
  const sandbox = { $json: json, $env: env, $: (name) => ({ first: () => ({ json: refs[name] }) }) };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

// ---------- 1. stub replacement verified across callers ----------
for (const [file, stubs] of [
  ["01-intake.json", ["DLQ Handoff (payload)", "DLQ Handoff (contract)"]],
  ["02-qualifier.json", ["DLQ Handoff"]],
  ["04-drafter.json", ["DLQ Handoff"]],
]) {
  const wf = load(file);
  const ok = stubs.every((s) => {
    const n = wf.nodes.find((x) => x.name === s);
    return n && n.type === "n8n-nodes-base.executeWorkflow" && n.parameters.workflowId.cachedResultName === "LeadFlow · 07 DLQ Handoff";
  });
  const noStubsLeft = !wf.nodes.some((n) => n.name.includes("M7 stub"));
  check(`${file}: stubs -> Execute Workflow, none left`, ok && noStubsLeft);
  // connections still resolve
  const names = new Set(wf.nodes.map((n) => n.name));
  let connOk = true;
  for (const [src, c] of Object.entries(wf.connections)) {
    if (!names.has(src)) connOk = false;
    for (const b of c.main) for (const t of b || []) if (!names.has(t.node)) connOk = false;
  }
  check(`${file}: connections resolve post-patch`, connOk);
}
const router = load("05-router.json");
check("05-router: Telegram + Gmail have retryOnFail ×3",
  ["Send Review Card", "Send Reply"].every((n) => {
    const x = router.nodes.find((y) => y.name === n);
    return x.retryOnFail === true && x.maxTries === 3;
  }));

// ---------- 2. DLQ classification matrix ----------
const dlq = load("07-dlq-handoff.json");
const buildRow = codeOf(dlq, "Build DLQ Row");
const baseLead = JSON.parse(fs.readFileSync(path.join(root, "schema", "samples", "01-fresh-intake-gmail.json"), "utf8"));

// A: error handler shape
let out = runNode(buildRow, { dlq_agent: "LeadFlow · 03 Enrichment", dlq_node: "Call Shopify", dlq_error: "ECONNREFUSED", dlq_execution_url: "http://localhost:5678/execution/123", lead: baseLead });
check("A workflow_error: agent/node/url carried, snapshot present, replayable", out._row.agent.includes("03") && out._row.reason === "workflow_error" && out._row.execution_url.startsWith("http") && out._row.replayable === true && out._row.lead_id === baseLead.lead_id);

// B: payload rejected pre-lead
out = runNode(buildRow, { ok: false, http_status: 400, reason: "malformed_json", raw_sample: '{"broken":' });
check("B payload reject: no snapshot, not replayable, raw sample in error", out._row.lead_id === "n/a" && out._row.replayable === false && out._row.snapshot === "" && out._row.error.includes('{"broken":') && out._row.agent === "01-intake");

// C: contract-invalid
out = runNode(buildRow, { ...baseLead, _contract_ok: false, _contract_errors: ["lead_id", "message.body"] });
check("C contract_invalid: meta stripped from snapshot, errors joined", out._row.reason === "contract_invalid" && out._row.error === "lead_id; message.body" && !out._row.snapshot.includes("_contract"));

// D vs E: repair exhaustion disambiguated by qualification state
out = runNode(buildRow, { ...baseLead, _valid: false, _errors: ["invalid JSON: x"], _raw: "garbage", _qual_attempt: 2 });
check("D qualifier exhaustion (intent null)", out._row.agent === "02-qualifier" && out._row.reason === "llm_repair_exhausted");
const drafted = { ...baseLead, qualification: { is_lead: true, intent: "purchase", urgency: "med", product_interest: [], confidence: 0.9 } };
out = runNode(buildRow, { ...drafted, _valid: false, _errors: ["reply_text must be a non-empty string"], _raw: "{}", _draft_attempt: 2 });
check("E drafter exhaustion (intent filled)", out._row.agent === "04-drafter");
check("alert text markdown-safe, underscores humanized", !/[*_`\[\]]/.test(out._alert_text));

// unclassified + snapshot truncation
out = runNode(buildRow, { totally: "unknown shape" });
check("unclassified shape still produces a row", out._row.reason === "unclassified");
const huge = { ...baseLead, message: { ...baseLead.message, body: "x".repeat(60000) } };
out = runNode(buildRow, { dlq_agent: "w", dlq_node: "n", dlq_error: "e", lead: huge });
check("snapshot truncated at 45k for Sheets cell limit", out._row.snapshot.length <= 45011 && out._row.snapshot.endsWith("…TRUNCATED"));

// ---------- 3. silent-loss guard ----------
const verify = codeOf(dlq, "Verify Logged");
const rowRef = { "Build DLQ Row": { _row: { lead_id: "abc" } } };
out = runNode(verify, { message_id: 42 }, { ...rowRef, "Append DLQ Row": { error: { message: "sheets down" } } });
check("sheets down, telegram ok -> completes with flags", out.logged === true && out.sheets_ok === false && out.telegram_ok === true);
let threw = false;
try { runNode(verify, { error: { message: "tg down" } }, { ...rowRef, "Append DLQ Row": { error: { message: "sheets down" } } }); }
catch (e) { threw = /TOTAL FAILURE/.test(e.message); }
check("BOTH down -> throws (visible failure, never silent)", threw);
const ehExec = load("00-error-handler.json").nodes.find((n) => n.name === "Execute DLQ Handoff");
check("00: DLQ call continue-on-error (loop bound)", ehExec.onError === "continueRegularOutput");

// ---------- 4. snapshot extraction from execution API data ----------
const extract = codeOf(load("00-error-handler.json"), "Extract Lead Snapshot");
const trigger = { workflow: { name: "LeadFlow · 02 Qualifier" }, execution: { id: "99", lastNodeExecuted: "Call LLM", error: { message: "timeout of 60000ms exceeded" }, url: "http://x/execution/99" } };
const execData = { data: { resultData: { runData: {
  "Build Prompt": [{ startTime: 100, data: { main: [[{ json: { ...baseLead, _system: "s", _user: "u", _qual_attempt: 1 } }]] } }],
  "Some Other Node": [{ startTime: 50, data: { main: [[{ json: { unrelated: true } }]] } }],
} } } };
out = runNode(extract, execData, { "Error Trigger": trigger });
check("snapshot: freshest lead found, meta stripped", out.lead?.lead_id === baseLead.lead_id && !("_system" in out.lead) && out.dlq_agent.includes("02") && out.dlq_error.includes("timeout"));
out = runNode(extract, { error: { message: "401 unauthorized" } }, { "Error Trigger": trigger });
check("API fetch failed -> null snapshot, context intact", out.lead === null && out.dlq_node === "Call LLM");

// ---------- 5. replay ----------
const snap = JSON.stringify(baseLead);
const payload = buildReplayPayload(snap);
check("replay payload from snapshot (email/subject/body)", payload.email === baseLead.contact.email && payload.body === baseLead.message.body);
threw = false;
try { buildReplayPayload(JSON.stringify({ contact: {} })); } catch (e) { threw = /not replayable/.test(e.message); }
check("replay refuses bodiless snapshot", threw);
const csv = 'ts,lead_id,agent,reason,replayable,snapshot\n"2026-07-03","abc","02-qualifier","llm_repair_exhausted","true","{""a"":1,\nmultiline}"';
const parsed = parseCsv(csv);
check("CSV parser: quoted multiline snapshot survives", parsed.length === 2 && parsed[1][5].includes("multiline"));

console.log(pass ? "\nM7 simulation: GREEN" : "\nM7 simulation: RED");
process.exit(pass ? 0 : 1);
