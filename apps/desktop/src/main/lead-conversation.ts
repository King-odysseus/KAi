import { randomUUID } from 'node:crypto';
import type { AgentRunRequest, AgentRunResult, ArchitectMessageReading } from '@kai/contracts';
import { leadMessagePrompt, messageReadingProblem, parseMessageReading } from './architect-loop';
import { git } from './checkpoints';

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
 * deliberate decision. When a `fallback` is given, one more attempt runs on it after the two on `ask` fail, and it
 * also stands in once when `ask` itself cannot be reached. `reading` is null only when every attempt failed, and
 * `problem` always says why.
 */
export async function readLeadIntent(args: {
  state: string;
  message: string;
  label: string;
  mode?: 'running' | 'settled';
  ask: LeadAsk;
  fallback?: LeadAsk;
}): Promise<{ reading: ArchitectMessageReading | null; problem: string }> {
  const first = leadMessagePrompt(args.state, args.message, args.label, args.mode);
  const note = (why: string) => `${first}\n\nYour last reply could not be used (${why}). Reply with only the JSON block after the marker line.`;
  let problem = 'the lead could not be reached';
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const output = await args.ask(attempt === 0 ? first : note(problem));
      const reading = parseMessageReading(output);
      if (reading) return { reading, problem: '' };
      problem = messageReadingProblem(output) ?? 'the reading could not be read';
    }
  } catch (error) {
    // The lead model could not be reached: one attempt on another model before giving up.
    if (!args.fallback) throw error;
    try {
      const output = await args.fallback(note(reasonOf(error)));
      const reading = parseMessageReading(output);
      if (reading) return { reading, problem: '' };
      problem = messageReadingProblem(output) ?? reasonOf(error);
    } catch { throw error; }
    return { reading: null, problem };
  }
  // Two replies could not be read: one more attempt on another model, when one was given.
  if (args.fallback) {
    try {
      const output = await args.fallback(note(problem));
      const reading = parseMessageReading(output);
      if (reading) return { reading, problem: '' };
    } catch {
      // The fallback could not be reached either: the original failure stands.
    }
  }
  return { reading: null, problem };
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
export function deliveryPrompt(words: string, facts: { goal?: string; project?: string; access?: 'ask' | 'full'; notes?: string[] }): string {
  const notes = (facts.notes ?? []).filter((note) => note.trim()).slice(-4);
  return [
    'You are KAI, carrying out a delivery action the person asked for after a piece of work had finished. The work itself is done; this run only delivers it.',
    `Their exact request: "${words.trim().slice(0, 2_000)}"`,
    facts.goal?.trim() ? `The finished work's goal was: ${facts.goal.trim().slice(0, 500)}.` : null,
    facts.project?.trim() ? `The project folder is: ${facts.project.trim().slice(0, 200)}.` : null,
    notes.length ? `What worked for this project's deliveries before (reuse these commands when they fit the request):\n${notes.map((note) => `- ${note}`).join('\n')}` : null,
    'Do exactly the delivery steps asked for and nothing else: do not change source code, do not start new development, do not redesign anything.',
    "Use the project's own commands and scripts (read package.json or the project manifests) rather than inventing new ones.",
    'Run the commands yourself. If a step fails, stop and report the failure honestly; never claim a step worked unless its command succeeded.',
    'Do not quietly force a program shut to make an install work (Stop-Process, taskkill, kill, killall, pkill, shutdown): KAI gates these commands, asking the person to approve when someone is watching and refusing when the run is unattended. Check whether the app is actually running; if it is, ask the person to close it, or propose the force-close for them to approve.',
    'End with 3-6 plain sentences: what you ran, what happened, and whether it worked.',
    facts.access === 'ask' ? 'The person is present and may be asked to approve a command.' : null,
  ].filter((line): line is string => line !== null).join('\n\n');
}

const COMMAND_WORDS = /^(npm|npx|pnpm|yarn|git|node|cargo|dotnet|python|make|powershell|pwsh|Start-Process)\b/i;
// A path ending in one of these extensions is a command even when the span starts with something else.
const COMMAND_PATHS = /(?:^|\s)\S*\.(?:exe|ps1|cmd|sh)(?:\s|$)/i;

