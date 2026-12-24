import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseApplyPatch } from './apply-patch';
import { runTypeDiagnostics, type Diagnostic } from './type-diagnostics';

/**
 * What happens to a file right after a model edits it (Y8 + O5): the project's own formatter tidies it, and a quick
 * check reports the errors in it, in the same tool result, so the model fixes them in the same step instead of finding
 * out at the end of the run.
 *
 * The formatter runs only when the project has one set up (a config file or its usual project file), called directly
 * (never through a shell) on the edited file alone, with a short time limit. A check that takes too long is skipped
 * with a note, and is not tried again in that run.
 */

export const FORMAT_TIMEOUT_MS = 10_000;
export const CHECK_TIMEOUT_MS = 8_000;
const MAX_FILES = 5;
const MAX_REPORTED = 10;

export interface Formatter {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

const PRETTIER_FILES = /\.(?:[cm]?[jt]sx?|json|css|scss|less|md|mdx|html|vue|ya?ml|graphql)$/i;
const BIOME_FILES = /\.(?:[cm]?[jt]sx?|json|jsonc|css)$/i;
const PRETTIER_CONFIGS = ['.prettierrc', '.prettierrc.json', '.prettierrc.yaml', '.prettierrc.yml', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.mjs', '.prettierrc.toml', 'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs'];

function exists(root: string, ...parts: string[]): boolean {
  return fs.existsSync(path.join(root, ...parts));
}

function packageJson(root: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function fileHas(file: string, pattern: RegExp): boolean {
  try {
    return pattern.test(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/** The formatter this project uses for this file, or undefined when it has none set up for it. */
export function formatterFor(root: string, file: string): Formatter | undefined {
  const node = { ELECTRON_RUN_AS_NODE: '1' };
  if (BIOME_FILES.test(file) && (exists(root, 'biome.json') || exists(root, 'biome.jsonc'))) {
    const script = path.join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome');
    if (fs.existsSync(script)) return { name: 'biome', command: process.execPath, args: [script, 'format', '--write', file], env: node };
  }
  if (PRETTIER_FILES.test(file) && (PRETTIER_CONFIGS.some((name) => exists(root, name)) || 'prettier' in packageJson(root))) {
    const script = ['bin/prettier.cjs', 'bin-prettier.js'].map((name) => path.join(root, 'node_modules', 'prettier', name)).find((candidate) => fs.existsSync(candidate));
    if (script) return { name: 'prettier', command: process.execPath, args: [script, '--write', '--log-level', 'warn', file], env: node };
  }
  if (/\.go$/i.test(file) && exists(root, 'go.mod')) return { name: 'gofmt', command: 'gofmt', args: ['-w', file] };
  if (/\.pyi?$/i.test(file) && (exists(root, 'ruff.toml') || exists(root, '.ruff.toml') || fileHas(path.join(root, 'pyproject.toml'), /^\[tool\.ruff/m))) {
    return { name: 'ruff format', command: 'ruff', args: ['format', file] };
  }
  if (/\.rs$/i.test(file) && exists(root, 'Cargo.toml')) return { name: 'rustfmt', command: 'rustfmt', args: ['--edition', '2021', file] };
  return undefined;
}

/** Runs a formatter on one file. True when it finished cleanly; a missing tool, an error or the time limit is false. */
export function runFormatter(root: string, formatter: Formatter, timeoutMs = FORMAT_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok); } };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(formatter.command, formatter.args, { cwd: root, env: { ...process.env, ...formatter.env }, windowsHide: true, stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => { child.kill(); finish(false); }, timeoutMs);
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

/** Tools whose result is new file content worth formatting and checking; a move or a delete changes no text. */
export const CONTENT_EDIT_TOOLS: ReadonlySet<string> = new Set(['replace_in_file', 'apply_patch', 'create_file', 'multi_edit', 'write_file', 'apply_previewed_edit']);

/** The project files an edit tool call changed, from its input (or its result, for an edit applied from a preview). */
export function editedPaths(tool: string, input: unknown, output?: unknown): string[] {
  if (!CONTENT_EDIT_TOOLS.has(tool)) return [];
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  if (tool === 'apply_patch' && typeof record.patch === 'string') {
    try {
      return parseApplyPatch(record.patch).ops
        .filter((op) => op.kind !== 'delete')
        .map((op) => op.path)
        .slice(0, MAX_FILES);
    } catch {
      return [];
    }
  }
  if (typeof record.path === 'string') return [record.path];
  const done = output && typeof output === 'object' ? (output as Record<string, unknown>).path : undefined;
  return typeof done === 'string' ? [done] : [];
}

export interface AftercareResult {
  formatted: string[];
  /** Errors in the edited files, at most ten. */
  errors: Array<Pick<Diagnostic, 'file' | 'line' | 'column' | 'message'>>;
  checked: boolean;
  note?: string;
}

export interface AftercareOptions {
  format: boolean;
  check: boolean;
  /** Set once a check took too long in this run, so it is not tried again. */
  checkTooSlow?: boolean;
  signal?: AbortSignal;
  runCheck?: typeof runTypeDiagnostics;
  checkTimeoutMs?: number;
}

export async function aftercare(root: string, files: readonly string[], options: AftercareOptions): Promise<AftercareResult & { tooSlow?: boolean }> {
  const result: AftercareResult & { tooSlow?: boolean } = { formatted: [], errors: [], checked: false };
  if (options.format) {
    for (const file of files) {
      const formatter = formatterFor(root, file);
      if (formatter && await runFormatter(root, formatter)) result.formatted.push(`${file} (${formatter.name})`);
    }
  }
  if (!options.check || options.checkTooSlow || files.length === 0) return result;
  const controller = new AbortController();
  const stopWithRun = () => controller.abort();
  options.signal?.addEventListener('abort', stopWithRun, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
  try {
    const run = options.runCheck ?? runTypeDiagnostics;
    for (const file of files) {
      const found = await run(root, { path: file, signal: controller.signal });
      if (timedOut) break;
      if (!found.ok) return result;
      result.checked = true;
      for (const diagnostic of found.diagnostics) {
        if (diagnostic.severity !== 'error' || result.errors.length >= MAX_REPORTED) continue;
        result.errors.push({ file: diagnostic.file, line: diagnostic.line, column: diagnostic.column, message: diagnostic.message });
      }
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stopWithRun);
  }
  if (timedOut) {
    return { ...result, checked: false, errors: [], tooSlow: true, note: `The check after edits took over ${Math.round((options.checkTimeoutMs ?? CHECK_TIMEOUT_MS) / 1000)} seconds, so it is skipped for the rest of this run. Run diagnostics or the project's check before you finish.` };
  }
  return result;
}

/** The result of an edit with what happened after it added, in words the model can act on. */
export function withAftercare(output: unknown, care: AftercareResult): unknown {
  const extra: Record<string, unknown> = {};
  if (care.formatted.length) extra.formatted = `Formatted after the edit: ${care.formatted.join(', ')}. Read the file again before your next edit to it.`;
  if (care.errors.length) {
    extra.errorsAfterEdit = care.errors.map((error) => `${error.file}:${error.line}:${error.column} ${error.message}`);
    extra.fixNow = 'The check found these errors in what you just changed. Fix them now, before going on.';
  } else if (care.checked) {
    extra.checkedAfterEdit = 'No errors in the edited files.';
  }
  if (care.note) extra.checkNote = care.note;
  if (Object.keys(extra).length === 0) return output;
  return output && typeof output === 'object' && !Array.isArray(output) ? { ...output as object, ...extra } : { result: output, ...extra };
}
