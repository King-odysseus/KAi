import { z } from 'zod';
import { agentIdSchema, autonomyModeSchema, executionModeSchema, routeModeSchema } from './primitives';
import { apiConnectionSchema } from './architect';
import { cliModelNameSchema } from './domain';

const projectPath = z.string().trim().min(1).max(2_000).refine((value) => {
  const normalized = value.replace(/\\/g, '/');
  return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
}, 'Task file paths must stay inside the project.');

/** How one role's model is asked for in a run. */
export const roleRunSchema = z.object({
  agent: agentIdSchema,
  execution: executionModeSchema,
  route: routeModeSchema,
  model: cliModelNameSchema.optional(),
  apiConnection: apiConnectionSchema.optional(),
}).strict();
export type RoleRun = z.infer<typeof roleRunSchema>;

export const taskQueueSettingsSchema = z.object({
  agent: agentIdSchema,
  execution: executionModeSchema,
  route: routeModeSchema,
  autonomy: autonomyModeSchema,
  model: cliModelNameSchema.optional(),
  apiConnection: apiConnectionSchema.optional(),
  /** Stop after each task that passes and wait to be told to go on. */
  pauseBetween: z.boolean().optional(),
  /** Steps in when a task keeps failing: advice first, then it does the task. Absent: the task waits for the person. */
  rescue: roleRunSchema.nullable().optional(),
  /** Reads the changes against the brief before a task counts as done. */
  reviewer: roleRunSchema.nullable().optional(),
  /** Asked when the reviewer cannot be reached or its reply cannot be read. */
  backupReviewer: roleRunSchema.nullable().optional(),
  /** A second reader for a task the rescue model wrote itself, so it is not only judged by the model that made it. */
  takeoverReviewer: roleRunSchema.nullable().optional(),
  /** Nobody is watching: set a task aside and carry on, and never wait for an answer. */
  unattended: z.boolean().optional(),
  /** Work on a new Git branch named after this, so nothing lands on the branch the person was on. */
  ownBranch: z.string().max(200).optional(),
  /** KAI commits each task that passes, on the build's own branch. It never pushes. */
  autoCommit: z.boolean().optional(),
  /** The most to spend on rescue and review across the queue, in US dollars. Null: no limit. */
  maxHelpUsd: z.number().min(0).nullable().optional(),
}).strict();

export const taskReviewSchema = z.object({
  verdict: z.enum(['pass', 'changes', 'unavailable']),
  summary: z.string().max(2_000),
  problems: z.array(z.string().max(500)).max(10),
  model: z.string().max(200),
}).strict();
export type TaskReview = z.infer<typeof taskReviewSchema>;

export const taskHelpSchema = z.object({
  kind: z.enum(['advice', 'takeover']),
  model: z.string().max(200),
  summary: z.string().max(2_000),
  /** What the helper thinks is wrong. */
  suspect: z.enum(['code', 'test', 'check', 'task']).nullable(),
  costUsd: z.number().min(0).nullable(),
}).strict();
export type TaskHelp = z.infer<typeof taskHelpSchema>;

export const TASK_STATES = ['pending', 'running', 'passed', 'parked', 'needs-look', 'set-aside', 'skipped', 'undone'] as const;

