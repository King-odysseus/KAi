/**
 * What a small model needs to hear straight after an edit: where the text it meant really is, and whether the file it
 * just changed still parses. Kept short, because every word of it is read back into a small window.
 */
import prettier from 'prettier';

const MAX_PARSE_BYTES = 256 * 1024;
const CODE_FILE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx|json)$/i;
const MAX_HINT_LINES = 5;
const MAX_HINT_CHARS = 700;
/** Only the start of a very long line is compared; that is enough to recognise it. */
const MAX_COMPARED_CHARS = 200;
/** Below this, the "closest" lines are not close, and showing them would mislead. */
const NEAR_ENOUGH = 0.45;
const MAX_LISTED_MATCHES = 8;

/**
 * The lines of a file most like the text that was not found. Compared by shared letter pairs, which costs one pass over
 * the file: this runs on the app's main process, where a slow search would freeze the window.
 */
export function closestRegion(source: string, wanted: string): string {
  const lines = source.split(/\r?\n/);
  const needle = wanted.split(/\r?\n/);
  while (needle.length > 1 && !needle[0]!.trim()) needle.shift();
  const target = needle.slice(0, MAX_HINT_LINES).map(letterPairs);
  const found = lines.map(letterPairs);
  let bestStart = 0;
  let best = 0;
  for (let start = 0; start < lines.length; start += 1) {
    let total = 0;
    let weight = 0;
    for (let offset = 0; offset < target.length; offset += 1) {
      const pairs = target[offset]!;
      if (pairs.size === 0) continue;
      // A line with more in it says more about where this is than a lone bracket does.
      total += alike(pairs, found[start + offset]) * pairs.size;
      weight += pairs.size;
    }
    const score = weight ? total / weight : 0;
    if (score > best) { best = score; bestStart = start; }
  }
  if (best < NEAR_ENOUGH) return 'Nothing close to it is in the file: read the file again before editing.';
  const end = Math.min(lines.length, bestStart + Math.max(1, target.length));
  let shown = lines.slice(bestStart, end).map((line, index) => `${bestStart + index + 1}: ${line}`).join('\n');
  if (shown.length > MAX_HINT_CHARS) shown = `${shown.slice(0, MAX_HINT_CHARS - 1)}…`;
  return `Closest lines ${bestStart + 1}-${end}:\n${shown}`;
}

/** Which lines each match of a repeated text starts on, so the next attempt can pick one. */
export function matchLines(source: string, wanted: string): string {
  const starts: number[] = [];
  let line = 1;
  let counted = 0;
  for (let at = source.indexOf(wanted); at !== -1 && starts.length < MAX_LISTED_MATCHES; at = source.indexOf(wanted, at + wanted.length)) {
    for (; counted < at; counted += 1) if (source[counted] === '\n') line += 1;
    starts.push(line);
  }
  return `Matches start on lines ${starts.join(', ')}.`;
}

/** A notice when an edit leaves a code file that no longer parses and did before. Never throws. */
export async function parseNotice(before: string | undefined, after: string, filePath: string): Promise<string | undefined> {
  if (!CODE_FILE.test(filePath) || tooBig(after) || (before !== undefined && tooBig(before))) return undefined;
  try {
    const issue = await parseIssue(after, filePath);
    if (!issue || (before !== undefined && await parseIssue(before, filePath))) return undefined;
    return `Syntax check: this file no longer parses, line ${issue.line}: ${issue.message}`;
  } catch {
    return undefined;
  }
}

async function parseIssue(source: string, filePath: string): Promise<{ line: number; message: string } | undefined> {
  try {
    // The parser follows the file's name, so JSX, TypeScript and commented JSON are each read as themselves.
    await prettier.format(source, { filepath: filePath });
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // No parser for this name is not a fault in the file.
    if (/parser/i.test(message) && /infer|resolve/i.test(message)) return undefined;
    const at = /\((\d+):\d+\)/.exec(message);
    return { line: at ? Number(at[1]) : 1, message: message.split('\n')[0]!.slice(0, 180) };
  }
}

function tooBig(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') > MAX_PARSE_BYTES;
}

function letterPairs(line: string): Set<string> {
  const text = line.trim().replace(/\s+/g, ' ').slice(0, MAX_COMPARED_CHARS);
  const pairs = new Set<string>();
  if (text.length === 1) pairs.add(text);
  for (let index = 0; index + 1 < text.length; index += 1) pairs.add(text.slice(index, index + 2));
  return pairs;
}

/** Shared pairs as a share of both lines: 1 for the same line, 0 for nothing in common. */
function alike(wanted: Set<string>, found: Set<string> | undefined): number {
  if (!found || found.size === 0) return 0;
  let shared = 0;
  for (const pair of wanted) if (found.has(pair)) shared += 1;
  return (2 * shared) / (wanted.size + found.size);
}
