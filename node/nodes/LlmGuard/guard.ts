/**
 * Pure guard logic — no n8n imports, unit-tested directly.
 *
 * Design principle carried over from the LeadFlow pipeline this was
 * extracted from: validation errors are written to be ACTIONABLE BY THE
 * MODEL, because the error text is injected verbatim into the repair prompt.
 * "must be equal to one of the allowed values" repairs nothing;
 * `intent "buy" not in [purchase, support, wholesale, spam, other]` does.
 */
import Ajv, { ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';

export type GuardStatus = 'valid' | 'repair' | 'failed';

export interface GuardResult {
	status: GuardStatus;
	data?: unknown;
	errors?: string[];
	repairPrompt?: string;
	attempt: number;
	rawText: string;
}

export interface GuardOptions {
	maxRetries: number; // repair attempts allowed AFTER the first failure
	extraction: 'salvage' | 'strict';
	repairInstruction?: string;
}

/** Strip fences/preamble and pull out the outermost JSON object or array. */
export function extractJson(text: string, mode: 'salvage' | 'strict'): { candidate: string | null; error?: string } {
	let t = (text ?? '').toString().trim();
	if (t === '') return { candidate: null, error: 'response is empty' };

	// fences are tolerated even in strict mode — models add them constantly
	t = t.replace(/^```[a-zA-Z]*\s*/,'').replace(/```\s*$/, '').trim();

	if (mode === 'strict') return { candidate: t };

	const firstObj = t.indexOf('{');
	const firstArr = t.indexOf('[');
	const start = firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
	if (start === -1) return { candidate: null, error: 'no JSON object or array found in response' };
	const closer = t[start] === '{' ? '}' : ']';
	const end = t.lastIndexOf(closer);
	if (end <= start) return { candidate: null, error: 'no matching closing bracket found' };
	return { candidate: t.slice(start, end + 1) };
}

/** Format one ajv error into something a model can act on. */
export function formatAjvError(e: ErrorObject): string {
	const path = e.instancePath || '(root)';
	if (e.keyword === 'enum') {
		const allowed = (e.params as { allowedValues?: unknown[] }).allowedValues ?? [];
		return `${path}: value not in allowed set [${allowed.join(', ')}]`;
	}
	if (e.keyword === 'required') {
		return `${path}: missing required property "${(e.params as { missingProperty?: string }).missingProperty}"`;
	}
	if (e.keyword === 'additionalProperties') {
		return `${path}: unexpected property "${(e.params as { additionalProperty?: string }).additionalProperty}" — remove it`;
	}
	if (e.keyword === 'type') {
		return `${path}: must be of type ${(e.params as { type?: string }).type}`;
	}
	return `${path}: ${e.message ?? e.keyword}`;
}

export function buildRepairPrompt(errors: string[], rawText: string, instruction?: string): string {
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
export function guardText(text: string, schema: object, attempt: number, opts: GuardOptions): GuardResult {
	const rawText = (text ?? '').toString();
	const fail = (errors: string[]): GuardResult => {
		if (attempt < opts.maxRetries) {
			return { status: 'repair', errors, attempt, rawText, repairPrompt: buildRepairPrompt(errors, rawText, opts.repairInstruction) };
		}
		return { status: 'failed', errors, attempt, rawText };
	};

	const { candidate, error } = extractJson(rawText, opts.extraction);
	if (!candidate) return fail([error ?? 'no JSON found']);

	let data: unknown;
	try {
		data = JSON.parse(candidate);
	} catch (e) {
		return fail([`invalid JSON: ${(e as Error).message}`]);
	}

	// full ajv: draft-07, formats, $ref support — strict:false so user
	// schemas with unknown keywords don't hard-crash the node
	const ajv = new Ajv({ allErrors: true, strict: false });
	addFormats(ajv);
	let validate;
	try {
		validate = ajv.compile(schema);
	} catch (e) {
		// a broken SCHEMA is a configuration error, not a model error —
		// no repair loop can fix it, so it fails immediately and says why
		return { status: 'failed', errors: [`schema itself is invalid: ${(e as Error).message}`], attempt, rawText };
	}

	if (validate(data)) {
		return { status: 'valid', data, attempt, rawText };
	}
	return fail((validate.errors ?? []).map(formatAjvError));
}
