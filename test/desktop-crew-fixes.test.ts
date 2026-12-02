import { describe, expect, it } from 'vitest';
import { createDefaultCrewConfig, createDefaultSettings, crewConfigSchema, crewRunSchema } from '@kai/contracts';
import type { CrewRun } from '@kai/contracts';
import { decideApproval, guideCrewRun, requestApprovals, shouldEscalate, escalatedRole, projectConventions, taskBrief } from '../apps/desktop/src/main/crew-engine';
import { applyLocalTaskSplits, scopeFromTask } from '../apps/desktop/src/main/crew-runner';
import { ChangeGuard } from '../apps/desktop/src/main/change-guard';
import { awayPrompt, coveragePrompt, parsePlan, planPrompt, reviewRolePrompt, stuckPrompt } from '../apps/desktop/src/main/crew-prompts';

const T0 = '2026-12-02T10:00:00.000Z';

function run(): CrewRun {
  const config = crewConfigSchema.parse(createDefaultCrewConfig('claude', 'codex'));
  return crewRunSchema.parse({
    schemaVersion: 1, id: 'crew-test', projectId: 'project-test', goal: 'Build the project', status: 'running', config,
    tasks: [], feed: [], startedAt: T0, updatedAt: T0,
  });
}

describe('Crew decision and guidance context', () => {
  it('keeps successive guidance out of the goal and preserves every note', () => {
    const start = run();
    const first = guideCrewRun(start, 'Do not add Flowbite React.', T0);
    const second = guideCrewRun(first, 'Keep the existing shadcn/ui components.', T0);
    expect(second.goal).toBe(start.goal);
    expect(second.guidanceNotes).toEqual(['Do not add Flowbite React.', 'Keep the existing shadcn/ui components.']);
    let long = start;
    for (let index = 0; index < 42; index += 1) long = guideCrewRun(long, `Guidance note ${index}`, T0);
    expect(long.guidanceNotes).toHaveLength(40);
    expect(long.guidanceNotes?.[0]).toBe('Guidance note 2');
  });

  it('puts old saved approval statuses and free text into planning, build and review prompts', () => {
    const base = run();
    const decided = {
      ...base,
      approvals: [
        { id: 'a1', what: 'Flowbite React', why: 'New UI package', status: 'declined' as const },
        { id: 'a2', what: 'Add tests', why: '', status: 'approved' as const },
      ],
      guidanceNotes: ['Use the project UI kit.'],
      tasks: [{
        id: 'card', title: 'Configure UI checks', role: 'builder', description: 'Change only: src/check config.ts. Read the existing config and add the named check.',
        acceptance: ['The check is configured'], dependsOn: [], status: 'backlog' as const, round: 0, reviews: [], designRef: null,
        createdBy: 'lead' as const, proposed: false, assignedTo: null, files: [], phase: null, checkpoint: null, costUsd: 0,
        tier: null, escalated: false, note: '', updatedAt: T0,
      }],
    } as CrewRun;
    const planner = planPrompt(decided.goal, decided.config, '', decided);
    const builder = taskBrief(decided, 'card');
    const reviewer = reviewRolePrompt('reviewer', decided, decided.tasks[0]!);
    for (const prompt of [planner, builder, reviewer]) {
      expect(prompt).toContain('What the person decided');
      expect(prompt).toContain('Do not add or do this, even if a task description says to: Flowbite React');
      expect(prompt).toContain('Use the project UI kit.');
    }
    expect(builder).toContain('UI library, styling approach and stack already used by this project');
    expect(builder).toContain('Change only file list is the task scope');
  });

  it('omits a conflicting remembered UI-kit convention when the project brief names its kit', () => {
    expect(projectConventions('Use Flowbite React for all new pages.\nKeep commits small.', 'The project uses shadcn/ui.'))
      .toBe('Keep commits small.');
    expect(projectConventions('Use Flowbite React for all new pages.', '{"dependencies":{"@mui/material":"5"}}')).toBe('');
  });

  it('records approval answers without adding them to the bounded goal', () => {
    const waiting = crewRunSchema.parse({
      ...run(), status: 'needsYou', approvals: [{ id: 'approval-1', what: 'Flowbite React', why: 'New UI package', status: 'pending' }],
    });
    const declined = decideApproval(waiting, 'approval-1', false, T0);
    expect(declined.goal).toBe(waiting.goal);
    expect(declined.approvals[0]?.status).toBe('declined');
    expect(declined.guidanceNotes?.join('\n')).toContain('Do not add or do this');
  });

  it('keeps the newest plan approvals and every declined answer', () => {
    const base = run();
    const approvals = Array.from({ length: 45 }, (_, index) => ({
      id: `approval-${index}`, what: `Plan item ${index}`, why: '', status: index === 2 ? 'declined' as const : 'approved' as const,
    }));
    const bounded = requestApprovals({ ...base, approvals }, [{ what: 'New plan item', why: '' }], T0);
    expect(bounded.approvals).toHaveLength(40);
    expect(bounded.approvals.some((item) => item.id === 'approval-2' && item.status === 'declined')).toBe(true);
    expect(bounded.approvals[0]?.what).toBe('Plan item 2');
    expect(bounded.approvals.at(-1)?.what).toBe('New plan item');
  });
});

