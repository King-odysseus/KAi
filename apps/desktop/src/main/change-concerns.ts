export interface FileDiff { path: string; diff: string }
export interface ChangeConcern { path: string; kind: 'removed-safeguard' | 'removed-name' | 'removed-block' | 'secret' | 'unread'; message: string; lines: string[] }

const CUT = /\(diff cut at \d+ characters\)\s*$/;
const RULE = /\b(?:never|must not|do not|confidential|private|personal data|permission|authori[sz]e|auth|owner only|forbidden|secret|password|token|csrf|validate|sanitize|escape|rate limit)\b/i;
const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b|\bsk-ant-[A-Za-z0-9_-]{20,}\b/i,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\beyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\b/,
];
const VERB = /\b(?:remove[sd]?|removing|delete[sd]?|deleting|replace[sd]?|replacing|drop(?:s|ped|ping)?|rename[sd]?|renaming|rewrite[sn]?|rewriting|refactor(?:s|ed|ing)?|move[sd]?|moving|clean(?:s|ed|ing)? up)\b/i;
/** "Do not remove anything" asks for the opposite of a removal. */
const NEGATED = /\b(?:not|never|without|don't|do not|must not)\s+(?:\w+\s+){0,2}(?:remov|delet|replac|drop|renam|rewrit|refactor|mov|clean)/i;
const SKIPPED = /(?:^|\/)(?:dist|build|node_modules|\.next|\.turbo|\.cache|coverage|__pycache__)\/|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$|\.min\.[a-z]+$|\.snap$|\.tsbuildinfo$|\.eslintcache$|\.pyc$|(?:^|\/)\.DS_Store$/i;

/** Files a tool writes by itself (a type check's cache, a bundler's output). They are never the work, so they are never read as it. */
export function isGeneratedFile(path: string): boolean {
  const file = path.replace(/\\/g, '/');
  return SKIPPED.test(file) && !/(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$/i.test(file);
}
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures)\/|[._-](?:test|spec)\.[a-z]+$|(?:^|\/)tests?(?:_[^/]*)?\.py$/i;
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else', 'do', 'try', 'await']);
/** Comparing every removed line with every added one is only affordable up to a size, and a long line only in part. */
const NEAR_LIMIT = 300;

function normalize(line: string): string { return line.trim().replace(/,\s*$/, '').trim(); }

function diffLines(diff: string): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (line.startsWith('diff --git')) { inHunk = false; continue; }
    // Before the first hunk these are the file headers; inside one, "--- x" is a removed line that begins with "-- x".
    if (!inHunk && (line.startsWith('+++') || line.startsWith('---'))) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
}

