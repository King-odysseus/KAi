import { describe, expect, it } from 'vitest';
import { createDefaultCrewConfig, crewConfigSchema, crewRunSchema } from '@kai/contracts';
import type { CrewRun, TeamPart } from '@kai/contracts';
import { addTasks, taskBrief } from '../apps/desktop/src/main/crew-engine';
import { reviewPrompt } from '../apps/desktop/src/main/crew-prompts';
import { buildStepPrompt } from '../apps/desktop/src/main/team-plan';

const T0 = '2026-11-01T10:00:00.000Z';

function crewRunWith(title: string, description: string, goal = 'Build Zeta Log'): CrewRun {
  const config = crewConfigSchema.parse(createDefaultCrewConfig('claude', 'codex'));
  const base = crewRunSchema.parse({ schemaVersion: 1, id: 'run_1', projectId: 'p1', goal, status: 'running', config, tasks: [], feed: [], startedAt: T0, updatedAt: T0 });
  return addTasks(base, [{ id: 'task', title, role: 'builder', description, acceptance: ['It works'] }], T0).run;
}

function step(role: TeamPart['role'], title: string, prompt: string): TeamPart {
  return { id: 'part', title, role, prompt, dependsOn: [], paths: [] };
}

describe('see-it in Crew and the team workflow', () => {
  it('gives the Crew builder the rule for UI work, from its words or its files', () => {
    const ui = crewRunWith('Login page', 'Add a sign-in button to the form.');
    expect(taskBrief(ui, 'task')).toContain('This task is UI work');
    expect(taskBrief(ui, 'task')).toContain('SEEN:');

    const byFile: CrewRun = { ...ui, tasks: ui.tasks.map((task) => ({ ...task, title: 'Wire the sign-in', description: 'Connect the form.', files: ['src/Login.tsx'] })) };
    expect(taskBrief(byFile, 'task')).toContain('This task is UI work');

    const server = crewRunWith('Log schema', 'Add a migration for the log table.');
    expect(taskBrief(server, 'task')).not.toContain('This task is UI work');
  });

  it('gives the Crew reviewer the SEEN rule for UI work only', () => {
    const ui = crewRunWith('Settings page', 'Add a dark mode toggle.');
    const prompt = reviewPrompt(ui, ui.tasks[0]!, 'done');
    expect(prompt).toContain('must carry a "SEEN:" line');
    expect(prompt).toContain('Open the change in the browser and look at it');

    const server = crewRunWith('Rate limiter', 'Reject more than 100 requests per key per minute.');
    expect(reviewPrompt(server, server.tasks[0]!, 'done')).not.toContain('must carry a "SEEN:" line');
  });

  it('gives team editing parts the rule and read-only parts nothing', () => {
    const goal = 'Build the settings page';
    expect(buildStepPrompt(goal, step('frontend', 'Style the settings page', 'Add a dark mode toggle button.'), undefined)).toContain('This task is UI work');
    expect(buildStepPrompt(goal, step('codeReviewer', 'Review the settings page', 'Check the dark mode toggle button.'), undefined)).not.toContain('This task is UI work');
    expect(buildStepPrompt('Add a rate limiter', step('backend', 'Rate limit', 'Reject more than 100 requests per key per minute.'), undefined)).not.toContain('This task is UI work');
  });
});
