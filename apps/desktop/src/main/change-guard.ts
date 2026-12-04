/**
 * Guard rails for a run nobody is checking line by line. A model asked to add a test will, when the test will not pass,
 * change the app to suit it, or quietly drop the check. Both have happened on a local model. KAI asks before app code
 * is changed in a task about tests, and says when a test has been made weaker.
 */
import { weakenedTestFlags } from './test-guard';

const TEST_PATH = /(?:^|[/\\])(?:__tests__|__mocks__|__snapshots__|tests?|fixtures)[/\\]|[._-](?:test|spec)\.[cm]?[jt]sx?$|(?:^|[/\\])test_[^/\\]+\.py$|_test\.(?:py|go|rb)$/i;
const TEST_TASK = /\b(?:add|write|create|improve|extend)\w*\b[^.\n]{0,80}\b(?:tests?|specs?|test coverage)\b|\bhas no tests?\b|\bwithout (?:a )?tests?\b/i;
/** How a weakened-test notice starts. Auto reads the saved notices, so the words live in one place. */
export const WEAKER_TEST_NOTICE = 'KAI noticed a test change to check:';
const EDIT_TOOLS = new Set(['replace_in_file', 'multi_edit', 'write_file', 'create_file', 'delete_file', 'move_file', 'apply_previewed_edit']);
/** Shell commands that rewrite files in place, which would otherwise go round the question. */
const IN_PLACE_EDIT = /(?:^|[;&|]\s*)(?:sed|perl)\b[^;&|]*?\s-[a-zA-Z]*i\b/;
const FILE_IN_COMMAND = /(?:^|[\s"'=])((?:[\w.@()[\]-]+[/\\])*[\w.@()[\]-]+\.[A-Za-z][A-Za-z0-9]{0,5})(?=$|[\s"';&|])/g;

export function isTestPath(file: string): boolean {
  return TEST_PATH.test(file);
}

export function isTestTask(task: string): boolean {
  return TEST_TASK.test(task);
}

export class ChangeGuard {
  /** App files the person has already said yes to. */
  private readonly allowed = new Set<string>();

  /** `scope` is the task's own file list: project-relative files or folders. Empty means none was given. */
  constructor(private readonly testTask: boolean, private readonly scope: readonly string[] = []) {}

  /** True when the person listed the files this task may change, which then decides instead of the task's wording. */
  get scoped(): boolean {
    return this.scope.length > 0;
  }

  /**
   * The files this call would change that nobody has agreed to: those outside the task's file list, or, with no list,
   * app code in a task about tests. Empty when there is nothing to ask.
   */
  unagreedChanges(name: string, input: unknown): string[] {
    if (!this.scoped && !this.testTask) return [];
    return changedBy(name, input).filter((file) => !file.startsWith('.kai/') && !this.allowed.has(file)
      && (this.scoped ? !inScope(file, this.scope) : !isTestPath(file)));
  }

  /** True only for a scoped file edit whose every changed path is inside the task's list. */
  changesAreInScope(name: string, input: unknown): boolean {
    if (!this.scoped) return false;
    const files = changedBy(name, input).filter((file) => !file.startsWith('.kai/'));
    return files.length > 0 && files.every((file) => inScope(file, this.scope));
  }

  allow(files: readonly string[]): void {
    for (const file of files) this.allowed.add(normalize(file));
  }
}

/** Whether a file is on the list, or inside a folder on it. Letter case is ignored, as Windows and macOS do. */
export function inScope(file: string, scope: readonly string[]): boolean {
  const target = normalize(file).toLowerCase();
  return scope.some((entry) => {
    const allowed = normalize(entry).replace(/\/+(?:\*\*?)?$/, '').toLowerCase();
    return target === allowed || target.startsWith(`${allowed}/`);
  });
}

/** The files a tool call would change, as far as its arguments say. */
function changedBy(name: string, input: unknown): string[] {
  const args = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  let files: string[] = [];
  if (EDIT_TOOLS.has(name)) {
    files = [args.path, args.from, args.source, args.to].filter((value): value is string => typeof value === 'string' && value.length > 0);
  } else if (name === 'run_command' && typeof args.command === 'string' && IN_PLACE_EDIT.test(args.command)) {
    files = [...args.command.matchAll(FILE_IN_COMMAND)].map((match) => match[1]!);
  }
  return [...new Set(files.map(normalize))];
}

/** What a change did to a test that a reader should be told about. Empty for app files and for stronger tests. */
export function weakerTestNotes(file: string, diff: string): string[] {
  if (!isTestPath(file)) return [];
  return weakenedTestFlags(`--- ${normalize(file)}\n${diff}`);
}

function normalize(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

const runs = new WeakMap<object, ChangeGuard>();
export function changeGuard(runtime: object, task: string, scope: readonly string[] = []): ChangeGuard {
  let guard = runs.get(runtime);
  if (!guard) { guard = new ChangeGuard(isTestTask(task), scope); runs.set(runtime, guard); }
  return guard;
}
