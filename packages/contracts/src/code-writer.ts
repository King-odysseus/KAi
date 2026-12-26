import { z } from 'zod';
import { apiConnectionSchema } from './architect';
import { cliModelNameSchema } from './domain';
import { agentIdSchema } from './primitives';

/**
 * The code writer: the model the person chats with plans and checks, and hands the writing to another one: their own
 * gateway, a cloud API or a command-line agent. One model stays in charge of the conversation, so there is no separate review verdict to read.
 */

export const codeWriterTargetSchema = z.object({
  /** An API model. Exactly one of `connection` and `agent` is set. */
  connection: apiConnectionSchema.optional(),
  /** A command-line agent, signed in on this computer. */
  agent: agentIdSchema.optional(),
  /** The command-line agent's model; without it, the agent's own default. */
  model: cliModelNameSchema.optional(),
  /** The name people see, such as "My gateway". */
  label: z.string().trim().min(1).max(120),
}).strict().refine((target) => Boolean(target.connection) !== Boolean(target.agent), 'Choose an API model or a command-line agent.');
export type CodeWriterTarget = z.infer<typeof codeWriterTargetSchema>;

export const codeWriterChoiceSchema = z.object({
  /** `on`: hand over the writing by default. `available`: only when the person asks for it in their message. */
  mode: z.enum(['on', 'available']),
  target: codeWriterTargetSchema,
  /** A paid model KAI may offer when the writer cannot be reached. It is never used without the person's yes. */
  backup: codeWriterTargetSchema.optional(),
}).strict();
export type CodeWriterChoice = z.infer<typeof codeWriterChoiceSchema>;

export const WRITER_TASK_KINDS = ['screen', 'logic', 'data', 'tests', 'refactor', 'fix', 'config', 'docs'] as const;
export const writerTaskKindSchema = z.enum(WRITER_TASK_KINDS);
export type WriterTaskKind = z.infer<typeof writerTaskKindSchema>;

export const writerTaskStateSchema = z.enum(['preparing', 'writing', 'checking', 'fixing', 'needs-you', 'done', 'failed', 'stopped', 'undone']);
export type WriterTaskState = z.infer<typeof writerTaskStateSchema>;

/** The states in which a hand-off is still going. */
export const WRITER_WORKING: ReadonlySet<WriterTaskState> = new Set(['preparing', 'writing', 'checking', 'fixing', 'needs-you']);

export const writerCheckSchema = z.object({
  name: z.string().max(200),
  /** `already-failing`: it failed before the hand-off too, and no worse now. `too-slow`: KAI stopped it at its limit. */
  state: z.enum(['passed', 'failed', 'already-failing', 'too-slow']),
}).strict();
export type WriterCheck = z.infer<typeof writerCheckSchema>;

export const writerTaskViewSchema = z.object({
  id: z.string().min(1).max(100),
  goal: z.string().max(4_000),
  kind: writerTaskKindSchema,
  writer: z.string().max(120),
  state: writerTaskStateSchema,
  /** What it is doing now, or how it ended. */
  detail: z.string().max(1_000),
  files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number() }).strict()),
  tokens: z.number().nonnegative(),
  checks: z.array(writerCheckSchema),
  /** Times the writer was sent back by a failed check, before the main model saw the work. */
  selfFixes: z.number().int().nonnegative(),
  /** The earlier hand-off this one corrects. */
  fixes: z.string().optional(),
  startedAt: z.string(),
  canUndo: z.boolean(),
  /** Set while KAI waits for a yes or no to using the paid backup. */
  backupOffer: z.string().max(120).optional(),
}).strict();
export type WriterTaskView = z.infer<typeof writerTaskViewSchema>;

export const codeWriterStatusSchema = z.object({
  conversationId: z.string(),
  tasks: z.array(writerTaskViewSchema),
  /** Repeated corrections the writer is now told about on every task in this project. */
  notes: z.array(z.object({ id: z.string(), text: z.string(), count: z.number() }).strict()),
  /** Kinds of work this writer mostly needed help with in this project. */
  advice: z.array(z.string()),
}).strict();
export type CodeWriterStatus = z.infer<typeof codeWriterStatusSchema>;

const conversationId = z.string().min(1).max(200);
const taskId = z.string().min(1).max(100);
export const codeWriterStatusInputSchema = z.object({ conversationId }).strict();
export const codeWriterStopInputSchema = z.object({ conversationId, taskId }).strict();
export const codeWriterUndoInputSchema = z.object({ conversationId, taskId, /** Put the files back even though they changed again since. */ force: z.boolean().optional() }).strict();
export const codeWriterAnswerInputSchema = z.object({ conversationId, taskId, useBackup: z.boolean() }).strict();
export const codeWriterForgetInputSchema = z.object({ conversationId, noteId: z.string().min(1).max(100) }).strict();

export const codeWriterUndoResultSchema = z.object({
  undone: z.boolean(),
  /** Files changed again after the hand-off; nothing was put back, and the person is asked first. */
  changedSince: z.array(z.string()),
  message: z.string(),
}).strict();
export type CodeWriterUndoResult = z.infer<typeof codeWriterUndoResultSchema>;
