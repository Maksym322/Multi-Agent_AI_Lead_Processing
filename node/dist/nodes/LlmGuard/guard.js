"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractJson = extractJson;
exports.formatAjvError = formatAjvError;
exports.buildRepairPrompt = buildRepairPrompt;
exports.guardText = guardText;
/**
 * Pure guard logic — no n8n imports, unit-tested directly.
 *
 * Design principle carried over from the LeadFlow pipeline this was
 * extracted from: validation errors are written to be ACTIONABLE BY THE
 * MODEL, because the error text is injected verbatim into the repair prompt.
 * "must be equal to one of the allowed values" repairs nothing;
 * `intent "buy" not in [purchase, support, wholesale, spam, other]` does.
 */
const ajv_1 = __importDefault(require("ajv"));
const ajv_formats_1 = __importDefault(require("ajv-formats"));
/** Strip fences/preamble and pull out the outermost JSON object or array. */
function extractJson(text, mode) {
    let t = (text ?? '').toString().trim();
    if (t === '')
        return { candidate: null, error: 'response is empty' };
    // fences are tolerated even in strict mode — models add them constantly
    t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
    if (mode === 'strict')
        return { candidate: t };
    const firstObj = t.indexOf('{');
    const firstArr = t.indexOf('[');
    const start = firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
    if (start === -1)
        return { candidate: null, error: 'no JSON object or array found in response' };
    const closer = t[start] === '{' ? '}' : ']';
    const end = t.lastIndexOf(closer);
    if (end <= start)
        return { candidate: null, error: 'no matching closing bracket found' };
    return { candidate: t.slice(start, end + 1) };
}
/** Format one ajv error into something a model can act on. */
function formatAjvError(e) {
    const path = e.instancePath || '(root)';
    if (e.keyword === 'enum') {
        const allowed = e.params.allowedValues ?? [];
        return `${path}: value not in allowed set [${allowed.join(', ')}]`;
    }
    if (e.keyword === 'required') {
        return `${path}: missing required property "${e.params.missingProperty}"`;
    }
    if (e.keyword === 'additionalProperties') {
        return `${path}: unexpected property "${e.params.additionalProperty}" — remove it`;
    }
    if (e.keyword === 'type') {
        return `${path}: must be of type ${e.params.type}`;
    }
    return `${path}: ${e.message ?? e.keyword}`;
}
function buildRepairPrompt(errors, rawText, instruction) {
    return [
        '--- REPAIR INSTRUCTIONS ---',
        'Your previous response failed JSON Schema validation.',
        `Errors: ${errors.join('; ')}`,
        'Your previous response was:',
        rawText.slice(0, 1500),
        instruction ?? 'Return ONLY the corrected JSON — no prose, no markdown fences.',
    ].join('\n');
}
/**
 * The guard. `attempt` is how many repairs have already happened (0 on the
 * first pass). Transition: invalid + attempt < maxRetries -> 'repair'
 * (with a ready-to-inject prompt); invalid + exhausted -> 'failed'.
 */
function guardText(text, schema, attempt, opts) {
    const rawText = (text ?? '').toString();
    const fail = (errors) => {
        if (attempt < opts.maxRetries) {
            return { status: 'repair', errors, attempt, rawText, repairPrompt: buildRepairPrompt(errors, rawText, opts.repairInstruction) };
        }
        return { status: 'failed', errors, attempt, rawText };
    };
    const { candidate, error } = extractJson(rawText, opts.extraction);
    if (!candidate)
        return fail([error ?? 'no JSON found']);
    let data;
    try {
        data = JSON.parse(candidate);
    }
    catch (e) {
        return fail([`invalid JSON: ${e.message}`]);
    }
    // full ajv: draft-07, formats, $ref support — strict:false so user
    // schemas with unknown keywords don't hard-crash the node
    const ajv = new ajv_1.default({ allErrors: true, strict: false });
    (0, ajv_formats_1.default)(ajv);
    let validate;
    try {
        validate = ajv.compile(schema);
    }
    catch (e) {
        // a broken SCHEMA is a configuration error, not a model error —
        // no repair loop can fix it, so it fails immediately and says why
        return { status: 'failed', errors: [`schema itself is invalid: ${e.message}`], attempt, rawText };
    }
    if (validate(data)) {
        return { status: 'valid', data, attempt, rawText };
    }
    return fail((validate.errors ?? []).map(formatAjvError));
}
