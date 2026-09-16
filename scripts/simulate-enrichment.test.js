// Offline acceptance simulation for M3. Extracts jsCode from
// 03-enrichment.json and drives the lookup + backoff loop against mocked
// Shopify GraphQL responses, with ajv validation of every terminal lead.
const fs = require("fs");
const path = require("path");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const root = path.join(__dirname, "..");
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "03-enrichment.json"), "utf8"));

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
const buildCode = code("Build Shopify Query");
const parseCode = code("Parse Shopify Response");
const mergeCode = code("Merge Enrichment");
const noteCode = code("Note Failure");
const degradeCode = code("Degrade Enrichment");
const skipCode = code("Skip Lookup (no email)");

function runNode(jsCode, json, refs = {}) {
  const sandbox = { $json: json, $env: {}, $: (name) => ({ first: () => ({ json: refs[name] }) }) };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = JSON.parse(fs.readFileSync(path.join(root, "schema", "lead.schema.json"), "utf8"));
const validate = ajv.compile(schema);

// qualified lead = fresh sample + qualification filled (post-M2 state)
const baseLead = JSON.parse(fs.readFileSync(path.join(root, "schema", "samples", "01-fresh-intake-gmail.json"), "utf8"));
baseLead.message.language = "uk";
baseLead.qualification = { is_lead: true, intent: "purchase", urgency: "med", product_interest: ["Jordan 4 Thunder EU43"], confidence: 0.92 };

const foundResp = {
  data: { customers: { edges: [{ node: {
    id: "gid://shopify/Customer/123",
    numberOfOrders: "3",
    amountSpent: { amount: "12450.0", currencyCode: "UAH" },
    tags: ["vip", "repeat"],
    lastOrder: { createdAt: "2026-05-18T14:33:00Z" },
  } }] } },
};
const emptyResp = { data: { customers: { edges: [] } } };
const gqlErrResp = { errors: [{ message: "Throttled" }] };

let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// --- 1. query build + email sanitization ---
const evil = { ...baseLead, contact: { email: "IVAN'\"\\@GMAIL.COM", name: "x" } };
let built = runNode(buildCode, evil);
check("email sanitized + lowercased in search query", built._q === "email:'ivan@gmail.com'", built._q);
built = runNode(buildCode, baseLead);
check("GraphQL doc uses variables (no email in document)", built._gql.includes("$q: String!") && !built._gql.includes("@"));

// --- 2. found customer mapping (Shopify string-typed numbers) ---
let out = runNode(parseCode, foundResp, { "Build Shopify Query": built });
check("found -> mapped types", out._ok === true && out._enrichment.orders_count === 3 && out._enrichment.ltv === 12450 && out._enrichment.last_order_at === "2026-05-18T14:33:00Z" && out._enrichment.tags.join() === "vip,repeat");
let merged = runNode(mergeCode, out);
check("found merge is schema-valid (ajv)", validate(merged), JSON.stringify(validate.errors?.slice(0, 2) ?? []));
check("qualification untouched by enrichment", JSON.stringify(merged.qualification) === JSON.stringify(baseLead.qualification));

// --- 3. unknown email = normal outcome ---
out = runNode(parseCode, emptyResp, { "Build Shopify Query": built });
check("unknown email -> _ok true, is_customer false", out._ok === true && out._enrichment.is_customer === false);
merged = runNode(mergeCode, out);
check("unknown-email merge schema-valid, retries 0", validate(merged) && merged.pipeline.retries === 0);

// --- 4. no-email skip path ---
const noEmail = { ...baseLead, contact: { email: "", name: "" } };
merged = runNode(mergeCode, runNode(skipCode, noEmail));
check("no-email skip -> zero enrichment, schema-valid", validate(merged) && merged.enrichment.is_customer === false);

// --- 5. GraphQL 200-with-errors feeds the failure path ---
out = runNode(parseCode, gqlErrResp, { "Build Shopify Query": built });
check("GraphQL errors[] -> _ok false with message", out._ok === false && /Throttled/.test(out._fail_msg));

// --- 6. Note Failure handles both source shapes ---
let noted = runNode(noteCode, out, { "Build Shopify Query": built });
check("parse-failure noted, attempt 0->1", noted._enr_attempt === 1 && /Throttled/.test(noted._last_error));
noted = runNode(noteCode, { error: { message: "connect ETIMEDOUT" } }, { "Build Shopify Query": built });
check("HTTP-error-output noted", noted._enr_attempt === 1 && /ETIMEDOUT/.test(noted._last_error));
noted = runNode(noteCode, { weird: true }, { "Build Shopify Query": built });
check("unknown error shape still noted", noted._enr_attempt === 1 && noted._last_error.length > 0);

// --- 7. full backoff loop: always failing -> 4 calls, waits 2/4/8s, degrade ---
const RETRY_GATE = 3; // mirrors "Backoff Left?" (_enr_attempt <= 3)
const waitExpr = wf.nodes.find((n) => n.name === "Wait Backoff").parameters.amount;
const evalWait = (attempt) => new Function("$json", "return " + waitExpr.replace(/^=\{\{/, "").replace(/\}\}$/, ""))({ _enr_attempt: attempt });

let cur = { ...baseLead };
let calls = 0;
const waits = [];
let terminal = null;
for (;;) {
  const b = runNode(buildCode, cur, {});
  calls++;
  const p = runNode(parseCode, gqlErrResp, { "Build Shopify Query": b });
  const n = runNode(noteCode, p, { "Build Shopify Query": b });
  if (n._enr_attempt <= RETRY_GATE) {
    waits.push(evalWait(n._enr_attempt));
    cur = n; // loops back through Build
  } else {
    terminal = runNode(degradeCode, n);
    break;
  }
}
check("exhaustion after exactly 4 calls (3 retries)", calls === 4, `calls=${calls}`);
check("exponential waits 2s/4s/8s", waits.join() === "2,4,8", waits.join());
check("degraded: enrichment null + error logged", terminal.enrichment === null && terminal.pipeline.errors.length === 1 && terminal.pipeline.errors[0].agent === "03-enrichment");
check("degraded: retries counted as calls-1", terminal.pipeline.retries === 3, `retries=${terminal.pipeline.retries}`);
check("degraded lead is schema-valid (ajv)", validate(terminal), JSON.stringify(validate.errors?.slice(0, 2) ?? []));
check("no meta keys leak from degrade", !Object.keys(terminal).some((k) => k.startsWith("_")));

// --- 8. mid-loop recovery: 1 failure then success -> retries 1 ---
cur = { ...baseLead };
let b = runNode(buildCode, cur);
let p = runNode(parseCode, gqlErrResp, { "Build Shopify Query": b });
cur = runNode(noteCode, p, { "Build Shopify Query": b });
b = runNode(buildCode, cur);
p = runNode(parseCode, foundResp, { "Build Shopify Query": b });
merged = runNode(mergeCode, p);
check("recovery after 1 retry: retries=1, enrichment filled, schema-valid", validate(merged) && merged.pipeline.retries === 1 && merged.enrichment.is_customer === true);

console.log(pass && structOk ? "\nM3 simulation: GREEN" : "\nM3 simulation: RED");
process.exit(pass && structOk ? 0 : 1);
