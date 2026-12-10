import { describe, expect, it } from 'vitest';
import { briefPlanText, SUPERVISION_NOT_SPECIFIED, supervisionScopeFor, supervisionWriteWarningApplies } from '../apps/desktop/src/main/ipc';
import { briefExpectsWrites, forgetRunBrief, rememberRunBrief, runBriefFor } from '../apps/desktop/src/main/architect-loop';
import { supervisionPrompt } from '../apps/desktop/src/main/cloud-supervision';
import type { ArchitectBrief } from '@kai/contracts';

/**
 * What the cloud reviewer is told about a run's scope (KAI-FIX-REPORT F2). A reviewer handed blank "Acceptance
 * checks" and "Allowed files" lines concluded the run was unsupervisable and stopped it; these are the three shapes
 * a run comes in — an Architect brief, only a task scope, or neither — and what each must be shown.
 */
const BRIEF: ArchitectBrief = {
  goal: 'Add the parser',
  files: ['src/parser.ts', 'src/parser.test.ts'],
  avoid: ['src/legacy.ts'],
  doneChecks: ['parser.test.ts passes', 'the config file loads'],
  checkCommand: 'npm test',
  steps: ['Write the parser', 'Cover it with tests'],
};

function scopeFor(args: { brief?: ArchitectBrief; taskScope?: { allowedFiles: string[]; checkCommand: string | null }; selectedPaths?: string[]; leadTask?: string; livePlan?: string }): ReturnType<typeof supervisionScopeFor> {
  return supervisionScopeFor({ selectedPaths: [], reason: 'three tool rounds without a plan', ...args });
}

/** A Lead handoff's builder task, as the Lead BUILDER TASK template writes it. */
const LEAD_TASK = [
  '### Files',
  '- src/a.ts',
  '### Done checks',
  '- a works',
  '### Check command',
  'npm test',
].join('\n');

describe('the scope the supervisor is shown', () => {
  it('fills acceptance, files and plan from the Architect brief when the run has one', () => {
    const scope = scopeFor({ brief: BRIEF });
    // The brief's own done-checks, plus its check command, and its files — not the task's empty scope.
    expect(scope.acceptance).toEqual(['parser.test.ts passes', 'the config file loads', 'Check: npm test']);
    expect(scope.files).toEqual(['src/parser.ts', 'src/parser.test.ts']);
    expect(scope.plan).toContain('Goal: Add the parser');
    expect(scope.plan).toContain('1. Write the parser');
    expect(scope.plan).toContain('2. Cover it with tests');
    // Nothing is missing, so the reason stays exactly what triggered the look.
    expect(scope.reason).toBe('three tool rounds without a plan');
  });

  it('lets the brief win over a task scope the run also carries', () => {
    const scope = scopeFor({ brief: BRIEF, taskScope: { allowedFiles: ['other/file.ts'], checkCommand: 'npm run lint' } });
    expect(scope.files).toEqual(['src/parser.ts', 'src/parser.test.ts']);
    expect(scope.acceptance).toContain('Check: npm test');
  });

  it('adds the builder\'s live plan after the brief\'s, keeping both', () => {
    const scope = scopeFor({ brief: BRIEF, livePlan: '{"items":[{"step":"Finished the parser","state":"completed"}]}' });
    expect(scope.plan.indexOf('Goal: Add the parser')).toBeLessThan(scope.plan.indexOf('Finished the parser'));
  });

  it('keeps the task scope and the selected paths when there is no brief', () => {
    const scoped = scopeFor({ taskScope: { allowedFiles: ['src/queued.ts'], checkCommand: 'npm test' } });
    expect(scoped.acceptance).toEqual(['Check: npm test']);
    expect(scoped.files).toEqual(['src/queued.ts']);
    // No plan anywhere: said so, and the reviewer is told a missing value is not a reason to stop.
    expect(scoped.plan).toBe(SUPERVISION_NOT_SPECIFIED);
    expect(scoped.reason).toContain('not, alone, a reason to stop');

    const paths = scopeFor({ selectedPaths: ['src/selected.ts'] });
    expect(paths.files).toEqual(['src/selected.ts']);
  });

  it('reads files and acceptance from the Lead task when there is no brief and no task scope', () => {
    const scope = scopeFor({ leadTask: LEAD_TASK });
    expect(scope.files).toEqual(['src/a.ts']);
    expect(scope.acceptance).toContain('a works');
    expect(scope.acceptance).toContain('Check: npm test');
  });

  it('lets the brief win over the Lead task the run also carries', () => {
    const scope = scopeFor({ brief: BRIEF, leadTask: LEAD_TASK });
    expect(scope.files).toEqual(BRIEF.files);
    expect(scope.acceptance).not.toContain('a works');
    expect(scope.acceptance).toEqual(['parser.test.ts passes', 'the config file loads', 'Check: npm test']);
  });

  it('says "not specified", and why that is not a stop, when the run has nothing at all', () => {
    const scope = scopeFor({});
    expect(scope.acceptance).toEqual([SUPERVISION_NOT_SPECIFIED]);
    expect(scope.files).toEqual([SUPERVISION_NOT_SPECIFIED]);
    expect(scope.plan).toBe(SUPERVISION_NOT_SPECIFIED);
    expect(scope.reason).toContain(SUPERVISION_NOT_SPECIFIED);
    expect(scope.reason).toContain('not, alone, a reason to stop');
  });

  it('assembles a prompt with no blank scope lines in any of the three cases', () => {
    const render = (scope: ReturnType<typeof supervisionScopeFor>): string =>
      supervisionPrompt({ task: 'Add a parser for the config file.', acceptance: scope.acceptance, files: scope.files, declined: [], plan: scope.plan, calls: [], changed: [], reason: scope.reason });

    const withBrief = render(scopeFor({ brief: BRIEF }));
    expect(withBrief).toContain('Acceptance checks: parser.test.ts passes');
    expect(withBrief).toContain('Allowed files: src/parser.ts, src/parser.test.ts');
    expect(withBrief).toContain('Builder plan: Goal: Add the parser');

    const scoped = render(scopeFor({ taskScope: { allowedFiles: ['src/queued.ts'], checkCommand: 'npm test' } }));
    expect(scoped).toContain('Acceptance checks: Check: npm test');
    expect(scoped).toContain('Allowed files: src/queued.ts');
    expect(scoped).toContain(`Builder plan: ${SUPERVISION_NOT_SPECIFIED}`);

    const bare = render(scopeFor({}));
    expect(bare).toContain(`Acceptance checks: ${SUPERVISION_NOT_SPECIFIED}`);
    expect(bare).toContain(`Allowed files: ${SUPERVISION_NOT_SPECIFIED}`);
    expect(bare).toContain(`Builder plan: ${SUPERVISION_NOT_SPECIFIED}`);
    expect(bare).toContain('not, alone, a reason to stop');
    // No line renders empty in any case.
    for (const prompt of [withBrief, scoped, bare]) {
      for (const line of ['Acceptance checks:', 'Allowed files:', 'Builder plan:']) {
        expect(prompt).toContain(line);
        expect(prompt).not.toContain(`${line} \n`);
        expect(prompt).not.toContain(`${line}\n`);
      }
    }
  });

  it('renders the brief as goal and steps for the plan line', () => {
    expect(briefPlanText(BRIEF)).toBe('Goal: Add the parser\nSteps:\n1. Write the parser\n2. Cover it with tests');
    const noSteps: ArchitectBrief = { ...BRIEF, steps: undefined };
    expect(briefPlanText(noSteps)).toBe('Goal: Add the parser');
  });
});

