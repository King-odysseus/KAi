/**
 * Notices a run that is stuck although no two of its calls are alike. A model can edit, run the tests, get the same
 * failures, edit differently and run them again for as long as nobody looks: the repeat guard only sees identical calls.
 * What stays the same is how the check fails, so that is what is counted.
 */
import { createHash } from 'node:crypto';
import { failureHint } from './failure-hints';

/** The same failure this many times is put to the person. */
export const SAME_FAILURE_LIMIT = 4;
/** Where the warning comes under the usual limit. */
export const SAME_FAILURE_WARNING_AT = SAME_FAILURE_LIMIT - 1;

const CHECK_TOOL = /^(?:run_command|diagnostics)$|^mcp_kai[-_]terminal_terminal_run$/;
const FAILURE_LINE = /✗|✘|×|✕|\bFAIL(?:ED)?\b|\bfailed\b|\bfailures?\b|\berror\b|Error:|\bexpected\b|\breceived\b|Traceback|\bnot ok\b|TS\d{4}/i;

export type CheckVerdict =
  | { kind: 'ok'; notice?: string }
  | { kind: 'warn'; notice: string }
  | { kind: 'stuck'; notice: string };

/** The first part of a command, when it runs tests, a build or a type check. */
const RUNS_CHECKS = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|check|typecheck)\b|\b(?:vitest|jest|mocha|pytest|tsc)\b|manage\.py\s+test|\bpython3?\s+-m\s+(?:unittest|pytest)\b|\bcargo\s+(?:test|build|check)\b|\bgo\s+(?:test|build)\b|\bdotnet\s+(?:test|build)\b|\b(?:gradle|gradlew|mvn)\b/i;
/** Lines a test runner or compiler writes only when something failed. */
const FAILED_OUTPUT = [
  /^\s*(?:Test Files|Test Suites|Tests)\b[^\n]*?\b[1-9]\d* failed/m,
  /\b[1-9]\d* failed\b[^\n]*\bin [\d.]+ ?s/,
  /^FAILED \((?:failures|errors)=[1-9]/m,
  /^\s*(?:×|✗|✘|FAIL)\s+\S/m,
  /\berror TS\d{4}:/,
  /^\s*(?:AssertionError|TypeError|RangeError|ReferenceError|SyntaxError|TestingLibraryElementError)\b/m,
  /^test result: FAILED/m,
];

/**
 * True when a command reports success although its output shows that its tests or build failed. A pipe such as
 * `npm test | tail` answers with the exit code of `tail`, so the failure never shows in the code.
 */
export function hidesFailure(command: string, exitCode: number | null | undefined, text: string): boolean {
  if (exitCode !== 0) return false;
  const joined = /\|\|?|;/.exec(command);
  if (!joined || !RUNS_CHECKS.test(command.slice(0, joined.index))) return false;
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  return FAILED_OUTPUT.some((pattern) => pattern.test(plain));
}

/**
 * What a failure looks like with everything that differs from one run to the next taken out: colours, timings, clock
 * times and line positions. Undefined when the result is not a failed check.
 */
export function failureSignature(name: string, output: unknown): string | undefined {
  if (!CHECK_TOOL.test(name) || !output || typeof output !== 'object') return undefined;
  const record = output as Record<string, unknown>;
  const failed = record.timedOut === true
    || record.hiddenFailure === true
    || (typeof record.exitCode === 'number' && record.exitCode !== 0)
    || record.ok === false;
  if (!failed) return undefined;
  const text = [record.stdout, record.stderr, record.output, record.error]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const named = lines.filter((line) => FAILURE_LINE.test(line));
  const kept = (named.length ? named : lines.slice(-20)).map((line) => line
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b/g, '#')
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|seconds?)\b/gi, '#')
    .replace(/:\d+(?::\d+)?\b/g, ':#'));
  // A set, in order: runners report the same failures in whatever order they finish.
  const value = [...new Set(kept)].sort().join('\n');
  return createHash('sha256').update(`${record.timedOut === true ? 'timeout\n' : ''}${value}`).digest('hex');
}

export class CheckProgress {
  private readonly failures = new Map<string, { count: number; command: string }>();
  private readonly writtenFiles: string[] = [];
  private readonly deliveredHints = new Set<string>();

  /** Keep the run's recent authored source available to explain later check failures. */
  noteWrittenFile(contents: string): void {
    this.writtenFiles.push(contents);
    if (this.writtenFiles.length > 40) this.writtenFiles.shift();
  }

  observe(name: string, input: unknown, output: unknown, limit: number = SAME_FAILURE_LIMIT): CheckVerdict {
    if (!CHECK_TOOL.test(name)) return { kind: 'ok' };
    const command = commandOf(name, input);
    const signature = failureSignature(name, output);
    if (!signature) {
      // This command passes now, so what it failed with before is behind the run.
      for (const [key, seen] of this.failures) if (seen.command === command) this.failures.delete(key);
      return { kind: 'ok' };
    }
    const count = (this.failures.get(signature)?.count ?? 0) + 1;
    this.failures.set(signature, { count, command });
    const hint = failureHint(failureText(output), [command, ...this.writtenFiles]);
    // A first failure is only a failure. From the second the cause is offered, and counted as said only once it is.
    const newHint = count >= 2 && hint !== undefined && !this.deliveredHints.has(hint);
    if (hint && count >= 2) this.deliveredHints.add(hint);
    if (count >= limit) {
      return { kind: 'stuck', notice: `The same check has now failed the same way ${count} times, whatever was changed in between.${hint ? ` ${hint}` : ''}` };
    }
    // The model is told one time earlier, so it has a chance to change approach by itself.
    if (count === limit - 1) {
      return {
        kind: 'warn',
        notice: `This check has failed the same way ${count} times. Changing the same thing again will not help: read the failure closely, check your assumption about how the code behaves (for a failing test, read the file it tests again), and try a different approach, or say plainly what you cannot make work.${hint ? ` ${hint}` : ''}`,
      };
    }
    if (count === 2 && newHint) return { kind: 'ok', notice: hint };
    return { kind: 'ok' };
  }

  /** The person chose to carry on: the counting starts again. */
  reset(): void {
    this.failures.clear();
    this.deliveredHints.clear();
  }
}

function failureText(output: unknown): string {
  if (!output || typeof output !== 'object') return '';
  const record = output as Record<string, unknown>;
  return [record.stdout, record.stderr, record.output, record.error]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
}

function commandOf(name: string, input: unknown): string {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const command = typeof record.command === 'string' ? record.command : typeof record.path === 'string' ? record.path : '';
  // The same command, with or without first changing into the project.
  return `${name} ${command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, '').replace(/\s+/g, ' ').trim()}`;
}

const runs = new WeakMap<object, CheckProgress>();
export function checkProgress(runtime: object): CheckProgress {
  let progress = runs.get(runtime);
  if (!progress) { progress = new CheckProgress(); runs.set(runtime, progress); }
  return progress;
}
