/**
 * Pure guard logic — no n8n imports, unit-tested directly.
 *
 * Design principle carried over from the LeadFlow pipeline this was
 * extracted from: validation errors are written to be ACTIONABLE BY THE
 * MODEL, because the error text is injected verbatim into the repair prompt.
 * "must be equal to one of the allowed values" repairs nothing;
 * `intent "buy" not in [purchase, support, wholesale, spam, other]` does.
 */
import { ErrorObject } from 'ajv';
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
    maxRetries: number;
    extraction: 'salvage' | 'strict';
    repairInstruction?: string;
}
/** Strip fences/preamble and pull out the outermost JSON object or array. */
export declare function extractJson(text: string, mode: 'salvage' | 'strict'): {
    candidate: string | null;
    error?: string;
};
/** Format one ajv error into something a model can act on. */
export declare function formatAjvError(e: ErrorObject): string;
export declare function buildRepairPrompt(errors: string[], rawText: string, instruction?: string): string;
/**
 * The guard. `attempt` is how many repairs have already happened (0 on the
 * first pass). Transition: invalid + attempt < maxRetries -> 'repair'
 * (with a ready-to-inject prompt); invalid + exhausted -> 'failed'.
 */
export declare function guardText(text: string, schema: object, attempt: number, opts: GuardOptions): GuardResult;
