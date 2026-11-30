import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export interface Gate { id: 'test' | 'typecheck' | 'lint' | 'app'; command: string }
/** `failures` is what was read from the output when only the names were kept. */
export interface GateRun { gate: Gate; passed: boolean; output: string; failures?: string[] }
export interface GateProblem { gate: Gate; reason: string; newFailures: string[] }
export interface GateComparison { blocking: GateProblem[]; alreadyFailing: GateProblem[] }

const MOST_NAMES = 1_000;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Finds the project's available local quality checks without installing dependencies. */
export async function projectGates(projectPath: string): Promise<Gate[]> {
  const gates: Gate[] = [];
  let nodeTest: string | undefined;
  const packagePath = join(projectPath, 'package.json');
  if (await exists(packagePath)) {
    try {
      const packageJson: unknown = JSON.parse(await readFile(packagePath, 'utf8'));
      if (packageJson && typeof packageJson === 'object') {
        const scripts = (packageJson as { scripts?: unknown }).scripts;
        if (scripts && typeof scripts === 'object') {
          const values = scripts as Record<string, unknown>;
          const test = values.test;
          if (typeof test === 'string' && test.trim() && !/no test specified/i.test(test)) nodeTest = 'npm test';
          for (const id of ['typecheck', 'lint'] as const) {
            if (typeof values[id] === 'string' && values[id].trim()) gates.push({ id, command: `npm run ${id}` });
          }
        }
      }
    } catch {
      // An unreadable package manifest does not prevent discovery of other project types.
    }
  }

  let pythonTest: string | undefined;
  if (await exists(join(projectPath, 'manage.py'))) {
    pythonTest = 'python manage.py test';
  } else {
    const pytestConfig = await exists(join(projectPath, 'pytest.ini'));
    let pyprojectHasPytest = false;
    const pyprojectPath = join(projectPath, 'pyproject.toml');
    if (await exists(pyprojectPath)) {
      try {
        pyprojectHasPytest = /pytest/i.test(await readFile(pyprojectPath, 'utf8'));
      } catch {
        // Ignore an unreadable optional marker file.
      }
    }
    if (pytestConfig || pyprojectHasPytest) pythonTest = 'python -m pytest';
  }

  const nativeTests: string[] = [];
  if (await exists(join(projectPath, 'Cargo.toml'))) nativeTests.push('cargo test');
  if (await exists(join(projectPath, 'go.mod'))) nativeTests.push('go test ./...');
  const testCommands = [nodeTest, pythonTest, ...nativeTests].filter((command): command is string => Boolean(command));
  // One gate each: joined into one command, a failure in the first would leave the others never run.
  gates.unshift(...testCommands.map((command): Gate => ({ id: 'test', command })));
  return gates;
}

/** Runs each discovered gate in a predictable order and records failures as results. */
export async function runGates(gates: readonly Gate[], run: (command: string) => Promise<{ passed: boolean; output: string }>, signal?: AbortSignal): Promise<GateRun[]> {
  const order: Gate['id'][] = ['test', 'typecheck', 'lint'];
  const ordered = [...gates].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const results: GateRun[] = [];
  for (const gate of ordered) {
    if (signal?.aborted) break;
    try {
      const result = await run(gate.command);
      results.push({ gate, passed: result.passed, output: result.output });
    } catch (error) {
      results.push({ gate, passed: false, output: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

/** Extracts stable names for common test and compiler failures from command output. */
export function failureNames(output: string): string[] {
  const clean = stripVTControlCharacters(output);
  const names = new Set<string>();
  const add = (name: string): void => {
    const stable = name.trim().replace(/\s+/g, ' ')
      // How long it took, and where in the file it was, change from run to run.
      .replace(/\s+\(?\d+(?:\.\d+)?\s*m?s\)?$/, '').replace(/\s+\(\d+(?:,\d+)?\)$/, '').trim();
    if (stable) names.add(stable);
  };
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    let match: RegExpExecArray | null;
    if ((match = /^FAILED\s+(.+?)(?:\s+-\s+.*)?$/.exec(line))) add(match[1]);
    else if ((match = /^(?:FAIL|ERROR):\s*(.+)$/.exec(line))) add(match[1]);
    else if ((match = /^--- FAIL:\s*([^\s(]+)(?:\s+\([^)]*\))?/.exec(line))) add(match[1]);
    else if ((match = /^test\s+(.+?)\s+\.\.\.\s+FAILED(?:\s+.*)?$/.exec(line))) add(match[1]);
    else if ((match = /^(.+?\(\d+,\d+\)): error (TS\d+):/.exec(line))) add(`${match[1].replace(/\(\d+,\d+\)$/, '')} error ${match[2]}`);
    else if ((match = /^(.+?): error (TS\d+):/.exec(line))) add(`${match[1]} error ${match[2]}`);
    else if ((match = /^\s*(?:×|✕|✗)\s+(.+)$/.exec(rawLine))) add(match[1].replace(/\s+\(\d+\s*ms\)\s*$/, ''));
    else if ((match = /^\s*●\s+(.+)$/.exec(rawLine))) add(match[1]);
    else if ((match = /^\s*FAIL\s+(.+)$/.exec(line))) add(match[1]);
  }
  return [...names].slice(0, MOST_NAMES);
}

/** Compares current gates with their baseline and separates new failures from existing ones. */
export function compareGates(before: readonly GateRun[] | null, after: readonly GateRun[]): GateComparison {
  const blocking: GateProblem[] = [];
  const alreadyFailing: GateProblem[] = [];
  for (const current of after) {
    if (current.passed) continue;
    if (before === null) {
      blocking.push({ gate: current.gate, reason: 'There is nothing to compare with.', newFailures: failureNames(current.output) });
      continue;
    }
    const previous = before.find((item) => item.gate.command === current.gate.command);
    if (!previous || previous.passed) {
      blocking.push({ gate: current.gate, reason: previous ? 'This gate passed before and fails now.' : 'There was no baseline result for this gate.', newFailures: failureNames(current.output) });
      continue;
    }
    const beforeNames = previous.failures ?? failureNames(previous.output);
    const afterNames = failureNames(current.output);
    const newFailures = afterNames.filter((name) => !beforeNames.includes(name));
    if (newFailures.length) blocking.push({ gate: current.gate, reason: 'This gate has failures that were not present before.', newFailures });
    else if (!beforeNames.length && !afterNames.length) alreadyFailing.push({ gate: current.gate, reason: 'KAI could not tell the failures apart because it could not read failure names from either output.', newFailures: [] });
    else alreadyFailing.push({ gate: current.gate, reason: 'This gate is failing as it did before, with no new failure names.', newFailures: [] });
  }
  return { blocking, alreadyFailing };
}

/** Creates a concise explanation of gates that need attention before a build can proceed. */
export function gateSummary(comparison: GateComparison): string {
  const items = [...comparison.blocking, ...comparison.alreadyFailing];
  if (!items.length) return '';
  return items.map((problem) => {
    const failures = problem.newFailures.slice(0, 5);
    const suffix = failures.length ? ` New failures: ${failures.join(', ')}${problem.newFailures.length > 5 ? ', and more' : ''}.` : '';
    return `${problem.gate.command}: ${problem.reason}${suffix}`;
  }).join(' ');
}
