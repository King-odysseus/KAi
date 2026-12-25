import {
  ARCHITECT_BRIEF_SENTINEL,
  ARCHITECT_VERDICT_SENTINEL,
  architectBriefSchema,
  architectVerdictSchema,
  repairReply,
  type ArchitectBrief,
  type ArchitectVerdict,
} from '@kai/contracts';

/**
 * Reading what the Architect answered.
 *
 * A verdict arrives one of two ways: through the `submit_verdict` tool, for a model KAI calls itself, or as JSON after
 * a marker in the reply. Both end in the same reader, which mends harmless slips in form (see `repairReply`), so an
 * approval is never lost over a `null` in a field the model did not need.
 */

/** The balanced JSON object that starts at the first brace of `text`, as written; null when there is none or it never closes. */
function firstObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, at + 1);
    }
  }
  return null;
}

/** Mends the two slips JSON.parse refuses and no reader would mind: a line break inside a string and a trailing comma. */
function mendJson(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      out += char === '\n' ? '\\n' : char === '\r' ? '' : char === '\t' ? '\\t' : char;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ',' && /^\s*[}\]]/.test(text.slice(at + 1, at + 200))) continue;
    out += char;
  }
  return out;
}

function parseObject(text: string | null): unknown {
  if (!text) return null;
  for (const candidate of [text, mendJson(text)]) {
    try { return JSON.parse(candidate) as unknown; } catch { /* the mended form is tried next */ }
  }
  return null;
}

/** The JSON object after the last marker that is followed by one, or null. */
export function extractJsonAfter(output: string, sentinel: string): unknown {
  for (let index = output.lastIndexOf(sentinel); index !== -1; index = index === 0 ? -1 : output.lastIndexOf(sentinel, index - 1)) {
    const found = parseObject(firstObject(output.slice(index + sentinel.length)));
    if (found) return found;
  }
  return null;
}

/** The last object in the reply that has `key`, for a model that wrote the JSON and forgot the marker. */
function objectWithKey(output: string, key: string): unknown {
  for (let at = output.lastIndexOf(`"${key}"`); at !== -1; at = at === 0 ? -1 : output.lastIndexOf(`"${key}"`, at - 1)) {
    const start = output.lastIndexOf('{', at);
    if (start === -1) return null;
    const found = parseObject(firstObject(output.slice(start)));
    if (found && typeof found === 'object' && key in found) return found;
  }
  return null;
}

type Read<T> = { value: T; why?: undefined } | { value: null; why: string };

const issuesOf = (error: { issues: Array<{ path: Array<string | number>; message: string }> }): string =>
  error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');

/** A verdict from the object the model gave, however it gave it. */
export function verdictFrom(raw: unknown): Read<ArchitectVerdict> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { value: null, why: 'it was not a JSON object' };
  const source = { ...(raw as Record<string, unknown>) };
  const repaired = repairReply(architectVerdictSchema, source) as Record<string, unknown>;
  // A new brief only means something with "replan". Left out or unusable there, the Architect is asked for one.
  if (repaired.verdict !== 'replan') delete repaired.brief;
  if (!repaired.summary) repaired.summary = (repaired.corrections as string[] | undefined)?.[0]?.slice(0, 900) ?? 'The Architect gave no summary.';
  const parsed = architectVerdictSchema.safeParse(repaired);
  return parsed.success ? { value: parsed.data } : { value: null, why: `the verdict did not fit the required shape (${issuesOf(parsed.error)})` };
}

export function readVerdict(output: string): Read<ArchitectVerdict> {
  if (!output.trim()) return { value: null, why: 'the reply was empty' };
  const marked = extractJsonAfter(output, ARCHITECT_VERDICT_SENTINEL);
  const raw = marked ?? objectWithKey(output, 'verdict');
  if (raw) return verdictFrom(raw);
  if (!output.includes(ARCHITECT_VERDICT_SENTINEL)) return { value: null, why: `the reply contained no ${ARCHITECT_VERDICT_SENTINEL} line` };
  return { value: null, why: `the JSON after ${ARCHITECT_VERDICT_SENTINEL} was missing, incomplete or invalid` };
}

