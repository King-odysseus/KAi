import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareGates, failureNames, gateSummary, projectGates, runGates, type Gate, type GateRun } from '../apps/desktop/src/main/build-gates';

const directories: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'kai-build-gates-'));
  directories.push(path);
  for (const [name, content] of Object.entries(files)) {
    const target = join(path, name);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  return path;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('projectGates', () => {
  it('discovers npm scripts in gate order and ignores the placeholder test script', async () => {
    const path = await project({ 'package.json': JSON.stringify({ scripts: { lint: 'eslint .', test: 'echo "Error: no test specified" && exit 1', typecheck: 'tsc' } }) });
    await expect(projectGates(path)).resolves.toEqual([
      { id: 'typecheck', command: 'npm run typecheck' },
      { id: 'lint', command: 'npm run lint' },
    ]);
  });

  it('gives npm and Python tests a gate each, so one failing cannot hide the other', async () => {
    const path = await project({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }), 'pytest.ini': '[pytest]\n' });
    await expect(projectGates(path)).resolves.toEqual([{ id: 'test', command: 'npm test' }, { id: 'test', command: 'python -m pytest' }]);
  });

  it('prefers Django to pytest and adds Cargo and Go checks without installing anything', async () => {
    const path = await project({ 'manage.py': '', 'pytest.ini': '', 'Cargo.toml': '[package]', 'go.mod': 'module example' });
    await expect(projectGates(path)).resolves.toEqual(['python manage.py test', 'cargo test', 'go test ./...'].map((command) => ({ id: 'test', command })));
  });

  it('recognizes pytest in pyproject.toml and returns no gates for an empty project', async () => {
    const path = await project({ 'pyproject.toml': '[tool.pytest.ini_options]\ntestpaths = ["tests"]' });
    await expect(projectGates(path)).resolves.toEqual([{ id: 'test', command: 'python -m pytest' }]);
    const empty = await project({});
    await expect(projectGates(empty)).resolves.toEqual([]);
  });
});

describe('runGates', () => {
  const gates: Gate[] = [
    { id: 'lint', command: 'lint' },
    { id: 'test', command: 'test' },
    { id: 'typecheck', command: 'types' },
  ];

  it('runs in test, typecheck, lint order and preserves results', async () => {
    const seen: string[] = [];
    const result = await runGates(gates, async (command) => {
      seen.push(command);
      return { passed: true, output: `${command} ok` };
    });
    expect(seen).toEqual(['test', 'types', 'lint']);
    expect(result.map((run) => run.gate.id)).toEqual(['test', 'typecheck', 'lint']);
    expect(result.every((run) => run.passed)).toBe(true);
  });

  it('turns thrown errors into failed runs and stops after an aborted signal', async () => {
    const controller = new AbortController();
    const results = await runGates(gates, async (command) => {
      if (command === 'test') throw new Error('runner unavailable');
      controller.abort();
      return { passed: true, output: '' };
    }, controller.signal);
    expect(results).toEqual([
      { gate: gates[1], passed: false, output: 'runner unavailable' },
      { gate: gates[2], passed: true, output: '' },
    ]);
  });

  it('does not start any work when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const run = async (): Promise<{ passed: boolean; output: string }> => ({ passed: true, output: '' });
    await expect(runGates(gates, run, controller.signal)).resolves.toEqual([]);
  });
});

describe('failureNames', () => {
  it('extracts stable names across supported runner output and removes tsc positions', () => {
    const output = [
      'FAILED tests/test_api.py::test_rejects_bad_input - assertion failed',
      'FAIL: should parse (app.tests.ParserTests)',
      'ERROR: test_setup (app.tests.SetupTests)',
      '--- FAIL: TestCreateUser (0.02s)',
      'test crates::api::handles_case ... FAILED (1.2s)',
      'src/example.ts(12,4): error TS2322: wrong type',
      'src/example.ts(98,1): error TS2322: still wrong',
      'FAIL src/widget.test.ts',
      '  × renders result (23 ms)',
      '  ● suite › rejects invalid value',
    ].join('\n');
    expect(failureNames(output)).toEqual([
      'tests/test_api.py::test_rejects_bad_input',
      'should parse (app.tests.ParserTests)',
      'test_setup (app.tests.SetupTests)',
      'TestCreateUser',
      'crates::api::handles_case',
      'src/example.ts error TS2322',
      'src/widget.test.ts',
      'renders result',
      'suite › rejects invalid value',
    ]);
  });

  it('strips terminal colours, deduplicates names, and caps results at 1,000', () => {
    expect(failureNames('\u001b[31mFAILED tests/a.py::test_x\u001b[0m\nFAILED tests/a.py::test_x')).toEqual(['tests/a.py::test_x']);
    const many = Array.from({ length: 1_005 }, (_, index) => `--- FAIL: Test${index} (0.01s)`).join('\n');
    expect(failureNames(many)).toHaveLength(1_000);
  });
});

describe('compareGates and gateSummary', () => {
  const gate: Gate = { id: 'test', command: 'npm test' };
  const run = (passed: boolean, output: string): GateRun => ({ gate, passed, output });

  it('blocks regressions from a passing baseline and lists newly named failures', () => {
    const comparison = compareGates([run(true, 'all passed')], [run(false, 'FAILED src/a.test.ts::new_case')]);
    expect(comparison.blocking).toEqual([{ gate, reason: 'This gate passed before and fails now.', newFailures: ['src/a.test.ts::new_case'] }]);
    expect(comparison.alreadyFailing).toEqual([]);
    expect(gateSummary(comparison)).toContain('npm test');
    expect(gateSummary(comparison)).toContain('src/a.test.ts::new_case');
  });

  it('blocks newly named failures while retaining old failing gate names as already failing', () => {
    const comparison = compareGates([run(false, 'FAILED tests/a.py::old_case')], [run(false, 'FAILED tests/a.py::old_case\nFAILED tests/b.py::new_case')]);
    expect(comparison.blocking[0].newFailures).toEqual(['tests/b.py::new_case']);
    expect(comparison.alreadyFailing).toEqual([]);
  });

  it('records unchanged named failures as already failing', () => {
    const comparison = compareGates([run(false, 'FAIL: old case (tests.Example)')], [run(false, 'FAIL: old case (tests.Example)')]);
    expect(comparison.blocking).toEqual([]);
    expect(comparison.alreadyFailing[0].newFailures).toEqual([]);
  });

  it('says it could not tell failures apart when both outputs have no names', () => {
    const comparison = compareGates([run(false, 'runner crashed')], [run(false, 'still broken')]);
    expect(comparison.alreadyFailing[0].reason).toContain('KAI could not tell the failures apart');
    expect(comparison.blocking).toEqual([]);
  });

  it('treats every failed gate as blocking when there is no baseline', () => {
    const comparison = compareGates(null, [run(false, 'FAILED tests/x.py::test_x')]);
    expect(comparison.blocking[0].reason).toContain('nothing to compare with');
    expect(comparison.blocking[0].newFailures).toEqual(['tests/x.py::test_x']);
  });

  it('summarizes at most five new failures and returns empty text when nothing is reported', () => {
    const names = Array.from({ length: 7 }, (_, index) => `Test${index}`);
    const summary = gateSummary({ blocking: [{ gate, reason: 'New failures found.', newFailures: names }], alreadyFailing: [] });
    expect(summary).toContain('Test4');
    expect(summary).not.toContain('Test5');
    expect(summary).toContain('and more');
    expect(gateSummary({ blocking: [], alreadyFailing: [] })).toBe('');
  });
});
