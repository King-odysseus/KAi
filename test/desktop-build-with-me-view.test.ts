import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDefaultSettings, parseIpcInput, runsOnOwnHardware, type PersistedEvent, type TaskQueue } from '@kai/contracts';
import { activityLine, elapsed } from '../apps/desktop/src/renderer/src/components/use-run-activity';
import { answersText, briefOfDraft, cloudChoices, cloudKey, helpLimitOptions, limitCannotCount, typedAmount } from '../apps/desktop/src/renderer/src/components/build-with-me';
import { QueueCard, TasksCard } from '../apps/desktop/src/renderer/src/components/BuildWithMeSteps';
import { BuildTaskWatch } from '../apps/desktop/src/renderer/src/components/BuildTaskWatch';

const task = { title: 'Add the field', instructions: 'Add it.', files: [], check: '' };
const nothing = () => undefined;
const tasksCard = (check: string, blocked: string | null = null) => renderToStaticMarkup(createElement(TasksCard, { tasks: [{ ...task, check }], pace: 'between', busy: false, blocked, onChange: nothing, onPace: nothing, onApprove: nothing, children: null }));
const queue = (state: TaskQueue['state'], second: 'pending' | 'parked'): TaskQueue => ({
  schemaVersion: 1, id: 'q', projectId: 'p', sourceConversationId: 's', state, currentTaskId: null, updatedAt: 'now',
  settings: { agent: 'claude', execution: 'api', route: 'direct', autonomy: 'autoEdit' },
  tasks: ['passed', second].map((value, index) => ({ id: `t${index}`, title: `Task ${index + 1}`, instructions: 'i', allowedFiles: [], checkCommand: 'npm test', state: value as 'passed', reason: value === 'parked' ? 'The check still fails.' : null, conversationId: `c${index}` })),
});
const queueCard = (value: TaskQueue, report: boolean) => renderToStaticMarkup(createElement(QueueCard, { queue: value, report, busy: false, onContinue: nothing, onAction: nothing, onOpenConversation: nothing, onReviewChanges: nothing }));

describe('the Build with me screen', () => {
  it('takes any spending limit, and says when one cannot be counted', () => {
    expect(helpLimitOptions('250').map((option) => option.value)).toEqual(['1', '3', '10', '25', '250', 'none', 'other']);
    expect(helpLimitOptions('none').map((option) => option.value)).toEqual(['1', '3', '10', '25', 'none', 'other']);
    expect(parseIpcInput('build:continue', { projectId: 'p', help: { mode: 'cloud', cloud: null, maxHelpUsd: null } })).toMatchObject({ help: { maxHelpUsd: null } });
    expect(typedAmount(' $1,500.50 ')).toBe('1500.5');
    for (const text of ['', 'lots', '-4', '1.234']) expect(typedAmount(text)).toBeNull();
    expect(parseIpcInput('build:continue', { projectId: 'p', help: { mode: 'cloud', cloud: null, maxHelpUsd: 25_000 } })).toMatchObject({ help: { maxHelpUsd: 25_000 } });
    expect(limitCannotCount({ execution: 'cli', agent: 'codex' })).toBe(true);
    expect(limitCannotCount({ execution: 'cli', agent: 'claude' })).toBe(false);
    expect(limitCannotCount({ execution: 'api', agent: 'claude' })).toBe(false);
  });

  it('cannot start a task that has no check', () => {
    expect(tasksCard('')).toMatch(/<button[^>]*disabled=""[^>]*>Approve and start/);
    expect(tasksCard('npm test')).not.toMatch(/<button[^>]*disabled=""[^>]*>Approve and start/);
    expect(tasksCard('npm test', 'No cloud model is chosen.')).toContain('No cloud model is chosen.');
  });

  it('waits to be told between tasks, and says plainly what needs you', () => {
    expect(queueCard(queue('paused', 'pending'), false)).toContain('Continue to the next task');
    const report = queueCard(queue('parked', 'parked'), true);
    expect(report).toContain('1 of 2 passed · 1 needs you');
    expect(report).toContain('Try again');
    expect(report).toContain('Skip it');
    expect(report).toContain('The check still fails.');
  });

  it('never offers your own hardware as the cloud model', () => {
    const settings = { ...createDefaultSettings(), gatewayOwnHardware: true, gatewayAwayUrl: 'https://gateway.example/v1', gatewayCredentialId: 'gateway-key' };
    const choices = cloudChoices(settings, ['gateway-key', 'provider.deepseek'], []);
    expect(choices.length).toBeGreaterThan(0);
    for (const choice of choices) expect(runsOnOwnHardware(choice.target, settings)).toBe(false);
  });

  it('sends only the questions that were answered, and tidies an edited brief', () => {
    expect(answersText([{ text: 'Who?', options: [] }, { text: 'Where?', options: [] }], { 1: ' Here ' })).toBe('Where?\nHere');
    expect(briefOfDraft({ title: ' T ', building: 'B', included: '- one\n\n* two', excluded: '', works: '' }).included).toEqual(['one', 'two']);
  });
});

describe('what a run is doing', () => {
  const event = (value: Record<string, unknown>) => value as unknown as PersistedEvent;

  it('is said in a few words', () => {
    expect(activityLine(event({ type: 'tool.call', status: 'started', name: 'read_file', input: { path: 'src/app.js' } }))).toBe('Reading src/app.js');
    expect(activityLine(event({ type: 'tool.call', status: 'completed', name: 'read_file', input: {} }))).toBeNull();
    expect(elapsed(125_000)).toBe('2 min 5 s');
  });

  it('offers each model a cloud provider has, so a quicker one can be picked', () => {
    const settings = createDefaultSettings();
    const choices = cloudChoices(settings, ['provider.deepseek'], []);
    expect(new Set(choices.map((choice) => choice.key)).size).toBe(choices.length);
    expect(choices.filter((choice) => choice.target.api?.provider === 'deepseek').length).toBeGreaterThan(1);
    expect(cloudKey(choices[0]!.target)).toBe(choices[0]!.key);
  });
});

describe('watching a build task', () => {
  it('shows the task inside Build with me, with a way back and a separate way to the workspace', () => {
    const html = renderToStaticMarkup(createElement(BuildTaskWatch, { conversationId: 'c1', title: 'Add the field', running: true, onBack: nothing, onOpenInWorkspace: nothing }));
    expect(html).toContain('Back to the build');
    expect(html).toContain('Add the field');
    expect(html).toContain('Working');
    expect(html).toContain('Workspace');
  });
});
