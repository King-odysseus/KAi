import type { AgentRunRequest, AgentRunResult, RoleRun, TaskReview } from '@kai/contracts';
import { parseRescue, rescuePrompt } from './build-rescue';
import { parseReview, reviewPrompt, reviewRoom, sizedReviewer, type TaskEvidence } from './build-review';
import { excerptSection, type Excerpt } from './crew-excerpts';
import { isUiTask, projectKindOf, seeItRule } from './see-it';
import type { TaskQueuePorts, TaskWork } from './task-queue';

/** Stands between a task's own words and the agreed brief that is attached to them. */
export const BRIEF_MARK = '\n\nThis is one task from the agreed brief below. Do only this task.\n\n';

/** The brief's summary and what it leaves out. Its lists of everything to build and prove are for the reviewer. */
function background(brief: string): string {
  return brief.split(/\n(?=## )/).filter((part, index) => index === 0 || part.startsWith('## Not included')).join('\n').trim();
}

/**
 * What the Worker is told for one task of a build. A smaller model acts on whatever it reads, so the brief is cut to
 * background, the task comes after it, and the files it may change are said before it tries any other.
 */
export function workerPrompt(task: { title: string; instructions: string; allowedFiles: readonly string[] }, excerpts: readonly Excerpt[] = [], suffix = '', limit = 20_000, symbols = ''): string {
  const [own = '', brief] = task.instructions.split(BRIEF_MARK);
  const parts = brief === undefined ? [task.instructions] : [
    'Background only, so you know what the whole change is for. Other tasks build the other parts: do not build them.',
    background(brief),
    `YOUR TASK, and the only thing to do now: ${task.title}`,
    own,
  ];
  const beforeFiles = parts.filter(Boolean).join('\n\n');
  // A UI task gets the see-it rule, and it is kept out of the cut: the Worker ends on it whatever the task text costs.
  const taskText = `${task.title}\n${task.instructions}`;
  const seeIt = isUiTask(taskText) ? seeItRule(projectKindOf(taskText)) : '';
  // A task with no brief and nothing attached is sent as it was written, plus only the advice.
  const tail = brief === undefined && !excerpts.length ? suffix : [task.allowedFiles.length ? `You may change only these files: ${task.allowedFiles.join(', ')}. Every other file belongs to another task, and KAI stops a change to it.` : '', 'A plan, if you keep one, covers this task only. Mark a step done only after you have made that change.', suffix].filter(Boolean).join('\n\n');
  const fixed = [beforeFiles, tail].filter(Boolean).join('\n\n');
  const keep = (text: string): string => (seeIt ? `${text.slice(0, Math.max(0, limit - seeIt.length - 2))}\n\n${seeIt}` : text.slice(0, limit));
  if (!excerpts.length && !symbols) return keep(fixed);
  const available = Math.max(0, limit - fixed.length - 8);
  if (!excerpts.length) return keep([beforeFiles, symbols.slice(0, available), tail].filter(Boolean).join('\n\n'));
  // Each part keeps a share: the symbols shrink first, but the excerpts never take every character.
  const symbolMin = Math.min(symbols.length, Math.floor(available * 0.25));
  const fullSection = excerptSection(excerpts, { numbered: true });
  const room = Math.min(fullSection.length, Math.max(0, available - symbolMin));
  const symbolSection = symbols.slice(0, Math.max(0, available - room));
  let section = fullSection;
  if (section.length > room) {
    const bodyRoom = Math.max(0, room - section.slice(0, section.indexOf('\n\n') + 2).length);
    section = excerptSection(excerpts.map((item) => ({ ...item, text: item.text.slice(0, bodyRoom), cut: true })), { numbered: true });
    if (section.length > room) section = section.slice(0, room);
  }
  return keep([beforeFiles, section, symbolSection, tail].filter(Boolean).join('\n\n'));
}

/** How many rounds of reading an adviser gets before it must answer. A reviewer has the change in front of it. */
const READ_ROUNDS = 6;
const REVIEW_ROUNDS = 3;
/** The most one run request carries. */
const PROMPT_LIMIT = 100_000;

export interface BuildHelperPorts {
  /** A conversation for one call, kept out of the person's list. */
  createConversation(projectId: string, title: string): Promise<string>;
  /** Read-only, and never waiting for an approval. */
  ask(request: AgentRunRequest, ownerWindowId: number): Promise<Pick<AgentRunResult, 'status' | 'output' | 'error' | 'costUsd'>>;
}

const nameOf = (role: RoleRun): string => role.apiConnection?.model ?? role.model ?? role.agent;

function evidence(work: TaskWork): TaskEvidence {
  const [instructions = '', brief = ''] = work.task.instructions.split(BRIEF_MARK);
  return {
    brief: brief || '(No brief.)',
    task: { title: work.task.title, instructions },
    diff: work.changes,
    check: work.check,
    ...(work.notes?.length ? { notes: work.notes } : {}),
  };
}

/** The second model of a build: reads a task's changes, or finds a way past a task that keeps failing. */
export function buildHelper(ports: BuildHelperPorts): Required<Pick<TaskQueuePorts, 'review' | 'advise'>> {
  /** One read-only call, with one chance to put an unreadable reply right. */
  const consult = async <T>(work: TaskWork, role: RoleRun, budgetUsd: number, title: string, prompt: string, read: (output: string) => T, rounds: number = READ_ROUNDS): Promise<{ value: T; costUsd: number | null }> => {
    const conversationId = await ports.createConversation(work.projectId, `${title}: ${work.task.title}`.slice(0, 64));
    work.onConversation?.(conversationId);
    let spent: number | null = null;
    const ask = async (text: string, toolRoundLimit: number): Promise<string> => {
      const left = budgetUsd - (spent ?? 0);
      const result = await ports.ask({
        conversationId, prompt: text.slice(0, PROMPT_LIMIT), ...role, autonomy: 'plan', freshSession: true, toolRoundLimit, focusedContext: true,
        ...(Number.isFinite(left) && left > 0 ? { maxCostUsd: Math.min(100, Math.max(0.01, left)) } : {}),
      }, work.ownerWindowId);
      if (result.costUsd !== undefined) spent = (spent ?? 0) + result.costUsd;
      // A call that was stopped still cost what it cost, so the cost travels with the failure.
      if (result.status !== 'completed' || !result.output.trim()) throw Object.assign(new Error(result.error || 'The model did not finish its reply.'), { costUsd: spent });
      return result.output;
    };
    const first = await ask(prompt, rounds);
    try {
      return { value: read(first), costUsd: spent };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      const second = await ask(`${prompt.slice(0, PROMPT_LIMIT - 5_000)}\n\nYour last reply could not be used (${why.slice(0, 300)}). Do not read anything more. Reply again with only the JSON object.\nLast reply:\n${first.slice(0, 3_000)}`, 1);
      try {
        return { value: read(second), costUsd: spent };
      } catch (again) {
        throw Object.assign(again instanceof Error ? again : new Error(String(again)), { costUsd: spent });
      }
    }
  };

  return {
    review: async (work, role, budgetUsd) => {
      const seen = evidence(work);
      const reviewer = sizedReviewer(role, seen);
      const { value, costUsd } = await consult(work, reviewer, budgetUsd, 'Review', reviewPrompt(seen, reviewRoom(reviewer)), parseReview, REVIEW_ROUNDS);
      return { ...value, model: nameOf(reviewer), costUsd } satisfies TaskReview & { costUsd: number | null };
    },
    advise: async (work, role, budgetUsd) => {
      const prompt = rescuePrompt({ ...evidence(work), failure: work.failure, problems: work.problems });
      const { value, costUsd } = await consult(work, role, budgetUsd, 'Advice', prompt, parseRescue);
      return { ...value, model: nameOf(role), costUsd };
    },
  };
}