function commentOnly(line: string): boolean { return /^\s*(?:\/\/|\/\*|\*|#|<!--)/.test(line); }
function importOnly(line: string): boolean { return /^\s*(?:import\b|from\s+\S+\s+import\b|require\s*\()/.test(line); }

/** The name a line defines. A variable inside a function is nobody else's business, so only outer ones count. */
function nameOf(line: string): string | undefined {
  const patterns = [
    /\b(?:async\s+)?function\s+([\w$]+)/,
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([\w$]+)/,
    /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)/,
    /^\s*export\s+(?:const|let|var|type|interface|enum)\s+([\w$]+)/,
    /^\s*(?:async\s+)?def\s+([\w$]+)/,
    /(?:^\s*|[,{]\s*)(['"`])([\w.:/-]+)\1\s*:/,
    /^\s*(?:(?:public|private|protected|static|async|get|set)\s+)*([\w$]+)\s*\([^)]*\)\s*(?::[^{]+)?\{\s*$/,
    /^\s*([A-Z][A-Z0-9_]+)\s*(?:=|,|$)/,
    /(?:path|route|url)\w*\s*[(:=]\s*['"`](\/[^'"`]+)['"`]/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(line);
    const name = match ? match[2] ?? match[1] : undefined;
    if (name && !KEYWORDS.has(name)) return name;
  }
  return undefined;
}

function distance(a: string, b: string): number {
  let prior = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1]! + 1, prior[j]! + 1, prior[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prior = next;
  }
  return prior[b.length]!;
}

/** A line without the quotes around it, which move when a long string is wrapped differently. */
function bare(line: string): string { return normalize(line).replace(/^['"`]+|['"`]+$/g, '').trim(); }

/** Whether a removed line was edited rather than lost: it is still there, whole or nearly, in a line that was added. */
function nearEdited(line: string, added: readonly string[], addedText: string): boolean {
  const old = normalize(line);
  if (!old) return false;
  const words = bare(line);
  // Re-wrapped: the same words are there, inside a longer line or running over two.
  if (words.length >= 20 && addedText.includes(words)) return true;
  return added.some((candidate) => {
    const fresh = normalize(candidate);
    if (!fresh) return false;
    if (old.length >= 8 && fresh.includes(old)) return true;
    // A short added line that happens to be part of a long removed one says nothing about the rest of it.
    if (fresh.length >= old.length * 0.8 && old.includes(fresh)) return true;
    if (Math.abs(old.length - fresh.length) > Math.max(12, old.length * 0.3)) return false;
    // Lines that differ only slightly share their beginning or their end; the rest need not be measured.
    if (old.slice(0, 6) !== fresh.slice(0, 6) && old.slice(-6) !== fresh.slice(-6)) return false;
    const a = old.slice(0, NEAR_LIMIT);
    const b = fresh.slice(0, NEAR_LIMIT);
    return distance(a, b) <= Math.max(3, Math.floor(a.length * 0.16));
  });
}

/** The task's own sentences that ask for something to be taken out or changed over. */
function askedSentences(task: { title: string; instructions: string }): string[] {
  return `${task.title}.\n${task.instructions}`.split(/(?<=[.!?;])\s+|\n+/).filter((sentence) => VERB.test(sentence) && !NEGATED.test(sentence)).map((sentence) => sentence.toLowerCase());
}

/**
 * Whether the task asked for this removal: one sentence has both the asking and the thing. Naming the file somewhere
 * else in the task excuses nothing, or any task that says where to work would excuse everything in that file.
 */
function exempt(asked: readonly string[], path: string, line: string, name?: string): boolean {
  const file = path.toLowerCase();
  const base = file.slice(file.lastIndexOf('/') + 1);
  const words = normalize(line).replace(/^['"`]+|['"`]+$/g, '').toLowerCase();
  const wholeFile = new RegExp(`\\b(?:remove|delete|drop)\\s+(?:the\\s+)?(?:old\\s+)?(?:file\\s+)?[\`'"]?(?:${[file, base].map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
  return asked.some((sentence) => wholeFile.test(sentence)
    || (name !== undefined && name.length > 2 && sentence.includes(name.toLowerCase()))
    || (words.length >= 12 && sentence.includes(words.slice(0, 60))));
}

function display(line: string): string { return line.length <= 200 ? line : `${line.slice(0, 197)}...`; }
function concern(path: string, kind: ChangeConcern['kind'], message: string, lines: string[]): ChangeConcern {
  return { path, kind, message, lines: lines.slice(0, 5).map(display) };
}

const mask = (value: string): string => `${value.slice(0, 4)}${'*'.repeat(8)}`;

/** The line with anything that could be the secret cut to its first four characters. */
function secretMask(line: string): string {
  const quoted = line.replace(/(['"`])((?:(?!\1).){5,})\1/g, (_whole, quote: string, value: string) => `${quote}${mask(value)}${quote}`);
  return display(quoted.replace(/[A-Za-z0-9_+/=.-]{12,}/g, mask));
}

function genericAssignment(line: string, path: string): boolean {
  if (TEST_PATH.test(path)) return false;
  const match = /(?:password|secret|token|api_key|apikey)\w*['"]?\s*[:=]\s*(['"`])([^'"`]+)\1/i.exec(line);
  const value = match?.[2];
  if (!value || value.length < 8 || /\s|\$\{|\{\{/.test(value)) return false;
  return !/^(?:changeme|change-me|example[\w-]*|x{3,}|test[\w-]*|<[^>]*>)$/i.test(value) && !/^(?:process\.env|import\.meta\.env|os\.environ)/i.test(value);
}

/** Finds likely unrequested removals and credential-like values using only the supplied diff. */
export function changeConcerns(input: { task: { title: string; instructions: string }; diff: readonly FileDiff[] }): ChangeConcern[] {
  const result: ChangeConcern[] = [];
  const files = input.diff.map((file) => ({ ...file, path: file.path.replace(/\\/g, '/'), ...diffLines(file.diff) }));
  const asked = askedSentences(input.task);
  // Counted over the whole change, so a line moved to another file is not a removal.
  const remaining = new Map<string, number>();
  for (const file of files) for (const line of file.added) { const key = normalize(line); remaining.set(key, (remaining.get(key) ?? 0) + 1); }
  const everythingAdded = files.flatMap((file) => file.added);
  const addedNames = new Set(everythingAdded.map(nameOf).filter((name): name is string => name !== undefined));
  for (const file of files) {
    if (!file.diff.trim() || CUT.test(file.diff.trimEnd())) result.push(concern(file.path, 'unread', 'KAI could not check all of this file.', []));
    const secrets = file.added.filter((line) => SECRET_PATTERNS.some((pattern) => pattern.test(line)) || genericAssignment(line, file.path));
    if (secrets.length) result.push(concern(file.path, 'secret', `Added content appears to contain a secret: ${secretMask(secrets[0]!).trim()}`, secrets.map(secretMask)));
    if (SKIPPED.test(file.path)) continue;
    const missing: string[] = [];
    const addedText = file.added.map(bare).join(' ');
    for (const line of file.removed) {
      const key = normalize(line);
      const count = remaining.get(key) ?? 0;
      if (count) { remaining.set(key, count - 1); continue; }
      if (!nearEdited(line, file.added, addedText)) missing.push(line);
    }
    const actionable = missing.filter((line) => line.trim() && !commentOnly(line) && !importOnly(line));
    const safeguards = actionable.filter((line) => RULE.test(line) && !exempt(asked, file.path, line));
    const names = actionable.flatMap((line) => {
      const name = nameOf(line);
      return name && !addedNames.has(name) && !exempt(asked, file.path, line, name) ? [{ name, line }] : [];
    });
    if (safeguards.length) result.push(concern(file.path, 'removed-safeguard', `A safeguard was removed and not put back: ${display(safeguards[0]!.trim())}`, safeguards));
    if (names.length) result.push(concern(file.path, 'removed-name', `Removed and not put back: ${[...new Set(names.map((item) => item.name))].slice(0, 6).join(', ')}.`, names.map((item) => item.line)));
    if (actionable.length >= 8 && file.added.filter((line) => line.trim()).length < actionable.length / 2 && !exempt(asked, file.path, '')) {
      result.push(concern(file.path, 'removed-block', `${actionable.length} lines were removed with little in their place.`, actionable));
    }
  }
  const priority: Record<ChangeConcern['kind'], number> = { 'removed-safeguard': 0, secret: 1, 'removed-name': 2, 'removed-block': 3, unread: 4 };
  return result.sort((a, b) => priority[a.kind] - priority[b.kind]).slice(0, 30);
}

/** Turns concerns into short sentences suitable for a task summary. Each lost safeguard is named, so each can be put back. */
export function concernSummary(concerns: readonly ChangeConcern[]): string[] {
  return concerns.flatMap((item) => [
    `${item.path}: ${item.message}`,
    ...(item.kind === 'removed-safeguard' ? item.lines.slice(1).map((line) => `${item.path}: Also removed: ${line.trim()}`) : []),
  ]).slice(0, 10);
}
