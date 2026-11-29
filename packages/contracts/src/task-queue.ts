import { z } from 'zod';
import { agentIdSchema, autonomyModeSchema, executionModeSchema, routeModeSchema } from './primitives';
import { apiConnectionSchema } from './architect';
import { cliModelNameSchema } from './domain';

const projectPath = z.string().trim().min(1).max(2_000).refine((value) => {
  const normalized = value.replace(/\\/g, '/');
  return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized) && !normalized.split('/').includes('..');
}, 'Task file paths must stay inside the project.');

export const taskQueueSettingsSchema = z.object({
  agent: agentIdSchema,
  execution: executionModeSchema,
  route: routeModeSchema,
  autonomy: autonomyModeSchema,
  model: cliModelNameSchema.optional(),
  apiConnection: apiConnectionSchema.optional(),
  /** Stop after each task that passes and wait to be told to go on. */
  pauseBetween: z.boolean().optional(),
}).strict();
export const taskQueueTaskSchema = z.object({
  id: z.string().min(1), title: z.string().trim().min(1).max(200), instructions: z.string().trim().min(1).max(20_000),
  allowedFiles: z.array(projectPath).max(100), checkCommand: z.string().trim().max(1_000),
  state: z.enum(['pending', 'running', 'passed', 'parked']), reason: z.string().max(2_000).nullable(),
  /** The conversation Auto is working this task in, once it has one. */
  conversationId: z.string().min(1).nullable().default(null),
}).strict();
export const taskQueueSchema = z.object({
  schemaVersion: z.literal(1), id: z.string().min(1), projectId: z.string().min(1), sourceConversationId: z.string().min(1),
  state: z.enum(['draft', 'running', 'paused', 'parked', 'finished']), settings: taskQueueSettingsSchema,
  tasks: z.array(taskQueueTaskSchema).min(1).max(100), currentTaskId: z.string().nullable(), updatedAt: z.string().min(1),
}).strict();
export const taskQueueReadInputSchema = z.object({ projectId: z.string().min(1), sourceConversationId: z.string().min(1) }).strict();
export const taskQueueSaveInputSchema = z.object({ queue: taskQueueSchema }).strict();
export const taskQueueApproveInputSchema = z.object({ queueId: z.string().min(1) }).strict();
export const taskQueueStopInputSchema = z.object({ queueId: z.string().min(1) }).strict();
export type TaskQueue = z.infer<typeof taskQueueSchema>;
export type TaskQueueTask = z.infer<typeof taskQueueTaskSchema>;
export type TaskQueueSettings = z.infer<typeof taskQueueSettingsSchema>;
