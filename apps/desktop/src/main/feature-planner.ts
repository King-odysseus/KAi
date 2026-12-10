import { randomUUID } from 'node:crypto';
import { jsonrepair } from 'jsonrepair';
import { z } from 'zod';
import type { ProjectFeaturesInput } from '@kai/contracts';

const START = 'FEATURES_REPLY';
const END = 'END_FEATURES_REPLY';

const replySchema = z.object({
  features: z.array(z.object({
    title: z.string().trim().min(1).transform((value) => value.slice(0, 120)),
    summary: z.string().trim().default('').transform((value) => value.slice(0, 2_000)),
    needs: z.array(z.string()).default([]),
  })).min(1).max(60),
});

/** Asks the Planner to split a whole app into features, in an order they can be built. */
export function featurePrompt(description: string, known: readonly string[] = []): string {
  return [
    'You are the Planner in KAI. Do not edit files and do not run anything that changes them.',
    'Look at the project only as far as you need to know what it already has. Speak plainly to someone who is learning.',
    'Split what the person describes into features, in the order they should be built, between three and fifteen.',
    'Each feature is something a person could try when it is done, small enough to build as at most twelve small changes.',
    'The first features set up what the others stand on. A project that is still empty needs its basic structure, and a way to run its tests, as the first feature.',
    'In "needs", name by exact title the earlier features that must be finished first.',
    'Add nothing the person did not ask for.',
    known.length ? `What you noted about this project earlier:\n- ${known.join('\n- ')}` : '',
    `The person's description:\n${description.slice(0, 8_000)}`,
    `Reply with only one JSON object between a line "${START}" and a line "${END}", shaped like this:\n{"features": [{"title": "short name", "summary": "what the person can do when it is done", "needs": ["an earlier title"]}]}`,
  ].filter(Boolean).join('\n\n');
}

/** The suggested list, with ids, and each need turned into the id of an earlier feature. */
export function parseFeatureReply(output: string): ProjectFeaturesInput['features'] {
  const marked = new RegExp(`${START}\\s*([\\s\\S]*?)\\s*${END}`).exec(output)?.[1];
  const open = output.indexOf('{');
  const close = output.lastIndexOf('}');
  const body = (marked ?? (open >= 0 && close > open ? output.slice(open, close + 1) : '')).replace(/^```(?:json)?\s*|\s*```$/g, '');
  let value: unknown;
  try {
    value = JSON.parse(jsonrepair(body));
  } catch {
    throw new Error('The reply had no usable JSON object.');
  }
  const parsed = replySchema.safeParse(value);
  if (!parsed.success) throw new Error('The reply had no usable list of features.');
  const ids = new Map<string, string>();
  return parsed.data.features.map((feature) => {
    const id = `feature_${randomUUID()}`;
    // Only earlier features count, so the list can never depend on itself in a circle.
    const dependsOn = [...new Set(feature.needs.map((need) => ids.get(need.trim().toLowerCase())).filter((found): found is string => Boolean(found)))].slice(0, 30);
    ids.set(feature.title.toLowerCase(), id);
    return { id, title: feature.title, summary: feature.summary, dependsOn };
  });
}

const LEAD_START = 'LEAD_REPLY';
const LEAD_END = 'END_LEAD_REPLY';

/** Asks the Lead to settle a question about one feature, or to leave it for the person. */
export function leadPrompt(question: string, detail: string | null, choices: ReadonlyArray<{ id: string; label: string }>): string {
  return [
    'You are the Lead of a build that is running with nobody watching. Do not edit files and do not run anything that changes them.',
    'Answer the question only if the project and ordinary good practice make the answer clear. Anything about money, publishing, deleting, personal data, or what the person wants the product to be is theirs to decide.',
    `Question: ${question.slice(0, 500)}`,
    detail ? `More about it:\n${detail.slice(0, 4_000)}` : '',
    `Choices:\n${choices.map((choice) => `- ${choice.id}: ${choice.label}`).join('\n')}`,
    `Reply with only one JSON object between a line "${LEAD_START}" and a line "${LEAD_END}": {"leave": true} to leave it for the person, or {"choice": "an id from the list"}, or {"advice": "how to get it done, in a few sentences"}.`,
  ].filter(Boolean).join('\n\n');
}

export function parseLeadReply(output: string, choices: ReadonlyArray<{ id: string }>): { choiceId: string | null; text: string | null } | null {
  const marked = new RegExp(`${LEAD_START}\\s*([\\s\\S]*?)\\s*${LEAD_END}`).exec(output)?.[1];
  if (!marked) return null;
  try {
    const value = JSON.parse(jsonrepair(marked.replace(/^```(?:json)?\s*|\s*```$/g, ''))) as { leave?: unknown; choice?: unknown; advice?: unknown };
    if (value.leave) return null;
    if (typeof value.choice === 'string' && choices.some((choice) => choice.id === value.choice)) return { choiceId: value.choice, text: null };
    return typeof value.advice === 'string' && value.advice.trim() ? { choiceId: null, text: value.advice.trim().slice(0, 4_000) } : null;
  } catch {
    return null;
  }
}

/** Why a reply cannot be read: null when it is readable, including a deliberate {"leave": true}, or one short reason. */
export function leadReplyProblem(output: string, choices: ReadonlyArray<{ id: string }>): string | null {
  const marked = new RegExp(`${LEAD_START}\\s*([\\s\\S]*?)\\s*${LEAD_END}`).exec(output)?.[1];
  if (!marked) return 'it had no LEAD_REPLY/END_LEAD_REPLY block';
  let value: { leave?: unknown; choice?: unknown; advice?: unknown };
  try {
    value = JSON.parse(jsonrepair(marked.replace(/^```(?:json)?\s*|\s*```$/g, ''))) as typeof value;
  } catch {
    return 'the JSON between the markers could not be read';
  }
  if (value.leave) return null;
  const choiceId = value.choice;
  if (typeof choiceId === 'string') return choices.some((choice) => choice.id === choiceId) ? null : 'the choice was not one of the listed ids';
  return typeof value.advice === 'string' && value.advice.trim() ? null : 'it said neither a listed choice nor advice';
}

/** Asks for a short lesson about one task: before it is done, or about what it changed. */
export function explainPrompt(task: { title: string; instructions: string; check: string }, changes: ReadonlyArray<{ path: string; diff: string }>): string {
  const diff = changes.map((change) => `File: ${change.path}\n${change.diff.slice(0, 4_000)}`).join('\n\n').slice(0, 12_000);
  return [
    'You are teaching someone who is learning to program. Do not edit files and do not run anything that changes them.',
    diff
      ? 'Explain what was changed and why it works, then point at the one or two lines most worth reading and the idea behind them.'
      : 'Nothing has been changed yet. Explain what this step is about to do, why it is needed, and what to watch for.',
    'Use short sentences, explain any term the first time, and keep it under 250 words.',
    `Step: ${task.title}\n${task.instructions.slice(0, 3_000)}\nIts check: ${task.check.slice(0, 500)}`,
    diff ? `The change:\n${diff}` : '',
  ].filter(Boolean).join('\n\n');
}
