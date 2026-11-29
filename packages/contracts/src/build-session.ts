import { z } from 'zod';
import { roleTargetSchema } from './architect';
import { BUILD_MODES } from './build-with-me';
import type { TaskQueue } from './task-queue';

/** "Build with me": one conversation that goes from a request to a checked change. See BUILD_WITH_ME_PLAN.md. */
export const BUILD_STEPS = ['describe', 'brief', 'tasks', 'build', 'report'] as const;
export type BuildStep = (typeof BUILD_STEPS)[number];

/** watch: approve each edit and each task. between: pause after each task. through: work down the whole list. */
export const BUILD_PACES = ['watch', 'between', 'through'] as const;
export type BuildPace = (typeof BUILD_PACES)[number];

export const BUILD_ACCESS = ['ask', 'full'] as const;
export type BuildAccess = (typeof BUILD_ACCESS)[number];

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
  messages: z.array(buildMessageSchema).max(200),
  questions: z.array(buildQuestionSchema).max(5),
  brief: buildBriefSchema.nullable(),
  tasks: z.array(buildTaskSchema).max(30),
  queueId: z.string().min(1).nullable(),
  /** The conversation the Planner is working in right now, while it is. */
  planning: z.string().min(1).nullable(),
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
export const buildContinueInputSchema = z.object({ projectId, pace: z.enum(BUILD_PACES).optional() }).strict();
export const buildPaceInputSchema = z.object({ projectId, pace: z.enum(BUILD_PACES), access: z.enum(BUILD_ACCESS).optional() }).strict();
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
}).strict();
export type BuildSendInput = z.infer<typeof buildSendInputSchema>;
export type BuildApproveBriefInput = z.infer<typeof buildApproveBriefInputSchema>;
export type BuildApproveTasksInput = z.infer<typeof buildApproveTasksInputSchema>;