export function readBrief(output: string): Read<ArchitectBrief> {
  const index = output.lastIndexOf(ARCHITECT_BRIEF_SENTINEL);
  if (index === -1) return { value: null, why: `the reply contained no ${ARCHITECT_BRIEF_SENTINEL} line` };
  if (!output.slice(index).includes('{')) return { value: null, why: `the ${ARCHITECT_BRIEF_SENTINEL} line was not followed by JSON` };
  const raw = extractJsonAfter(output, ARCHITECT_BRIEF_SENTINEL);
  if (!raw) return { value: null, why: `the JSON after ${ARCHITECT_BRIEF_SENTINEL} was incomplete or invalid` };
  const parsed = architectBriefSchema.safeParse(repairReply(architectBriefSchema, raw));
  return parsed.success ? { value: parsed.data } : { value: null, why: `the brief JSON did not fit the required shape (${issuesOf(parsed.error)})` };
}

// ---------------------------------------------------------------------------------------------------------------------
// The verdict as a tool call
// ---------------------------------------------------------------------------------------------------------------------

export const SUBMIT_VERDICT_TOOL = 'submit_verdict';

const strings = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

/** Offered only to an Architect that is reviewing. A form with named fields is far harder to get wrong than a line of JSON. */
export const submitVerdictDefinition = {
  type: 'function',
  name: SUBMIT_VERDICT_TOOL,
  description: 'Give your verdict on the work under review. Call this once, when you have checked the work. Leave out any field you do not need.',
  parameters: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['approve', 'revise', 'replan'], description: 'approve, revise or replan, as the review instructions define them.' },
      summary: { type: 'string', description: 'One or two sentences on what you found.' },
      corrections: strings('For revise: each specific fix, on its own.'),
      checklist: {
        type: 'array',
        description: 'Every "Done when" item, word for word, and whether it holds.',
        items: {
          type: 'object',
          properties: {
            item: { type: 'string' },
            met: { type: 'boolean' },
            evidence: { type: 'string', description: 'File and line, command and exit code, or what the screenshot shows.' },
          },
          required: ['item', 'met'],
        },
      },
      laterIssues: strings('Problems that do not belong to this work. They are noted for the person and do not hold it up.'),
      routine: { type: 'boolean', description: 'For revise: true only when every correction is mechanical.' },
      closing: { type: 'string', description: 'For approve: two to six plain sentences for the person.' },
    },
    required: ['verdict', 'summary'],
  },
} as const;

/** Reviews under way, by conversation, and the verdict each has been given so far. */
const reviews = new Map<string, ArchitectVerdict | null>();

export function expectVerdict(conversationId: string): void {
  reviews.set(conversationId, null);
}

export function verdictExpected(conversationId: string): boolean {
  return reviews.has(conversationId);
}

/** Files a verdict given through the tool; the reason comes back when it cannot be used, so the model puts it right there and then. */
export function submitVerdict(conversationId: string, raw: unknown): { ok: true } | { ok: false; error: string } {
  if (!reviews.has(conversationId)) return { ok: false, error: 'No review is under way, so there is nothing to give a verdict on.' };
  const read = verdictFrom(raw);
  if (!read.value) return { ok: false, error: `The verdict could not be used: ${read.why}. Call ${SUBMIT_VERDICT_TOOL} again with that put right.` };
  reviews.set(conversationId, read.value);
  return { ok: true };
}

/** The verdict given through the tool, if any. The review is over either way. */
export function takeVerdict(conversationId: string): ArchitectVerdict | null {
  const given = reviews.get(conversationId) ?? null;
  reviews.delete(conversationId);
  return given;
}