export const taskCheckpointSchema = z.object({ ref: z.string().min(1), untracked: z.array(z.string()), createdAt: z.string().min(1) }).strict();
export const taskQueueTaskSchema = z.object({
  id: z.string().min(1), title: z.string().trim().min(1).max(200), instructions: z.string().trim().min(1).max(20_000),
  allowedFiles: z.array(projectPath).max(100), checkCommand: z.string().trim().max(1_000),
  /**
   * needs-look: its check passes but the review objects, so the changes are kept for the person to judge.
   * set-aside: failed in an unattended build and passed over. skipped: the person chose to. undone: its changes were put back.
   */
  state: z.enum(TASK_STATES), reason: z.string().max(2_000).nullable(),
  attempts: z.number().int().min(0).optional(),
  /** How long the task has taken and what its cloud help and reviews have cost, over every try. */
  seconds: z.number().int().min(0).optional(),
  costUsd: z.number().min(0).optional(),
  /** The task only runs its check; a model is needed only if that fails. */
  onlyCheck: z.boolean().optional(),
  /** What KAI is doing about a task while no model is visibly working on it. */
  busyWith: z.object({ kind: z.enum(['check', 'advice', 'review']), label: z.string().max(300), since: z.string().min(1) }).strict().nullable().optional(),
  /** Said when the task's check cannot show much, for example because it passed before any work was done. */
  checkNote: z.string().max(500).nullable().optional(),
  review: taskReviewSchema.nullable().optional(),
  help: z.array(taskHelpSchema).max(10).optional(),
  /** The files as they were before the task, so it can be undone. */
  checkpoint: taskCheckpointSchema.nullable().optional(),
  changedFiles: z.array(z.string().max(2_000)).max(200).optional(),
  /** Files that already had uncommitted changes when the task first started, which KAI does not commit for the person. */
  dirtyBefore: z.array(z.string().max(2_000)).max(5_000).optional(),
  /** The commit this task's work went into. */
  commit: z.object({ hash: z.string().min(1).max(64), message: z.string().max(300), files: z.array(z.string().max(2_000)).max(2_000) }).strict().nullable().optional(),
  /** Why the work was not committed. */
  commitNote: z.string().max(1_000).nullable().optional(),
  /** What reviews and cloud help said on earlier tries, which a new try would otherwise erase. */
  earlier: z.array(z.string().max(2_000)).max(12).optional(),
  /** Work that was put back, kept so it can be brought back: the files, and what each task's state was with them. */
  savedWork: z.object({
    from: taskCheckpointSchema,
    to: taskCheckpointSchema,
    files: z.array(z.string().max(2_000)).max(2_000),
    tasks: z.array(z.object({ id: z.string().min(1), state: z.enum(TASK_STATES) }).strict()).max(100),
  }).strict().nullable().optional(),
  /** The conversation Auto is working this task in, once it has one. */
  conversationId: z.string().min(1).nullable().default(null),
}).strict();
export const taskQueueSchema = z.object({
  schemaVersion: z.literal(1), id: z.string().min(1), projectId: z.string().min(1), sourceConversationId: z.string().min(1),
  state: z.enum(['draft', 'running', 'paused', 'parked', 'finished']), settings: taskQueueSettingsSchema,
  tasks: z.array(taskQueueTaskSchema).min(1).max(100), currentTaskId: z.string().nullable(), updatedAt: z.string().min(1),
  /** The Git branch the build works on, when KAI made one. */
  branch: z.string().max(300).nullable().optional(),
  /** Why there is no branch of its own, when one was asked for. */
  branchNote: z.string().max(500).nullable().optional(),
  /** How the project's own tests, type check and lint stood before the build changed anything. */
  gatesBefore: z.array(z.object({ id: z.enum(['test', 'typecheck', 'lint', 'app']), command: z.string().max(1_000), passed: z.boolean(), failures: z.array(z.string().max(500)).max(1_000) }).strict()).max(10).optional(),
  /** What those say now, when the build has made them worse or they could not be compared. */
  gateNote: z.string().max(2_000).nullable().optional(),
  /** What a model that can see made of the app's screens when the build ended. */
  screenNote: z.string().max(2_000).nullable().optional(),
  /** The part of that spent on reviews, which may not take what is kept for stuck tasks. */
  reviewUsd: z.number().min(0).optional(),
  /** What rescue and review have cost so far. */
  helpUsd: z.number().min(0).optional(),
}).strict();
export const taskQueueReadInputSchema = z.object({ projectId: z.string().min(1), sourceConversationId: z.string().min(1) }).strict();
export const taskQueueSaveInputSchema = z.object({ queue: taskQueueSchema }).strict();
export const taskQueueApproveInputSchema = z.object({ queueId: z.string().min(1) }).strict();
export const taskQueueStopInputSchema = z.object({ queueId: z.string().min(1) }).strict();
export type TaskQueue = z.infer<typeof taskQueueSchema>;
export type TaskQueueTask = z.infer<typeof taskQueueTaskSchema>;
export type TaskQueueSettings = z.infer<typeof taskQueueSettingsSchema>;
