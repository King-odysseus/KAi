import { jsonrepair } from 'jsonrepair';
import { z } from 'zod';
import { buildBriefSchema, buildQuestionSchema, buildTaskSchema, type BuildBrief, type BuildSession } from '@kai/contracts';

/** What the Planner is being asked for: questions or a brief, or the list of tasks for an agreed brief. */
export type PlannerStage = 'brief' | 'tasks';

const START = 'BUILD_REPLY';
const END = 'END_BUILD_REPLY';
const HISTORY_CHARS = 8_000;
export interface TaskListConcern {
  title: string;
  reason: string;
}

const BRIEF_SHAPE = `{
  "say": "one or two plain sentences to the person",
  "questions": [{"text": "a question", "options": ["short answer", "another"]}],
  "brief": null or {"title": "short name", "building": "what is being built", "included": ["..."], "excluded": ["..."], "works": ["how we will know it works"]},
  "notes": ["a lasting fact about this project worth knowing next time, such as where things are or how it is tested"]
}`;
const TASKS_SHAPE = `{
  "say": "one or two plain sentences to the person",
  "tasks": [{"title": "one small step", "instructions": "exactly what to change and why", "files": ["project-relative path"], "check": "a command", "onlyCheck": false}],
  "notes": ["a lasting fact about this project worth knowing next time, such as where things are or how it is tested"]
}`;

export function plannerPrompt(session: Pick<BuildSession, 'messages' | 'brief'>, stage: PlannerStage, known: readonly string[] = [], localModel = false): string {
  const history: string[] = [];
  let used = 0;
  // The newest messages matter most, so they are kept when there is not room for all of them.
  for (const message of [...session.messages].reverse()) {
    const text = `${message.role === 'you' ? 'Person' : message.role === 'planner' ? 'You' : 'KAI'}: ${message.text.slice(0, 3_000)}`;
    if (history.length && used + text.length > HISTORY_CHARS) break;
    history.unshift(text);
    used += text.length;
  }
  const rules = stage === 'brief'
    ? [
      'Your job now: understand what the person wants.',
      'Ask only questions whose answers change what gets built, at most three, each with two to four short options where that is natural.',
      'While anything is still open, ask and set "brief" to null. Once nothing is, return no questions and the one-page brief.',
      'When a brief already exists and the person asks for a change, return the whole corrected brief.',
      `Shape:\n${BRIEF_SHAPE}`,
    ]
    : [
      'Your job now: split the agreed brief into the fewest small tasks that build it, in order, at most twelve.',
      'Each task is one small change a smaller model can finish without guessing: say exactly what to change and why, and name at most three files it may change. Split broad tasks into smaller steps.',
      ...(localModel ? ['This plan will be made by a local model: make the boundaries especially simple. Prefer one behavior and one or two files per task, keep each instruction to one short paragraph, and use ordered dependencies only when a later task needs an earlier change. Do not merge investigation, implementation, and cleanup into one task.'] : []),
      'Before returning the list, check every task against these limits: one outcome, at most three files, a targeted real check, and no unrelated follow-up hidden in its instructions. If any task breaks a limit, split it before answering.',
      'Each task has one check: a command this project really has, which fails before the task and passes after it. Read the project to find it. Never invent a command.',
      'A task that only runs a whole test suite or a build, to confirm earlier tasks, sets "onlyCheck" to true: KAI runs it itself and calls a model only if it fails. Every other task sets it to false.',
      'A check that already passes proves nothing. When no existing test would fail, make writing that test part of the task, name the test file in "files", and make the check run it. A test file that passes today still passes if the task adds nothing to it, so give such a task a new test file of its own.',
      'If a task cannot be checked, use the closest real check (a build or a type check) and say so in "say".',
      `Shape:\n${TASKS_SHAPE}`,
    ];
  return [
    'You are the Planner in KAI\'s "Build with me". Do not edit files and do not run anything that changes them.',
    stage === 'brief'
      ? 'Be quick: the person is waiting. Search first, then read only the few parts you need, no more than about six files. You do not have to understand the whole project to ask a good question; what you cannot tell, ask.'
      : 'Be efficient: use find_definition and find_usages for names you know, search for the rest, and read only the parts the tasks depend on, never a whole large file. Stop reading as soon as you can name the files and the check.',
    'Speak plainly and briefly to someone who is learning.',
    ...rules,
    known.length ? `What you noted about this project earlier. It may be out of date, so check what matters, and do not read again what you can rely on:\n- ${known.join('\n- ')}` : '',
    session.brief ? `The brief so far:\n${JSON.stringify(session.brief)}` : 'There is no brief yet.',
    `The conversation so far:\n${history.join('\n\n')}`,
    `Reply with only one JSON object between a line "${START}" and a line "${END}". Do that even if you are told to stop reading and sum up.`,
  ].filter(Boolean).join('\n\n').slice(0, 20_000);
}

