import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseIpcInput, type ConversationRecord, type TaskQueue } from '@kai/contracts';
import { draftFromLead, guidedStepsToQueue, tidyQueue } from '../apps/desktop/src/renderer/src/components/lead-task-queue';
import { TaskQueuePanel } from '../apps/desktop/src/renderer/src/components/TaskQueuePanel';

const settings = { agent: 'claude', execution: 'api', route: 'direct', autonomy: 'autoEdit', model: 'gateway/coding' } as const;
const step = (id: string, status: 'pending' | 'complete') => ({ id, title: `Step ${id}`, why: '', where: '', instructions: 'Add the route', acceptanceCriteria: ['It answers'], status });
const proposal = {
  status: 'proposal', title: 't', summary: 's', why: 'w', how: 'h', risks: [], simplerOption: '', learning: '', questions: [], conflicts: [],
  ideaRecord: 'idea', decisionRecord: 'decision', goalOrScopeChanged: false, briefScopeUpdate: '', planTitle: 'Plan',
  steps: [{ title: 'Add the route', why: 'needed', filesToEdit: ['src/routes.ts', '../outside.ts'], filesToRead: [], instructions: 'Add it', doneChecks: ['It answers'], checkCommand: 'npm test' }],
};
const conversation = (text: string) => ({ id: 'lead', turns: [{ id: 'a', role: 'assistant', text }] }) as unknown as ConversationRecord;
const render = (queue: TaskQueue) => renderToStaticMarkup(createElement(TaskQueuePanel, { queue, onChange: () => undefined, onApprove: () => undefined, onStop: () => undefined }));

describe('task queue from the Lead', () => {
  it('uses the latest proposal, keeping only files inside the project, and saves as it stands', () => {
    const queue = draftFromLead({ projectId: 'p', settings, conversation: conversation(`LEAD_IDEA_PROPOSAL\n${JSON.stringify(proposal)}\nEND_LEAD_IDEA_PROPOSAL`) })!;
    expect(queue.tasks).toHaveLength(1);
    expect(queue.tasks[0]).toMatchObject({ allowedFiles: ['src/routes.ts'], checkCommand: 'npm test', conversationId: null });
    expect(() => parseIpcInput('task-queue:save', { queue: tidyQueue(queue) })).not.toThrow();
  });

  it('offers nothing without steps, and leaves out finished ones', () => {
    expect(draftFromLead({ projectId: 'p', settings, conversation: conversation('Just talk.') })).toBeNull();
    expect(guidedStepsToQueue({ projectId: 'p', sourceConversationId: 'lead', settings, steps: [step('1', 'complete'), step('2', 'pending')] })!.tasks.map((task) => task.title)).toEqual(['Step 2']);
  });

  it('cannot be approved until every task has a check', () => {
    const queue = guidedStepsToQueue({ projectId: 'p', sourceConversationId: 'lead', settings, steps: [step('1', 'pending')] })!;
    expect(render(queue)).toMatch(/<button[^>]*disabled=""[^>]*>Approve and start/);
    expect(render(queue)).toContain('needs a check');
    expect(render({ ...queue, tasks: queue.tasks.map((task) => ({ ...task, checkCommand: 'npm test' })) })).not.toMatch(/<button[^>]*disabled=""[^>]*>Approve and start/);
  });
});
