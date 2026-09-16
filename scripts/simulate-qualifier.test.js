// Offline acceptance simulation for M2. Extracts the actual jsCode from
// 02-qualifier.json and runs the full repair loop against mocked LLM
// responses — including ajv validation of the merged lead against the
// canonical schema. No n8n, no API key needed.
const fs = require("fs");
const path = require("path");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const root = path.join(__dirname, "..");
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "02-qualifier.json"), "utf8"));

// --- structural check ---
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) { console.error(`BAD SOURCE: ${from}`); structOk = false; }
  for (const branch of conns.main) for (const c of branch || []) {
    if (!nodeNames.has(c.node)) { console.error(`BAD TARGET: ${from} -> ${c.node}`); structOk = false; }
  }
}
console.log(structOk ? "connections: all node refs valid" : "connections: BROKEN");

const code = (name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;
const buildCode = code("Build Prompt");
const validateCode = code("Validate LLM Output");
const mergeCode = code("Merge Qualification");
const incrementCode = code("Increment Attempt");
const discardCode = code("Mark Discard");

function runNode(jsCode, json, refs = {}) {
  const sandbox = {
    $json: json,
    $env: {},
    $: (name) => ({ first: () => ({ json: refs[name] }) }),
  };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

// base lead: fresh intake sample from the repo
const baseLead = JSON.parse(fs.readFileSync(path.join(root, "schema", "samples", "01-fresh-intake-gmail.json"), "utf8"));

const GOOD = JSON.stringify({
  is_lead: true, intent: "purchase", urgency: "med",
  product_interest: ["Jordan 4 Thunder EU43"], confidence: 0.92, language: "uk",
});

const llmResp = (text) => ({ content: [{ type: "text", text }] });

let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// --- 1. clean JSON response ---
let built = runNode(buildCode, baseLead);
check("prompt carries subject+body", built._user.includes("Jordan 4") && built._user.includes("Наявність"));
let v = runNode(validateCode, llmResp(GOOD), { "Build Prompt": built });
check("clean JSON -> valid", v._valid === true && v._qualification.intent === "purchase");

// --- 2. fenced response ---
v = runNode(validateCode, llmResp("```json\n" + GOOD + "\n```"), { "Build Prompt": built });
check("fenced JSON -> valid", v._valid === true);

// --- 3. preamble + JSON ---
v = runNode(validateCode, llmResp("Here is the analysis:\n" + GOOD), { "Build Prompt": built });
check("preamble + JSON -> salvaged", v._valid === true);

// --- 4. validation matrix ---
const bad = (patch) => llmResp(JSON.stringify({ ...JSON.parse(GOOD), ...patch }));
const cases = [
  ["truncated JSON", llmResp(GOOD.slice(0, 40)), /invalid JSON|no JSON/],
  ["bad intent enum", bad({ intent: "buy" }), /intent "buy" not in/],
  ["bad urgency enum", bad({ urgency: "urgent" }), /urgency "urgent" not in/],
  ["confidence out of range", bad({ confidence: 1.5 }), /confidence must be/],
  ["bad language", bad({ language: "de" }), /language "de" not in/],
  ["string is_lead", bad({ is_lead: "yes" }), /is_lead must be a boolean/],
  ["spam with is_lead true", bad({ intent: "spam", is_lead: true }), /spam requires is_lead=false/],
];
for (const [name, resp, re] of cases) {
  const out = runNode(validateCode, resp, { "Build Prompt": built });
  check(name + " -> actionable error", out._valid === false && out._errors.some((e) => re.test(e)), out._errors?.join("; "));
}

// --- 5. lenient coercion: product_interest string -> array ---
v = runNode(validateCode, bad({ product_interest: "Jordan 4" }), { "Build Prompt": built });
check("product_interest string coerced", v._valid === true && Array.isArray(v._qualification.product_interest));

// --- 6. full repair loop: bad -> feedback -> good (1 retry) ---
built = runNode(buildCode, baseLead);
let out = runNode(validateCode, bad({ intent: "buy" }), { "Build Prompt": built });
check("loop iter0 invalid", out._valid === false && out._qual_attempt === 0);
let next = runNode(incrementCode, out);
check("attempt incremented + feedback packed", next._qual_attempt === 1 && next._feedback.errors.length > 0 && next._feedback.previous_raw.includes("buy"));
built = runNode(buildCode, next);
check("retry prompt injects repair block", built._user.includes("REPAIR INSTRUCTIONS") && built._user.includes('intent "buy" not in'));
out = runNode(validateCode, llmResp(GOOD), { "Build Prompt": built });
check("loop iter1 valid, attempt preserved", out._valid === true && out._qual_attempt === 1);

// --- 7. merge: schema-valid + namespace discipline ---
const merged = runNode(mergeCode, out);
const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = JSON.parse(fs.readFileSync(path.join(root, "schema", "lead.schema.json"), "utf8"));
const validate = ajv.compile(schema);
check("merged lead is schema-valid (ajv)", validate(merged), JSON.stringify(validate.errors?.slice(0, 2) ?? []));
check("language written to message.language", merged.message.language === "uk");
check("retries incremented into pipeline", merged.pipeline.retries === baseLead.pipeline.retries + 1);
const untouched = ["lead_id", "received_at", "source", "contact", "enrichment", "draft", "routing"];
check("untouched namespaces intact", untouched.every((k) => JSON.stringify(merged[k]) === JSON.stringify(baseLead[k])));
check("no meta keys leak into merged lead", !Object.keys(merged).some((k) => k.startsWith("_")));

// --- 8. DLQ exhaustion: attempts 0,1,2 all fail -> 2 < 2 is false ---
const RETRY_LIMIT = 2; // mirrors the "Retries Left?" IF condition (_qual_attempt < 2)
let attempt = { ...baseLead };
let calls = 0;
let dlq = false;
for (;;) {
  const b = runNode(buildCode, attempt);
  calls++;
  const o = runNode(validateCode, llmResp("not json at all"), { "Build Prompt": b });
  if (o._valid) break;
  if (o._qual_attempt < RETRY_LIMIT) { attempt = runNode(incrementCode, o); } else { dlq = true; break; }
}
check("exhaustion -> DLQ after exactly 3 LLM calls (2 retries)", dlq && calls === 3, `calls=${calls}`);

// --- 9. spam short-circuit ---
built = runNode(buildCode, baseLead);
out = runNode(validateCode, bad({ intent: "spam", is_lead: false }), { "Build Prompt": built });
const spamMerged = runNode(mergeCode, out);
const discarded = runNode(discardCode, spamMerged);
check("spam -> routing.decision=discard by gate", discarded.routing.decision === "discard" && discarded.routing.decided_by === "gate" && !!discarded.routing.resolved_at);
check("discarded lead still schema-valid (ajv)", validate(discarded), JSON.stringify(validate.errors?.slice(0, 2) ?? []));

console.log(pass && structOk ? "\nM2 simulation: GREEN" : "\nM2 simulation: RED");
process.exit(pass && structOk ? 0 : 1);
