import type { ConversationRecord, GuidedBuildStep, TaskQueue, TaskQueueSettings, TaskQueueTask } from '@kai/contracts';
import { parseLeadIdeaProposal, type LeadIdeaProposal } from './lead-idea-proposal';

type Draft = Pick<TaskQueueTask, 'title' | 'instructions' | 'allowedFiles' | 'checkCommand'>;
type Source = { projectId: string; sourceConversationId: string; settings: TaskQueueSettings; now?: string };

const makeId = (): string => `task_${globalThis.crypto.randomUUID()}`;

/** A path that stays inside the project; anything else a model wrote is left out rather than refusing the queue. */
const insideProject = (file: string): boolean => {
  const normalized = file.replace(/\\/g, '/');
  return Boolean(normalized) && !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
};

export function guidedStepsToQueue(input: Source & { steps: readonly GuidedBuildStep[] }): TaskQueue | null {
  return queue(input, input.steps.filter((step) => step.status !== 'complete').map((step) => ({
    title: step.title,
    instructions: [step.instructions, step.acceptanceCriteria.length ? `Acceptance criteria:\n${step.acceptanceCriteria.map((text) => `- ${text}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
    allowedFiles: [],
    checkCommand: '',
  })));
}

export function leadProposalToQueue(input: Source & { proposal: LeadIdeaProposal }): TaskQueue | null {
  return queue(input, input.proposal.steps.map((step) => ({
    title: step.title,
    instructions: [step.instructions, step.why && `Why: ${step.why}`, step.doneChecks.length ? `Done checks:\n${step.doneChecks.map((text) => `- ${text}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
    allowedFiles: step.filesToEdit,
    checkCommand: step.checkCommand,
  })));
}

/** The queue the Lead chat can offer now: the steps its newest reply proposes. An older proposal is history. */
export function draftFromLead(input: { projectId: string; conversation: ConversationRecord; settings: TaskQueueSettings }): TaskQueue | null {
  const source = { projectId: input.projectId, sourceConversationId: input.conversation.id, settings: input.settings };
  const turn = input.conversation.turns.at(-1);
  const proposal = turn?.role === 'assistant' ? parseLeadIdeaProposal(turn.text) : null;
  return proposal?.status === 'proposal' && proposal.steps.length ? leadProposalToQueue({ ...source, proposal }) : null;
}

/** What is typed in the editor, made fit to save: blank lines gone and over-long text cut. */
export function tidyQueue(input: TaskQueue): TaskQueue {
  return { ...input, tasks: input.tasks.map((task) => ({ ...task, ...tidy(task) })) };
}

function tidy(task: Draft): Draft {
  return {
    title: task.title.trim().slice(0, 200),
    instructions: task.instructions.trim().slice(0, 20_000),
    allowedFiles: task.allowedFiles.map((file) => file.trim()).filter(Boolean).slice(0, 100),
    checkCommand: task.checkCommand.trim().slice(0, 1_000),
  };
}

function queue(source: Source, drafts: Draft[]): TaskQueue | null {
  const tasks = drafts.slice(0, 100).map((draft) => tidy({ ...draft, allowedFiles: draft.allowedFiles.map((file) => file.trim()).filter(insideProject) }))
    .map((draft) => ({ ...draft, title: draft.title || 'Untitled task', instructions: draft.instructions || draft.title || 'Describe this task.', id: makeId(), state: 'pending' as const, reason: null, conversationId: null }));
  if (!tasks.length) return null;
  return { schemaVersion: 1, id: makeId(), projectId: source.projectId, sourceConversationId: source.sourceConversationId, state: 'draft', settings: source.settings, tasks, currentTaskId: null, updatedAt: source.now ?? new Date().toISOString() };
}