/** Asks for one focused repair of a task list without reopening project research. */
export function reviseTasksPrompt(previous: string, concerns: readonly TaskListConcern[]): string {
  return [
    'You are revising a Build with me task list. Do not read the project or add scope.',
    'Return the whole corrected task list in the same JSON shape. Change only what these concerns require; split broad tasks into the smallest independently checkable steps that still cover the agreed work. Keep the agreed work and order, avoid duplicate work, and keep each instruction to one focused paragraph under 1,200 characters.',
    `Shape:\n${TASKS_SHAPE}`,
    `Concerns:\n${concerns.map(({ title, reason }) => `- “${title}”: ${reason}`).join('\n')}`,
    `Last reply:\n${previous.slice(0, 8_000)}`,
    `Reply with only one JSON object between a line "${START}" and a line "${END}".`,
  ].join('\n\n');
}

const text = z.string().transform((value) => value.trim());
/** A few short facts. Anything else in their place is ignored: they are never worth failing a reply for. */
const notes = z.array(z.string()).optional().catch(undefined)
  .transform((value) => (value ?? []).map((note) => note.trim().slice(0, 200)).filter(Boolean).slice(0, 8));
const briefReply = z.object({
  say: text.optional().default(''),
  notes,
  questions: z.array(buildQuestionSchema.partial({ options: true })).max(5).optional().default([]),
  brief: buildBriefSchema.partial({ excluded: true, included: true, works: true }).nullable().optional().default(null),
});
const tasksReply = z.object({
  say: text.optional().default(''),
  notes,
  tasks: z.array(buildTaskSchema.partial({ files: true, check: true })).min(1).max(30),
});

export interface PlannerReply {
  say: string;
  questions: Array<z.infer<typeof buildQuestionSchema>>;
  brief: BuildBrief | null;
  tasks: Array<z.infer<typeof buildTaskSchema>>;
  notes: string[];
}

/** Reads the Planner's reply, forgiving how a model wraps its JSON but not what must be in it. */
export function parsePlannerReply(output: string, stage: PlannerStage): PlannerReply {
  const marked = new RegExp(`${START}\\s*([\\s\\S]*?)\\s*${END}`).exec(output)?.[1];
  const open = output.indexOf('{');
  const close = output.lastIndexOf('}');
  const body = (marked ?? (open >= 0 && close > open ? output.slice(open, close + 1) : '')).replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!body.trim()) throw new Error('The reply had no JSON object in it.');
  const value: unknown = JSON.parse(jsonrepair(body));
  if (stage === 'tasks') {
    const reply = tasksReply.parse(value);
    return { say: reply.say, notes: reply.notes, questions: [], brief: null, tasks: reply.tasks.map((task) => ({ ...task, files: task.files ?? [], check: task.check ?? '' })) };
  }
  const reply = briefReply.parse(value);
  const questions = reply.questions.map((question) => ({ text: question.text, options: question.options ?? [] }));
  // An open question comes before anything else, whatever else the reply holds.
  const brief = !questions.length && reply.brief
    ? { ...reply.brief, included: reply.brief.included ?? [], excluded: reply.brief.excluded ?? [], works: reply.brief.works ?? [] }
    : null;
  if (!questions.length && !brief) throw new Error('The reply had neither questions nor a brief.');
  return { say: reply.say, notes: reply.notes, questions, brief, tasks: [] };
}

/** The brief as the file the project keeps, and as the memory every task starts from. */
export function briefMarkdown(brief: BuildBrief): string {
  const list = (title: string, items: readonly string[]): string => (items.length ? `\n## ${title}\n\n${items.map((item) => `- ${item}`).join('\n')}\n` : '');
  return `# ${brief.title}\n\n${brief.building}\n${list('Included', brief.included)}${list('Not included', brief.excluded)}${list('How we will know it works', brief.works)}`;
}
