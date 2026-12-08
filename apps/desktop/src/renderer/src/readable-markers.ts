/**
 * The Architect, the Implementer and Auto close their replies with a marker and a JSON object (`<<KAI_BRIEF>>` and
 * the like) that KAI reads to drive the run. Shown as written, the reply ended in a wall of quotes and braces after a
 * pair of angle brackets. This turns each marker and its JSON into the same thing written as a short Markdown section,
 * for the transcript only: what KAI parses is the raw reply, which this never touches.
 */

const MARKERS: Record<string, string> = {
  KAI_BRIEF: 'Brief',
  KAI_VERDICT: 'Review',
  KAI_REPORT: 'Report',
  KAI_STUCK: 'Stuck',
  KAI_SPLIT: 'Split',
};

const LABELS: Record<string, string> = {
  goal: 'Goal',
  steps: 'Steps',
  files: 'Files to touch',
  avoid: 'Leave alone',
  doneChecks: 'Done when',
  checkCommand: 'Check command',
  routine: 'Routine work',
  oneTestCommand: 'One test file',
  buildCommand: 'Build command',
  summary: 'Summary',
  corrections: 'Corrections',
  brief: 'New brief',
  filesChanged: 'Files changed',
  checksRun: 'Checks run',
};

const VERDICTS: Record<string, string> = { approve: 'Approved', revise: 'Needs changes', replan: 'New plan' };

/** Keys that read as a path or a command, so they are shown as code. */
const CODE_KEYS = new Set(['files', 'filesChanged', 'checkCommand', 'oneTestCommand', 'buildCommand']);

function label(key: string): string {
  return LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (first) => first.toUpperCase());
}

function inline(value: unknown, code: boolean): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const flat = text.replace(/\s*\n\s*/g, ' ').trim();
  return code ? `\`${flat.replace(/`/g, "'")}\`` : flat;
}

function section(object: Record<string, unknown>, depth: number): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined || value === null || value === false || key === 'verdict' || key === 'nothingLeft') continue;
    const code = CODE_KEYS.has(key);
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`**${label(key)}**`, '');
      value.forEach((item, index) => lines.push(`${key === 'steps' ? `${index + 1}.` : '-'} ${inline(item, code)}`));
      lines.push('');
    } else if (value && typeof value === 'object') {
      if (depth > 1) { lines.push(`**${label(key)}:** ${inline(value, false)}`, ''); continue; }
      lines.push(`**${label(key)}**`, '', ...section(value as Record<string, unknown>, depth + 1));
    } else if (value === true) {
      lines.push(`**${label(key)}**`, '');
    } else {
      lines.push(`**${label(key)}:** ${inline(value, code)}`, '');
    }
  }
  return lines;
}

/** Where the JSON object starting at `start` ends, or -1 while it is still being written. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function heading(name: string, data: Record<string, unknown>): string {
  const title = MARKERS[name] ?? 'Details';
  if (name === 'KAI_BRIEF' && data.nothingLeft === true) return `#### ${title}: nothing left to build`;
  if (name === 'KAI_VERDICT' && typeof data.verdict === 'string') return `#### ${title}: ${VERDICTS[data.verdict] ?? data.verdict}`;
  return `#### ${title}`;
}

export function readableMarkers(text: string): string {
  if (!text.includes('<<KAI_')) return text;
  const marker = /<<(KAI_[A-Z_]+)>>/g;
  let out = '';
  let cursor = 0;
  for (let match = marker.exec(text); match; match = marker.exec(text)) {
    const name = match[1]!;
    const after = match.index + match[0].length;
    const open = text.slice(after).search(/\S/);
    const start = open < 0 ? -1 : after + open;
    out += text.slice(cursor, match.index);
    if (start < 0 || text[start] !== '{') {
      // A marker on its own (the stuck sentinel carries its reason as text) only loses its brackets.
      out += `**${MARKERS[name] ?? name}:**`;
      cursor = after;
      continue;
    }
    const end = objectEnd(text, start);
    if (end < 0) {
      // Still streaming: say what is coming rather than show half an object.
      out += `_Writing the ${(MARKERS[name] ?? 'details').toLowerCase()}…_`;
      cursor = text.length;
      break;
    }
    let data: unknown;
    try { data = JSON.parse(text.slice(start, end + 1)); } catch { data = null; }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      out += `${heading(name, data as Record<string, unknown>)}\n\n${section(data as Record<string, unknown>, 1).join('\n').trim()}\n`;
    } else {
      out += `\`\`\`json\n${text.slice(start, end + 1)}\n\`\`\`\n`;
    }
    cursor = end + 1;
    marker.lastIndex = cursor;
  }
  return out + text.slice(cursor);
}
