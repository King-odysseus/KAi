import { jsonrepair } from 'jsonrepair';

/** Reads each top-level object in a model reply, skipping objects that still cannot be read. */
export function readReplyObjects(text: string): unknown[] {
  const input = text.replace(/```\s*json\s*/gi, '').replace(/```/g, '');
  const found: unknown[] = [];
  let depth = 0;
  let start = -1;
  let quote = '';
  let escaped = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") { if (depth > 0) quote = char; continue; }
    if (char === '{') { if (depth === 0) start = index; depth += 1; continue; }
    if (char === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const candidate = input.slice(start, index + 1);
        try { found.push(JSON.parse(candidate)); }
        catch { try { found.push(JSON.parse(jsonrepair(candidate))); } catch { /* Skip unreadable objects. */ } }
        start = -1;
      }
    }
  }
  return found;
}

/** Returns the last object that satisfies the caller's shape rules. */
export function lastReplyObject<T>(text: string, predicate: (value: unknown) => value is T): T | null {
  for (const value of readReplyObjects(text).reverse()) if (predicate(value)) return value;
  return null;
}