describe('Crew file scope and local models', () => {
  it('replaces oversized cards in place and rewrites downstream dependencies to every replacement', () => {
    const plan = [
      { id: 'setup', title: 'Set up', role: 'builder', description: '', acceptance: ['Ready'], dependsOn: [], designRef: null, phase: null },
      { id: 'large-ui', title: 'Large UI', role: 'builder', description: '', acceptance: ['UI'], dependsOn: ['setup'], designRef: null, phase: null },
      { id: 'test-ui', title: 'Test UI', role: 'builder', description: '', acceptance: ['Test'], dependsOn: ['large-ui'], designRef: null, phase: null },
      { id: 'large-api', title: 'Large API', role: 'builder', description: '', acceptance: ['API'], dependsOn: ['setup'], designRef: null, phase: null },
      { id: 'finish', title: 'Finish', role: 'builder', description: '', acceptance: ['Done'], dependsOn: ['large-api', 'test-ui'], designRef: null, phase: null },
    ];
    const split = [
      { ...plan[1]!, id: 'large-ui-part-1', title: 'UI part 1', dependsOn: [] },
      { ...plan[1]!, id: 'large-ui-part-2', title: 'UI part 2', dependsOn: [] },
      { ...plan[3]!, id: 'large-api-part-1', title: 'API part 1', dependsOn: [] },
      { ...plan[3]!, id: 'large-api-part-2', title: 'API part 2', dependsOn: [] },
    ];
    const result = applyLocalTaskSplits(plan, [plan[1]!, plan[3]!], split);
    expect(result.map((task) => task.id)).toEqual(['setup', 'large-ui-part-1', 'large-ui-part-2', 'test-ui', 'large-api-part-1', 'large-api-part-2', 'finish']);
    expect(result[1]?.dependsOn).toEqual(['setup']);
    expect(result[2]?.dependsOn).toEqual(['setup']);
    expect(result[3]?.dependsOn).toEqual(['large-ui-part-1', 'large-ui-part-2']);
    expect(result[4]?.dependsOn).toEqual(['setup']);
    expect(result[5]?.dependsOn).toEqual(['setup']);
    expect(result[6]?.dependsOn).toEqual(['large-api-part-1', 'large-api-part-2', 'test-ui']);
  });

  it('parses explicit semicolon-delimited paths with spaces, parentheses and brackets', () => {
    expect(scopeFromTask({ description: 'Change only: src/Display Panel (new) [x].tsx; packages/a b.ts. Read those files and add the setting.' }))
      .toEqual({ allowedFiles: ['src/Display Panel (new) [x].tsx', 'packages/a b.ts'], checkCommand: null });
    const guard = new ChangeGuard(true, ['src/Display Panel (new) [x].tsx']);
    expect(guard.unagreedChanges('write_file', { path: 'src/Display Panel (new) [x].tsx' })).toEqual([]);
    expect(guard.changesAreInScope('write_file', { path: 'src/Display Panel (new) [x].tsx' })).toBe(true);
    expect(guard.unagreedChanges('write_file', { path: 'src/other.ts' })).toEqual(['src/other.ts']);
  });

  it('uses settings to recognize a gateway on the person\'s hardware and avoids escalating to it', () => {
    const settings = createDefaultSettings();
    settings.gatewayOwnHardware = true;
    settings.gatewayAwayUrl = 'https://relay.example/v1';
    const config = createDefaultCrewConfig();
    const roles = config.roles.map((role) => role.id === 'builder' || role.id === 'lead'
      ? { ...role, execution: 'api' as const, api: { provider: 'openai-compatible' as const, model: 'gateway/coding' } }
      : role);
    const localConfig = crewConfigSchema.parse({ ...config, roles, savings: { ...config.savings, localFirst: true, escalateAfter: 1 } });
    const builder = localConfig.roles.find((role) => role.id === 'builder')!;
    expect(shouldEscalate(localConfig, builder, 2, settings)).toBe(true);
    expect(escalatedRole(localConfig, builder, settings)).toBeNull();
    expect(planPrompt('Build it', localConfig, '', { tasks: [], approvals: [] }, null, settings)).toContain('small local model');
  });

  it('keeps a 200-card plan intact', () => {
    const plan = { tasks: Array.from({ length: 200 }, (_, index) => ({
      id: `task-${index}`, title: `Task ${index}`, role: 'builder', description: `Change only: src/file-${index}.ts. Read it and add one change.`, acceptance: ['The behavior is present'],
    })) };
    expect(parsePlan(JSON.stringify(plan))).toHaveLength(200);
  });

  it('puts local microtask rules into Lead retry, coverage and review prompts', () => {
    const config = run().config;
    const local = crewRunSchema.parse({
      ...run(),
      config: { ...config, roles: config.roles.map((role) => role.id === 'builder' ? { ...role, execution: 'api', api: { provider: 'ollama', model: 'qwen3-coder' } } : role) },
      approvals: [{ id: 'a1', what: 'Flowbite React', why: '', status: 'declined' }],
      guidanceNotes: ['Keep the existing UI library.'],
      tasks: [{
        id: 'one', title: 'Small task', role: 'builder', description: 'Change only: src/one.ts. Read it and add one function.', acceptance: ['Function exists'],
        dependsOn: [], status: 'needsYou', round: 1, reviews: [], designRef: null, createdBy: 'lead', proposed: false, assignedTo: null, files: [], phase: null,
        checkpoint: null, costUsd: 0, tier: null, escalated: false, note: 'retry', updatedAt: T0,
      }],
    });
    const microtask = 'roughly 100 to 150 new lines at most';
    expect(stuckPrompt(local, local.tasks[0]!)).toContain(microtask);
    expect(coveragePrompt(local)).toContain('without a task-count cap');
    expect(reviewRolePrompt('reviewer', local, local.tasks[0]!)).toContain('Any retry or send-back asks for just one small fix');
    for (const prompt of [stuckPrompt(local, local.tasks[0]!), coveragePrompt(local), reviewRolePrompt('reviewer', local, local.tasks[0]!), awayPrompt(local, local.tasks[0]!)]) {
      expect(prompt).toContain('Do not add or do this, even if a task description says to: Flowbite React');
      expect(prompt).toContain('Keep the existing UI library.');
    }
  });
});