/** The commands from a delivery run's own words: inline code spans that look like shell commands, unique, in order. */
function commandsIn(output: string): string[] {
  const found: string[] = [];
  for (const match of output.matchAll(/`([^`\n]+)`/g)) {
    const command = match[1]!.trim();
    if (!command) continue;
    if (COMMAND_WORDS.test(command) || COMMAND_PATHS.test(command)) found.push(command);
  }
  return [...new Set(found)].slice(0, 6);
}

/** The first sentence of the output, trimmed: what the run had to say when no command can be named. */
function firstSentence(output: string): string {
  const text = output.trim();
  const end = text.search(/[.!?]/);
  return (end === -1 ? text : text.slice(0, end + 1)).trim().slice(0, 200);
}

/**
 * A short note about a delivery that worked: what the person asked for, and the commands the run found it used.
 * Saved in the project's notes so the next delivery of the same kind can reuse what already worked.
 */
export function deliveryNote(words: string, output: string): string {
  const commands = commandsIn(output);
  const detail = commands.length ? commands.join('; ') : firstSentence(output);
  return `Delivery that worked: "${words.trim().slice(0, 120)}" -> ${detail}`.slice(0, 400);
}

/** What the project's own git said around a delivery run, so a claimed commit or push can be checked against facts. */
export interface DeliveryGitFacts { head: string; dirty: number; ahead: number | null; upstream: boolean }

/**
 * Reads the project's git state: the head commit, how many files are changed, and how far ahead of its upstream
 * branch the head is. Null when the folder is not a repo with at least one commit, so nothing can be checked there.
 * Never throws: a delivery is never broken by the check that reads it.
 */
export async function readDeliveryGitFacts(root: string): Promise<DeliveryGitFacts | null> {
  let head: string;
  try { head = (await git(root, ['rev-parse', 'HEAD'])).trim(); }
  catch { return null; }
  let dirty = 0;
  try { dirty = (await git(root, ['status', '--porcelain'])).split('\n').filter((line) => line !== '').length; }
  catch { dirty = 0; }
  let upstream = false;
  let ahead: number | null = null;
  try {
    const count = Number((await git(root, ['rev-list', '--count', '@{u}..HEAD'])).trim());
    ahead = Number.isFinite(count) ? count : 0;
    upstream = true;
  } catch { upstream = false; ahead = null; }
  return { head, dirty, ahead, upstream };
}

/** Whether the person's words asked for a commit or a push, on word boundaries: "commits" and "pushed" both count. */
export function asksFor(words: string): { commit: boolean; push: boolean } {
  return { commit: /\bcommit/i.test(words), push: /\bpush/i.test(words) };
}

/**
 * What the project's own git facts say is missing after a delivery run that claimed to commit or push: one or two
 * plain sentences, or null when nothing is missing or nothing can be checked. Pure: it reads only the facts handed
 * to it, so the same facts always give the same words.
 */
export function deliveryShortfall(words: string, before: DeliveryGitFacts | null, after: DeliveryGitFacts | null): string | null {
  const asked = asksFor(words);
  if (!asked.commit && !asked.push) return null;
  if (!before || !after) return null;
  const lines: string[] = [];
  // A commit is only missing when there was something to commit: a clean tree with the same head is not a shortfall.
  const sameHead = before.head === after.head && before.dirty > 0;
  if (asked.commit && sameHead) lines.push("KAI's own check found no new commit: the latest commit is the same as before the run.");
  const ahead = after.ahead ?? 0;
  if (asked.push && after.upstream && ahead > 0) lines.push(`KAI's own check found ${ahead} commit(s) not pushed to the remote yet.`);
  if (asked.push && !after.upstream) lines.push("KAI's own check found no remote branch to push to, so nothing was pushed.");
  if (asked.commit && sameHead && after.dirty > 0) lines.push(`${after.dirty} changed file(s) are still uncommitted.`);
  return lines.length ? lines.join(' ') : null;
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