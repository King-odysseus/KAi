import { z } from 'zod';
import { roleTargetSchema } from './architect';
import { BUILD_MODES } from './build-with-me';
import type { TaskQueue } from './task-queue';

/** "Build with me": one conversation that goes from a request to a checked change. See BUILD_WITH_ME_PLAN.md. */
export const BUILD_STEPS = ['describe', 'brief', 'tasks', 'build', 'report'] as const;
export type BuildStep = (typeof BUILD_STEPS)[number];

/**
 * watch: approve each edit and each task. between: pause after each task. through: work down the whole list.
 * overnight: nobody is watching; a task that cannot pass is set aside and the rest carries on.
 */
export const BUILD_PACES = ['watch', 'between', 'through', 'overnight'] as const;
export type BuildPace = (typeof BUILD_PACES)[number];

export const BUILD_ACCESS = ['ask', 'full'] as const;
export type BuildAccess = (typeof BUILD_ACCESS)[number];

/** ask: the person commits, with a button when the work is done. auto: KAI commits each task that passes. */
export const BUILD_COMMIT = ['ask', 'auto'] as const;
export type BuildCommit = (typeof BUILD_COMMIT)[number];

const projectPath = z.string().trim().min(1).max(500).refine((value) => {
  const normalized = value.replace(/\\/g, '/');
  return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
}, 'Task file paths must stay inside the project.');
const line = z.string().trim().min(1).max(500);

export const buildQuestionSchema = z.object({ text: line, options: z.array(z.string().trim().min(1).max(120)).max(5) }).strict();
export type BuildQuestion = z.infer<typeof buildQuestionSchema>;

export const buildBriefSchema = z.object({
  title: z.string().trim().min(1).max(120),
  building: z.string().trim().min(1).max(2_000),
  included: z.array(line).max(20),
  excluded: z.array(line).max(20),
  /** How the person and KAI will know it works. */
  works: z.array(line).max(20),
}).strict();
export type BuildBrief = z.infer<typeof buildBriefSchema>;

export const buildTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().min(1).max(8_000),
  files: z.array(projectPath).max(30),
  check: z.string().trim().max(1_000),
  /** The task only runs its check, such as a whole test suite, and needs a model only if that fails. */
  onlyCheck: z.boolean().optional(),
  /** KAI saw that the check runs only test files that already exist, so it may pass before any work is done. */
  weakCheck: z.boolean().optional(),
}).strict();
export type BuildTask = z.infer<typeof buildTaskSchema>;

export const buildMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['you', 'planner', 'kai']),
  text: z.string().max(20_000),
  createdAt: z.string().min(1),
}).strict();
export type BuildMessage = z.infer<typeof buildMessageSchema>;

export const buildSessionSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  projectId: z.string().min(1),
  step: z.enum(BUILD_STEPS),
  mode: z.enum(BUILD_MODES),
  cloud: roleTargetSchema.nullable(),
  pace: z.enum(BUILD_PACES),
  /** ask: KAI asks before commands. full: the build runs them without asking. */
  access: z.enum(BUILD_ACCESS).default('ask'),
  /** Per-build unattended approval mode. New builds start off. */
  runOnItsOwn: z.boolean().default(false),
  commit: z.enum(BUILD_COMMIT).default('ask'),
  messages: z.array(buildMessageSchema).max(200),
  questions: z.array(buildQuestionSchema).max(5),
  brief: buildBriefSchema.nullable(),
  tasks: z.array(buildTaskSchema).max(30),
  queueId: z.string().min(1).nullable(),
  /** The most cloud help may cost in one build, in US dollars. */
  maxHelpUsd: z.number().min(0).nullable().optional(),
  /** The conversation the Planner is working in right now, while it is. */
  planning: z.string().min(1).nullable(),
  /**
   * What the person asked for while the build was running and KAI could not act on it yet: the words are kept and
   * carried into the next task, never dropped and never used to restart the build.
   */
  queuedMessages: z.array(z.object({ id: z.string().min(1), text: z.string().max(4_000), createdAt: z.string().min(1) }).strict()).max(20).default([]),
  error: z.string().max(2_000).nullable(),
  updatedAt: z.string().min(1),
}).strict();
export type BuildSession = z.infer<typeof buildSessionSchema>;

/** What the screen shows: the session, and the queue doing the building once there is one. */
export interface BuildView {
  session: BuildSession | null;
  queue: TaskQueue | null;
}

const projectId = z.string().min(1);
export const buildProjectInputSchema = z.object({ projectId }).strict();
/** Who does the work and who helps, as chosen on the screen when a build is told to go on. */
export const buildHelpChoiceSchema = z.object({ mode: z.enum(BUILD_MODES), cloud: roleTargetSchema.nullable(), maxHelpUsd: z.number().min(0).nullable().optional() }).strict();
export type BuildHelpChoice = z.infer<typeof buildHelpChoiceSchema>;
export const buildContinueInputSchema = z.object({ projectId, pace: z.enum(BUILD_PACES).optional(), help: buildHelpChoiceSchema.optional() }).strict();
export const buildPaceInputSchema = z.object({ projectId, pace: z.enum(BUILD_PACES), access: z.enum(BUILD_ACCESS).optional(), commit: z.enum(BUILD_COMMIT).optional(), runOnItsOwn: z.boolean().optional() }).strict();
export const buildSendInputSchema = z.object({
  projectId,
  text: z.string().trim().min(1).max(8_000),
  mode: z.enum(BUILD_MODES),
  cloud: roleTargetSchema.nullable(),
}).strict();
export const buildApproveBriefInputSchema = z.object({ projectId, brief: buildBriefSchema }).strict();
export const buildApproveTasksInputSchema = z.object({
  projectId,
  tasks: z.array(buildTaskSchema).min(1).max(30),
  mode: z.enum(BUILD_MODES),
  cloud: roleTargetSchema.nullable(),
  pace: z.enum(BUILD_PACES),
  access: z.enum(BUILD_ACCESS).optional(),
  commit: z.enum(BUILD_COMMIT).optional(),
  maxHelpUsd: z.number().min(0).nullable().optional(),
}).strict();
/**
 * retry: try a task again. skip: leave it and go on. undo: put its files back as they were before it.
 * accept: take work the review objected to. bring-back: restore work that was put back. skip-review: stop waiting for a review.
 * commit: commit the work of every task that passed and is not committed yet.
 * claim: the person writes this task themselves. judge: check and review what they wrote.
 */
export const BUILD_TASK_ACTIONS = ['retry', 'skip', 'undo', 'accept', 'bring-back', 'skip-review', 'commit', 'claim', 'judge'] as const;
export type BuildTaskAction = (typeof BUILD_TASK_ACTIONS)[number];
/** What the person alters before a task is tried again: its check, or something to add to it. */
export const buildTaskChangeSchema = z.object({
  check: z.string().trim().min(1).max(1_000).optional(),
  note: z.string().trim().min(1).max(2_000).optional(),
}).strict();
export type BuildTaskChange = z.infer<typeof buildTaskChangeSchema>;
export const buildExplainInputSchema = z.object({ projectId, taskId: z.string().min(1) }).strict();
export const buildTaskActionInputSchema = z.object({ projectId, taskId: z.string().min(1), action: z.enum(BUILD_TASK_ACTIONS), change: buildTaskChangeSchema.optional(), help: buildHelpChoiceSchema.optional() }).strict();
export type BuildSendInput = z.infer<typeof buildSendInputSchema>;
export type BuildApproveBriefInput = z.infer<typeof buildApproveBriefInputSchema>;
export type BuildApproveTasksInput = z.infer<typeof buildApproveTasksInputSchema>;
