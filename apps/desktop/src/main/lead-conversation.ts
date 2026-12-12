import { randomUUID } from 'node:crypto';
import type { AgentRunRequest, AgentRunResult, ArchitectMessageReading } from '@kai/contracts';
import { leadMessagePrompt, messageReadingProblem, parseMessageReading } from './architect-loop';

/**
 * The shared conversational lifecycle behind every task mode's lead: the Architect/Implementer pilot was the first
 * user of it (architect-loop.ts keeps its own richer version), and Build with me, Crew and the guides reuse these
 * pieces so a typed message is read the same way everywhere — never guessed from a phrase list, never dropped, and
 * never allowed to restart work by accident.
 */

/** Asks the lead model one prompt and returns its raw reply; throws when the model could not be reached. */
export type LeadAsk = (prompt: string) => Promise<string>;

export type LeadOutcome = 'completed' | 'partial' | 'stopped' | 'failed';

/**
 * One typed message, read against the run's own state by the mode's lead model. Exactly one retry when the reply
 * cannot be read, with the reason named, the way the planner retry does: a garbled reply is never passed off as a
 * deliberate decision. `reading` is null only when both attempts failed, and `problem` always says why.
 */
export async function readLeadIntent(args: {
  state: string;
  message: string;
  label: string;
  mode?: 'running' | 'settled';
  ask: LeadAsk;
}): Promise<{ reading: ArchitectMessageReading | null; problem: string }> {
  const first = leadMessagePrompt(args.state, args.message, args.label, args.mode);
  let problem = 'the lead could not be reached';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const output = await args.ask(attempt === 0 ? first : `${first}\n\nYour last reply could not be used (${problem}). Reply with only the JSON block after the marker line.`);
    const reading = parseMessageReading(output);
    if (reading) return { reading, problem: '' };
    problem = messageReadingProblem(output) ?? 'the reading could not be read';
  }
  return { reading: null, problem };
}

/**
 * A side question answered beside a live run: its own conversation, a fresh read-only session, one tool round, a
 * small cost cap and a deny-all permission rule, so answering a question can never acquire the worker's session,
 * spend the worker's budget or touch the working tree. Cancelled with the run's signal and capped by a timeout.
 */
export async function isolatedLeadReply(
  request: AgentRunRequest,
  signal: AbortSignal | undefined,
  runtime: { run(request: AgentRunRequest): Promise<AgentRunResult>; cancel(id: string): void },
  options: { label: string; timeoutMs?: number } = { label: 'The lead' },
): Promise<AgentRunResult> {
  const { label } = options;
  signal?.throwIfAborted();
  const child: AgentRunRequest = {
    ...request, conversationId: `lead_message_${randomUUID()}`,
    autonomy: 'plan', freshSession: true, toolRoundLimit: 1, maxCostUsd: Math.min(request.maxCostUsd ?? 0.25, 0.25),
    permissionRules: [{ id: 'lead-message-only', effect: 'deny', tools: ['*'], commands: [], paths: [] }],
  };
  let rejectStop: (reason: Error) => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  const stop = () => { runtime.cancel(child.conversationId); rejectStop(new Error(`${label} message cancelled.`)); };
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { runtime.cancel(child.conversationId); rejectStop(new Error(`${label} took too long to answer. Retry your message.`)); }, options.timeoutMs ?? 90_000);
  try { return await Promise.race([runtime.run(child), interrupted]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

/**
 * The prompt for a run that carries out a delivery action the person asked for after a build settled: a commit,
 * push, rebuild, package, install or run of the finished work, in the person's own words and nothing else.
 */
export function deliveryPrompt(words: string, facts: { goal?: string; project?: string; access?: 'ask' | 'full' }): string {
  return [
    'You are KAI, carrying out a delivery action the person asked for after a piece of work had finished. The work itself is done; this run only delivers it.',
    `Their exact request: "${words.trim().slice(0, 2_000)}"`,
    facts.goal?.trim() ? `The finished work's goal was: ${facts.goal.trim().slice(0, 500)}.` : null,
    facts.project?.trim() ? `The project folder is: ${facts.project.trim().slice(0, 200)}.` : null,
    'Do exactly the delivery steps asked for and nothing else: do not change source code, do not start new development, do not redesign anything.',
    "Use the project's own commands and scripts (read package.json or the project manifests) rather than inventing new ones.",
    'Run the commands yourself. If a step fails, stop and report the failure honestly; never claim a step worked unless its command succeeded.',
    'End with 3-6 plain sentences: what you ran, what happened, and whether it worked.',
    facts.access === 'ask' ? 'The person is present and may be asked to approve a command.' : null,
  ].filter((line): line is string => line !== null).join('\n\n');
}

/**
 * The person's closing for a settled run, from the run's own facts: honest words for what happened, never a success
 * dressed over a stop or a failure. `words` is the lead's own closing when the run gave one; it is used as it stands
 * for a completed run, and only the plain lines carry a partial, stopped or failed run.
 */
export function leadClosingText(outcome: LeadOutcome, facts: { words?: string; goal?: string; detail?: string }): string {
  const words = facts.words?.trim();
  const goal = facts.goal?.trim();
  const detail = facts.detail?.trim();
  if (outcome === 'completed') return (words || detail || 'The work is done.').trim();
  if (outcome === 'partial') return `You ended the run early, so the work is only partly done.${goal ? ` It was working towards: ${goal}.` : ''}${detail ? ` ${detail}` : ''}`.trim();
  if (outcome === 'stopped') return `You stopped the run.${goal ? ` It was working towards: ${goal}.` : ''} Nothing was marked complete.${detail ? ` ${detail}` : ''}`.trim();
  return (words || detail || 'The run failed.').trim();
}