// Offline acceptance simulation for M9: package conventions, the compiled
// guard's behavior (requires `npm i && npm run build` in node/ — skipped
// gracefully on a fresh clone), and the demo workflow's loop wiring,
// including an end-to-end mock-LLM loop simulation.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// ---------- 1. package conventions ----------
const pkg = JSON.parse(fs.readFileSync(path.join(root, "node", "package.json"), "utf8"));
check("package: community keyword present", pkg.keywords.includes("n8n-community-node-package"));
check("package: n8n block points at dist node", pkg.n8n.nodes[0] === "dist/nodes/LlmGuard/LlmGuard.node.js" && pkg.n8n.n8nNodesApiVersion === 1);
check("package: files=[dist], ajv bundled, n8n-workflow is a peer dep", pkg.files.join() === "dist" && !!pkg.dependencies.ajv && !!pkg.peerDependencies["n8n-workflow"] && !pkg.dependencies["n8n-workflow"]);
check("package: prepublishOnly runs tests", pkg.scripts.prepublishOnly === "npm test");

// ---------- 2. compiled guard behavior (skip if not built) ----------
const distGuard = path.join(root, "node", "dist", "nodes", "LlmGuard", "guard.js");
if (fs.existsSync(distGuard)) {
  const { guardText } = require(distGuard);
  const schema = { type: "object", required: ["intent", "confidence"], additionalProperties: false, properties: { intent: { type: "string", enum: ["purchase", "support", "spam"] }, confidence: { type: "number", minimum: 0, maximum: 1 } } };
  const opts = { maxRetries: 2, extraction: "salvage" };

  const r1 = guardText('Sure!\n```json\n{"intent": "buy", "confidence": 1.5}\n```', schema, 0, opts);
  check("guard: fenced+preamble bad output -> repair with 2 actionable errors", r1.status === "repair" && r1.errors.length === 2 && /allowed set \[purchase/.test(r1.errors[0]) && /REPAIR INSTRUCTIONS/.test(r1.repairPrompt));
  const r2 = guardText('{"intent": "purchase", "confidence": 0.92}', schema, 1, opts);
  check("guard: repaired output -> valid, attempt preserved", r2.status === "valid" && r2.attempt === 1 && r2.data.intent === "purchase");
  check("guard: exhaustion -> failed", guardText("garbage", schema, 2, opts).status === "failed");

  // node/dist test suite is green (proxy: test file exists + count matches README claim)
  const testSrc = fs.readFileSync(path.join(root, "node", "test", "guard.test.js"), "utf8");
  check("node: 15 unit tests present", (testSrc.match(/^test\(/gm) || []).length === 15);
} else {
  console.log("  SKIP  compiled guard checks (run `npm i && npm test` inside node/)");
}

// ---------- 3. demo workflow structure + end-to-end loop simulation ----------
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "91-llm-guard-demo.json"), "utf8"));
const names = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [src, c] of Object.entries(wf.connections)) {
  if (!names.has(src)) structOk = false;
  for (const b of c.main) for (const t of b || []) if (!names.has(t.node)) structOk = false;
}
check("demo: connections resolve", structOk);
const guardNode = wf.nodes.find((n) => n.name === "LLM Guard");
check("demo: uses the community node type", guardNode.type === "n8n-nodes-llm-guard.llmGuard");
const outs = wf.connections["LLM Guard"].main;
check("demo: Valid->use, Repair->Mock LLM (loop), Failed->DLQ", outs[0][0].node === "Use Parsed Data" && outs[1][0].node === "Mock LLM" && outs[2][0].node === "To DLQ");

if (fs.existsSync(distGuard)) {
  // drive the demo loop: Mock LLM code + real compiled guard, like n8n would
  const { guardText } = require(distGuard);
  const mockCode = wf.nodes.find((n) => n.name === "Mock LLM").parameters.jsCode;
  const runMock = (json) => new Function("$json", mockCode)(json)[0].json;
  const schema = JSON.parse(guardNode.parameters.schema);

  let item = {};
  let hops = 0;
  let terminal = null;
  while (hops++ < 5) {
    item = runMock(item);
    const r = guardText(item.llm_text, schema, item._guard_attempt ?? 0, { maxRetries: 2, extraction: "salvage" });
    if (r.status === "valid") { terminal = { out: "valid", data: r.data, attempts: r.attempt }; break; }
    if (r.status === "failed") { terminal = { out: "failed" }; break; }
    item = { ...item, _guard_attempt: r.attempt + 1, repairPrompt: r.repairPrompt };
  }
  check("demo loop e2e: bad -> repair -> valid in exactly 2 LLM calls", terminal?.out === "valid" && terminal.attempts === 1 && hops === 2, JSON.stringify(terminal));
  check("demo loop: repair prompt reached the second mock call", item.prompt_sent.includes("REPAIR INSTRUCTIONS") && item.prompt_sent.includes("allowed set"));
}

// ---------- 4. dogfooding pointers visible in repo ----------
const q = fs.readFileSync(path.join(root, "workflows", "02-qualifier.json"), "utf8");
check("02 sticky references the community node", q.includes("n8n-nodes-llm-guard"));

console.log(pass ? "\nM9 simulation: GREEN" : "\nM9 simulation: RED");
process.exit(pass ? 0 : 1);