describe('the brief registry the supervision prompt reads through', () => {
  it('files a brief under the conversation the builder turns carry, and forgets it again', () => {
    rememberRunBrief('conv-scope', BRIEF);
    expect(runBriefFor('conv-scope')).toEqual(BRIEF);
    // What ipc.ts does per look: the run's brief, found by the conversation on the run request.
    const scope = scopeFor({ brief: runBriefFor('conv-scope') });
    expect(scope.files).toEqual(BRIEF.files);
    forgetRunBrief('conv-scope');
    expect(runBriefFor('conv-scope')).toBeUndefined();
    expect(scopeFor({ brief: runBriefFor('conv-scope') }).files).toEqual([SUPERVISION_NOT_SPECIFIED]);
  });
});

describe('the write-stall warnings only apply when the task is expected to change files (KAI-FIX-REPORT F3)', () => {
  const CHECK_ONLY: ArchitectBrief = { goal: 'Run the test suite', files: [], avoid: [], doneChecks: ['the suite passes'], checkCommand: 'npm test' };

  it('reads a brief with no files as a task that changes nothing', () => {
    expect(briefExpectsWrites(CHECK_ONLY)).toBe(false);
    expect(briefExpectsWrites({ ...CHECK_ONLY, files: undefined })).toBe(false);
    expect(briefExpectsWrites(BRIEF)).toBe(true);
  });

  it('still expects writes when the goal or a step asks for a change, even with no files listed', () => {
    // A coding task whose Architect forgot to list files must keep the write warnings.
    expect(briefExpectsWrites({ ...CHECK_ONLY, goal: 'Fix the login bug' })).toBe(true);
    expect(briefExpectsWrites({ ...CHECK_ONLY, goal: 'Run the suite', steps: ['Add a regression test for the fix'] })).toBe(true);
    expect(briefExpectsWrites({ ...CHECK_ONLY, files: ['a.ts'] })).toBe(true);
    // A brief that only runs, checks, verifies, tests or reports does not.
    expect(briefExpectsWrites({ ...CHECK_ONLY, goal: 'Run the four test files and report' })).toBe(false);
    expect(briefExpectsWrites({ ...CHECK_ONLY, goal: 'Check the suite', steps: ['Verify each result', 'Report the outcome'] })).toBe(false);
  });

  it('lets no write warning through for a check-only brief', () => {
    expect(supervisionWriteWarningApplies(CHECK_ONLY, 'no file write in twelve tool rounds')).toBe(false);
    expect(supervisionWriteWarningApplies(CHECK_ONLY, 'no file write for ten minutes')).toBe(false);
    // Every other look reason still goes to the reviewer for this run.
    expect(supervisionWriteWarningApplies(CHECK_ONLY, 'the builder wrote its first step plan')).toBe(true);
    expect(supervisionWriteWarningApplies(CHECK_ONLY, 'the same check failed twice')).toBe(true);
  });

  it('keeps every warning for a brief that does change files', () => {
    expect(supervisionWriteWarningApplies(BRIEF, 'no file write in twelve tool rounds')).toBe(true);
    expect(supervisionWriteWarningApplies(BRIEF, 'no file write for ten minutes')).toBe(true);
  });

  it('keeps the current behaviour when the run has no brief', () => {
    expect(supervisionWriteWarningApplies(undefined, 'no file write in twelve tool rounds')).toBe(true);
    expect(supervisionWriteWarningApplies(undefined, 'no file write for ten minutes')).toBe(true);
    expect(supervisionWriteWarningApplies(undefined, 'the builder wrote its first step plan')).toBe(true);
  });
});