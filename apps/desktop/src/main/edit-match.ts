import { ESCAPE_REPAIRS } from './tool-call-repair';

export interface EditMatch {
  oldText: string;
  newText: string;
  repaired: boolean;
  spacingAdjusted: boolean;
}

/** Finds the unique text span an edit refers to, while keeping the file's real spacing. */
export function matchEdit(content: string, oldText: string, newText: string): EditMatch {
  if (content.includes(oldText)) return { oldText, newText, repaired: false, spacingAdjusted: false };
  for (const repair of ESCAPE_REPAIRS) {
    const candidate = repair(oldText);
    if (candidate !== oldText && count(content, candidate) === 1) {
      return { oldText: candidate, newText: repair(newText), repaired: true, spacingAdjusted: false };
    }
  }
  const spacing = spacingMatch(content, oldText);
  return spacing ? { oldText: spacing, newText, repaired: false, spacingAdjusted: true } : { oldText, newText, repaired: false, spacingAdjusted: false };
}

function spacingMatch(content: string, wanted: string): string | undefined {
  const needle = wanted.split('\n');
  while (needle.length && !needle[0]!.trim()) needle.shift();
  while (needle.length && !needle[needle.length - 1]!.trim()) needle.pop();
  if (!needle.length) return undefined;
  const normalize = (line: string) => line.trimEnd();
  const expected = needle.map(normalize);
  const lines = content.split('\n');
  const starts: number[] = [];
  for (let start = 0; start + expected.length <= lines.length; start += 1) {
    if (expected.every((line, offset) => normalize(lines[start + offset]!) === line)) starts.push(start);
  }
  if (starts.length !== 1) return undefined;
  const start = starts[0]!;
  const offsets: number[] = [];
  let at = 0;
  for (const line of lines) { offsets.push(at); at += line.length + 1; }
  const from = offsets[start]!;
  const endLine = start + expected.length - 1;
  const to = offsets[endLine]! + lines[endLine]!.trimEnd().length;
  return content.slice(from, to);
}

function count(content: string, needle: string): number {
  let total = 0;
  for (let at = content.indexOf(needle); at !== -1; at = content.indexOf(needle, at + needle.length)) total += 1;
  return total;
}
