/**
 * Mistakes a smaller model makes in the shape of a tool call, put right instead of refused. A refusal costs a whole
 * round on the person's own hardware, and the next try often makes the same mistake.
 *
 * Only the shape is changed, never what the call asks for. It runs before anything judges the call, so the permission
 * rules, the build rules and the file lists all see the same arguments the tool will.
 */

/** The longest a command may be asked to run for. A longer wish is brought down to it. */
export const MAX_COMMAND_TIMEOUT_MS = 600_000;
const MAX_SEARCH_MATCHES = 50;

/** Text that only a regular expression would hold: an escape, an alternative, a wildcard run, a class or an anchor. */
const REGEX_SIGNS = /\\[.()[\]{}wdsb]|\.[*+]|[|]|\[[^\]]+\]|^\^|\$$/;
/** A file name with a wildcard, such as `test*.py` or `src/*.ts`, which is a search for files and not for text. */
const FILE_GLOB = /^[\w./-]*\*[\w./*-]*\.\w{1,5}$/;

export function repairToolArguments(name: string, input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  if (name === 'read_file') repairRead(record);
  else if (name === 'search_files') repairSearch(record);
  else if (name === 'multi_edit') repairEdits(record);
  else if (name === 'run_command') clampNumber(record, 'timeout_ms', MAX_COMMAND_TIMEOUT_MS);
  else return input;
  return record;
}

/** Why a call could not be put right, for the refusal a model reads. */
export function argumentHint(name: string, input: unknown): string {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  if (name === 'search_files' && typeof record.pattern === 'string' && FILE_GLOB.test(record.pattern)) {
    return ' search_files looks for text inside files. To find files by name, call list_files with that pattern.';
  }
  if (name === 'multi_edit' && typeof record.edits === 'string') return ' Send "edits" as a list of objects, not as one piece of text.';
  return '';
}

/** `offset` and `limit` are how other tools name the first line and how many lines follow. */
function repairRead(record: Record<string, unknown>): void {
  const offset = wholeNumber(record.offset);
  const limit = wholeNumber(record.limit);
  if (offset === undefined && limit === undefined) return;
  if (record.start_line === undefined && record.startLine === undefined && offset !== undefined) record.start_line = Math.max(1, offset);
  if (record.end_line === undefined && record.endLine === undefined && limit !== undefined && limit > 0) {
    const start = wholeNumber(record.start_line ?? record.startLine) ?? 1;
    record.end_line = start + limit - 1;
  }
  delete record.offset;
  delete record.limit;
}

function repairSearch(record: Record<string, unknown>): void {
  const pattern = record.pattern;
  if (record.query === undefined && typeof pattern === 'string' && !FILE_GLOB.test(pattern)) {
    record.query = pattern;
    delete record.pattern;
    if (record.regex === undefined && REGEX_SIGNS.test(pattern) && compiles(pattern)) record.regex = true;
  }
  clampNumber(record, 'max_results', MAX_SEARCH_MATCHES);
}

/**
 * `edits` sent as text. Two forms are recovered: the list followed by `, "path>` and the file's name, which is the
 * model's own call format leaking through, and a list whose long strings were broken into pieces on separate lines.
 */
function repairEdits(record: Record<string, unknown>): void {
  if (typeof record.edits !== 'string') return;
  let text = record.edits.trim();
  const trailing = /^(\[[\s\S]*\])\s*,\s*"path>\s*([^\n"<>]+?)\s*(?:<\/?[\w=]*>?\s*)*$/.exec(text);
  let path: string | undefined;
  if (trailing) {
    text = trailing[1]!;
    path = trailing[2];
  }
  // A real new line can only sit between two strings, never inside one, so the pieces are one string.
  const parsed = parseList(text) ?? parseList(text.replace(/"[ \t]*\r?\n[ \t]*"/g, ''));
  if (!parsed) return;
  record.edits = parsed;
  if (record.path === undefined && path) record.path = path;
}

function parseList(text: string): unknown[] | null {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) && value.every((item) => item && typeof item === 'object' && !Array.isArray(item)) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The text to try when an edit's `old_text` is not in the file, in the order to try them. A model that writes code as
 * a JSON string sometimes escapes it twice, so the file's `it\'s` arrives as `it\\'s`.
 */
export const ESCAPE_REPAIRS: ReadonlyArray<(text: string) => string> = [
  (text) => text.split('\\\\').join('\\'),
  (text) => text.replace(/\\(["'`])/g, '$1'),
];

function clampNumber(record: Record<string, unknown>, key: string, most: number): void {
  const value = wholeNumber(record[key]);
  if (value !== undefined) record[key] = Math.min(value, most);
}

function wholeNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : undefined;
  return typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : undefined;
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}
