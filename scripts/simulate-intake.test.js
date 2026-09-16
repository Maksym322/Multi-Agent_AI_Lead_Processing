// Offline acceptance simulation for M1 (not shipped in the zip's repo root docs;
// lives in scripts/ as a dev aid). Extracts the Verify & Parse jsCode from
// 01-intake.json and runs it in a mocked n8n sandbox against payloads signed
// exactly like scripts/send-test-webhook.js signs them.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const wf = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "workflows", "01-intake.json"), "utf8"));

// --- structural check: every connection references an existing node ---
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) { console.error(`BAD SOURCE: ${from}`); structOk = false; }
  for (const branch of conns.main) for (const c of branch || []) {
    if (!nodeNames.has(c.node)) { console.error(`BAD TARGET: ${from} -> ${c.node}`); structOk = false; }
  }
}
console.log(structOk ? "connections: all node refs valid" : "connections: BROKEN");

// --- behavioral check of Verify & Parse ---
const jsCode = wf.nodes.find((n) => n.name === "Verify & Parse").parameters.jsCode;
const SECRET = "test-secret-123";

function runVerify(rawBody, headers, env = {}, staticData = {}) {
  const item = {
    raw_body: rawBody,
    computed_signature: crypto.createHmac("sha256", SECRET).update(rawBody, "utf8").digest("hex"),
    payload_hash: crypto.createHash("sha256").update(rawBody, "utf8").digest("hex"),
  };
  const sandbox = {
    $json: item,
    $env: { WEBHOOK_MAX_PAYLOAD_KB: "64", WEBHOOK_RATE_LIMIT_PER_MIN: "60", ...env },
    $getWorkflowStaticData: () => staticData,
    $: (name) => ({ first: () => ({ json: { headers } }) }),
  };
  const fn = new Function(...Object.keys(sandbox), jsCode);
  return fn(...Object.values(sandbox))[0].json;
}

const sign = (b) => "sha256=" + crypto.createHmac("sha256", SECRET).update(b, "utf8").digest("hex");
const validBody = JSON.stringify({ email: "a@b.com", name: "A", subject: "s", body: "hi" });

const cases = [
  ["valid signed lead", runVerify(validBody, { "x-leadflow-signature": sign(validBody) }), 202],
  ["bare-hex signature", runVerify(validBody, { "x-leadflow-signature": sign(validBody).slice(7) }), 202],
  ["tampered signature", runVerify(validBody, { "x-leadflow-signature": sign(validBody).slice(0, -4) + "0000" }), 401],
  ["unsigned", runVerify(validBody, {}), 401],
  ["signed malformed JSON", runVerify('{"email": "x@x.com", "body": ', { "x-leadflow-signature": sign('{"email": "x@x.com", "body": ') }), 400],
  ["signed, empty body field", runVerify(JSON.stringify({ body: "  " }), { "x-leadflow-signature": sign(JSON.stringify({ body: "  " })) }), 400],
  ["signed oversize", (() => { const b = JSON.stringify({ body: "x".repeat(70 * 1024) }); return runVerify(b, { "x-leadflow-signature": sign(b) }); })(), 400],
  ["rate limited", (() => { const h = { "x-leadflow-signature": sign(validBody) }; const sd = {}; let last; for (let i = 0; i < 3; i++) last = runVerify(validBody, h, { WEBHOOK_RATE_LIMIT_PER_MIN: "2" }, sd); return last; })(), 429],
];

let pass = true;
for (const [name, out, expected] of cases) {
  const ok = out.http_status === expected;
  if (!ok) pass = false;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name} -> ${out.http_status} (${out.reason ?? "ok"})${ok ? "" : ` expected ${expected}`}`);
}

// contract: successful path emits the normalizer contract fields
const good = cases[0][1];
const fields = ["channel", "raw_ref", "email", "name", "subject", "body"];
const missing = fields.filter((f) => !(f in good));
if (missing.length) { pass = false; console.error(`  FAIL  success output missing: ${missing}`); }
else console.log(`  PASS  success output carries normalizer contract (${fields.join(", ")})`);

console.log(pass && structOk ? "\nM1 simulation: GREEN" : "\nM1 simulation: RED");
process.exit(pass && structOk ? 0 : 1);
